/* Local user-managed memory vault panel (disk on serve.py, memory-only from file://). */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};

  const { esc } = AGS.core.util;
  const { fetchJson, isLocalServe } = AGS.core.http;
  const modalUi = AGS.ui.modal;
  const overlayUi = AGS.ui.overlay;
  let fx = { toast() {}, log() {} };
  let bound = false;
  let served = false;
  let items = [];
  let vaultPath = '';
  let editingId = null;

  // Curated kind vocabulary, grouped by domain. Mirrors the KINDS registry in
  // server/memory_vault.py (pinned by tests/test_memory_vault.py) and is
  // OFFERED in the kind input, not enforced: unknown kinds are accepted and
  // lowercased, facts deduplicate by key.
  const KIND_GROUPS = {
    health: ['allergy', 'medication', 'condition'],
    finance: ['income', 'expense', 'asset', 'liability', 'goal'],
    general: ['preference', 'note'],
  };

  function populateKindSelect() {
    const list = document.getElementById('memory-kind-options');
    if (!list) return;
    list.innerHTML = Object.values(KIND_GROUPS)
      .flat()
      .map((k) => `<option value="${esc(k)}"></option>`)
      .join('');
  }

  function configure(effects = {}) { fx = { ...fx, ...effects }; }
  const modalEl = () => document.getElementById('memory-modal');
  function uid() {
    const bytes = new Uint8Array(6);
    if (globalThis.crypto && crypto.getRandomValues) crypto.getRandomValues(bytes);
    else for (let i = 0; i < 6; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    return `mem_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  }
  function stamp() { return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'); }

  function normalizeLocal(payload, existing) {
    const now = stamp();
    return {
      id: existing ? existing.id : (payload.id || uid()),
      kind: String(payload.kind || 'note').trim().toLowerCase(),
      key: String(payload.key || '').trim(),
      value: String(payload.value || '').trim(),
      status: payload.status || (existing && existing.status) || 'active',
      source: payload.source || (existing && existing.source) || 'user_typed',
      created_at: existing ? existing.created_at : now,
      updated_at: now,
      expires_at: payload.expires_at || (existing && existing.expires_at) || null,
    };
  }

  function localWrite(payload) {
    if (!payload.key || !payload.value) throw new Error('Key and value are required');
    const same = items.find((it) => it.key === payload.key && it.status === 'active');
    if (same) {
      const next = normalizeLocal({ ...same, ...payload }, same);
      items = items.map((it) => (it.id === same.id ? next : it));
      return { item: next, replaced_id: same.id };
    }
    const item = normalizeLocal(payload, null);
    items = [...items, item];
    return { item, replaced_id: null };
  }

  async function refresh() {
    served = isLocalServe();
    if (served) {
      try {
        const data = await fetchJson('/api/memory');
        items = Array.isArray(data.items) ? data.items : [];
        vaultPath = data.path || '';
      } catch (err) {
        items = [];
        vaultPath = '';
        fx.toast(`Memory read failed: ${err.message || err}`, true);
      }
    } else {
      vaultPath = '(in-memory preview - serve.py persists on disk)';
    }
    render();
  }

  function notice() {
    const el = document.getElementById('memory-notice');
    if (!el) return;
    el.textContent = served
      ? `Stored only on this machine at ${vaultPath}. Never sent to AGS Cloud or Cloudflare.`
      : 'Local-only preview in this browser tab: edits stay in memory and are lost on reload. Run serve.py on 127.0.0.1 to persist to disk.';
  }

  function render() {
    notice();
    const list = document.getElementById('memory-list');
    if (list) {
      if (!items.length) {
        list.innerHTML = '<div class="memory-empty">No remembered items yet. Answers saved with "Remember this answer" and manual entries appear here.</div>';
      } else {
        list.innerHTML = `<table class="memory-table"><thead><tr><th>Key</th><th>Kind</th><th>Value</th><th>Status</th><th>Source</th><th></th></tr></thead><tbody>${items.map((it) => `
          <tr data-id="${esc(it.id)}"${it.status === 'paused' ? ' class="memory-paused"' : ''}>
            <td><code>${esc(it.key)}</code></td>
            <td>${esc(it.kind)}</td>
            <td class="memory-value">${esc(it.value)}</td>
            <td>${esc(it.status || 'active')}</td>
            <td>${esc(it.source || '')}</td>
            <td class="memory-ops"><button class="btn ghost sm" type="button" data-memory-edit="${esc(it.id)}">Edit</button><button class="btn ghost sm" type="button" data-memory-toggle="${esc(it.id)}">${it.status === 'paused' ? 'Resume' : 'Pause'}</button><button class="btn ghost sm" type="button" data-memory-delete="${esc(it.id)}">Forget</button></td>
          </tr>`).join('')}</tbody></table>`;
      }
    }
    const pathEl = document.getElementById('memory-path');
    if (pathEl) pathEl.textContent = served ? vaultPath : 'in-memory only';
    const reveal = document.getElementById('memory-reveal');
    if (reveal) reveal.disabled = !served;
    const add = document.getElementById('memory-add');
    if (add) add.textContent = editingId ? 'Update item' : 'Add item';
    const cancel = document.getElementById('memory-cancel-edit');
    if (cancel) cancel.hidden = !editingId;
  }

  function fillForm(item) {
    const key = document.getElementById('memory-key');
    const kind = document.getElementById('memory-kind');
    const value = document.getElementById('memory-value');
    if (key) key.value = item ? item.key : '';
    if (kind) kind.value = item ? item.kind : 'note';
    if (value) value.value = item ? item.value : '';
    editingId = item ? item.id : null;
    render();
  }

  async function submitForm(ev) {
    if (ev) ev.preventDefault();
    const key = (document.getElementById('memory-key')?.value || '').trim();
    const kind = document.getElementById('memory-kind')?.value || 'note';
    const value = (document.getElementById('memory-value')?.value || '').trim();
    const payload = { kind, key, value, source: 'user_typed' };
    const wasEditing = !!editingId;
    try {
      if (editingId) {
        if (served) await fetchJson(`/api/memory/items/${encodeURIComponent(editingId)}`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        });
        else {
          const existing = items.find((it) => it.id === editingId);
          if (!existing) throw new Error('Item not found');
          if (!payload.key || !payload.value) throw new Error('Key and value are required');
          const next = normalizeLocal({ ...payload }, existing);
          items = items.map((it) => (it.id === editingId ? next : it));
        }
      } else if (served) {
        await fetchJson('/api/memory/items', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        });
      } else {
        localWrite(payload);
      }
      fillForm(null);
      await refresh();
      fx.toast(wasEditing ? 'Memory updated' : 'Memory saved');
    } catch (err) {
      fx.toast(`Memory save failed: ${err.message || err}`, true);
    }
  }

  async function toggleItem(id) {
    const item = items.find((it) => it.id === id);
    if (!item) return;
    const next = item.status === 'paused' ? 'active' : 'paused';
    try {
      if (served) await fetchJson(`/api/memory/items/${encodeURIComponent(id)}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: next }),
      });
      else items = items.map((it) => (it.id === id ? { ...it, status: next, updated_at: stamp() } : it));
      await refresh();
      fx.toast(next === 'paused' ? 'Memory paused' : 'Memory resumed');
    } catch (err) {
      fx.toast(`Memory update failed: ${err.message || err}`, true);
    }
  }

  async function removeItem(id) {
    try {
      if (served) await fetchJson(`/api/memory/items/${encodeURIComponent(id)}`, { method: 'DELETE' });
      else items = items.filter((it) => it.id !== id);
      if (editingId === id) fillForm(null);
      await refresh();
      fx.toast('Memory item forgotten');
    } catch (err) {
      fx.toast(`Memory delete failed: ${err.message || err}`, true);
    }
  }

  async function saveRemembered(list) {
    if (!Array.isArray(list) || !list.length) return;
    served = isLocalServe();
    for (const raw of list) {
      const payload = {
        kind: raw.kind || 'note',
        key: String(raw.key || '').trim(),
        value: String(raw.value || '').trim(),
        source: raw.source || 'question_answer',
      };
      if (!payload.key || !payload.value) continue;
      if (served) {
        await fetchJson('/api/memory/items', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        });
      } else {
        localWrite(payload);
      }
    }
    fx.log(`Memory: saved ${list.length} confirmed item${list.length === 1 ? '' : 's'} locally`, 'ok');
    if (modalEl() && modalUi.isOpen(modalEl())) await refresh();
  }

  async function exportVault() {
    served = isLocalServe();
    try {
      let blob;
      if (served) {
        const res = await fetch('/api/memory/export', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        blob = await res.blob();
      } else {
        const doc = { version: 1, owner_label: 'Local user', updated_at: stamp(), items };
        blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'memory.vault.json';
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      fx.toast(`Memory export failed: ${err.message || err}`, true);
    }
  }

  async function importVaultFile(file) {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.items)) throw new Error('not a version 1 memory vault');
      served = isLocalServe();
      if (served) {
        await fetchJson('/api/memory/import', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ vault: parsed, mode: 'merge', confirm: false }),
        });
      } else {
        for (const inc of parsed.items) {
          const item = normalizeLocal(inc, items.find((it) => it.id === inc.id) || null);
          item.id = /^mem_[0-9a-f]{12}$/.test(item.id) ? item.id : uid();
          items = items.filter((it) => it.id !== item.id);
          items = [...items, item];
        }
      }
      await refresh();
      fx.toast(`Imported ${parsed.items.length} memory item${parsed.items.length === 1 ? '' : 's'}`);
    } catch (err) {
      fx.toast(`Memory import failed: ${err.message || err}`, true);
    }
  }

  async function revealVault() {
    if (!isLocalServe()) return;
    try {
      const data = await fetchJson('/api/memory/reveal', { method: 'POST', body: '{}' });
      fx.toast(data.revealed === 'file' ? 'Revealed memory vault in Finder' : 'Revealed memory folder in Finder');
    } catch (err) {
      fx.toast(`Reveal failed: ${err.message || err}`, true);
    }
  }

  async function openMemory() {
    const modal = modalEl();
    if (!modal) return;
    modalUi.open(modal);
    fillForm(null);
    await refresh();
  }

  function closeMemory() {
    const modal = modalEl();
    if (modal) modalUi.close(modal);
  }

  function bind() {
    if (bound) return;
    bound = true;
    populateKindSelect();
    const modal = modalEl();
    const btn = document.getElementById('btn-memory');
    if (btn) btn.addEventListener('click', openMemory);
    const close = document.getElementById('memory-close');
    if (close) close.addEventListener('click', closeMemory);
    modalUi.bindDismiss(modal, closeMemory);
    const form = document.getElementById('memory-form');
    if (form) form.addEventListener('submit', submitForm);
    const cancel = document.getElementById('memory-cancel-edit');
    if (cancel) cancel.addEventListener('click', () => fillForm(null));
    document.getElementById('memory-reveal')?.addEventListener('click', revealVault);
    document.getElementById('memory-export')?.addEventListener('click', exportVault);
    document.getElementById('memory-import')?.addEventListener('click', () => document.getElementById('memory-import-file')?.click());
    document.getElementById('memory-import-file')?.addEventListener('change', (ev) => {
      const file = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (file) importVaultFile(file);
    });
    document.getElementById('memory-list')?.addEventListener('click', (ev) => {
      const edit = ev.target.closest('[data-memory-edit]');
      if (edit) {
        const item = items.find((it) => it.id === edit.dataset.memoryEdit);
        if (item) fillForm(item);
        return;
      }
      const toggle = ev.target.closest('[data-memory-toggle]');
      if (toggle) { toggleItem(toggle.dataset.memoryToggle); return; }
      const del = ev.target.closest('[data-memory-delete]');
      if (del) removeItem(del.dataset.memoryDelete);
    });
    if (modal) overlayUi.register({ isOpen: () => modalUi.isOpen(modal), close: closeMemory });
  }

  AGS.features.memory = {
    configure, bind, openMemory, closeMemory, saveRemembered, refresh,
  };
})(globalThis.AGS = globalThis.AGS || {});
