/* Cloud-model consent gate and manager dialog.
   Nothing cloud-related reaches the UI until the user opens "Connect models"
   and consents, provider by provider. One plain-language dialog states what
   connects, what leaves the browser, what it costs, where the key lives and
   when calls happen; the key field is write-only (never re-displayed). */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};

  const { esc } = AGS.core.util;
  const keys = AGS.domain.cloudkeys;
  const cloud = AGS.domain.cloudmodels;

  let dialogEl = null;
  let openDone = null;

  /* Picker entries. Cloud model options only for connected providers; the
     affordance option always exists on a served page so the gate can be
     opened, and never on a hosted page (hosted preview keeps its exact
     old copy — pinned by tests). */
  function pickerOptions() {
    const parts = [];
    for (const r of cloud.connectedRows()) {
      for (const m of cloud.modelsFor(r)) {
        const value = cloud.cloudModelName(r.id, m);
        parts.push(`<option value="${esc(value)}" title="${esc(value)}">${esc(r.label)} · ${esc(m)}</option>`);
      }
    }
    const anyWired = cloud.wiredRows().some((r) => keys.hasConsent(r.id));
    parts.push(`<option value="cloud-manage">${anyWired ? 'Manage cloud models…' : 'Connect cloud models…'}</option>`);
    return parts;
  }

  function isManageValue(value) {
    return value === 'cloud-manage';
  }

  function isCloudModel(value) {
    return /^cloud:.+\/.+/.test(String(value || ''));
  }

  function counterText() {
    const counts = cloud.connectedRows()
      .map((r) => `${r.label}: ${keys.calls(r.id)} call${keys.calls(r.id) === 1 ? '' : 's'}`)
      .join(' · ');
    return counts || null;
  }

  function rowState(r) {
    const hasCon = keys.hasConsent(r.id);
    const hasKey = keys.has(r.id);
    if (hasCon && hasKey) return { text: 'connected', kind: 'ok' };
    if (hasCon && !hasKey) return { text: 'consented, no key', kind: 'err' };
    return { text: 'not connected', kind: '' };
  }

  function buildDialog() {
    const wrap = document.createElement('div');
    wrap.className = 'modal';
    wrap.hidden = true;
    wrap.id = 'cloud-consent-dialog';
    const rows = cloud.wiredRows().map((r) => {
      const state = rowState(r);
      const isCustom = !!r.baseUrl;
      const baseVal = isCustom ? esc(cloud.baseUrlFor(r.id)) : '';
      const models = esc(keys.modelNames(r.id).join(', '));
      return `
      <fieldset class="cloud-provider" data-provider="${esc(r.id)}">
        <legend>${esc(r.label)} <span class="cloud-state ${esc(state.kind)}">${esc(state.text)}</span></legend>
        ${isCustom ? `<label class="cloud-field">Endpoint (https, OpenAI-compatible)
          <input type="url" name="cloud-base" placeholder="https://host.example/v1" value="${baseVal}" spellcheck="false"></label>` : ''}
        <label class="cloud-field">API key <span class="cloud-hint">write-only: stored, never shown</span>
          <input type="password" name="cloud-key" autocomplete="off" spellcheck="false" placeholder="${keys.has(r.id) ? 'a key is stored (hidden)' : 'paste key…'}"></label>
        <label class="cloud-check"><input type="checkbox" name="cloud-remember" ${keys.rememberFlag(r.id) ? 'checked' : ''}> Remember key in this browser (unchecking keeps it for this visit only)</label>
        <label class="cloud-field">Extra model names (comma separated, optional)
          <input type="text" name="cloud-models" value="${models}" spellcheck="false" placeholder="${r.defaultModels.length ? esc(r.defaultModels.join(', ')) : 'model-name-1, model-name-2'}"></label>
        <p class="cloud-note">${esc(r.note)}</p>
        <div class="cloud-actions">
          <button type="button" data-cloud-connect>Connect ${esc(r.label)}</button>
          <button type="button" data-cloud-disconnect>Disconnect</button>
          <span class="cloud-calls" data-cloud-calls>${esc(String(keys.calls(r.id)))} call${keys.calls(r.id) === 1 ? '' : 's'} this browser</span>
          <button type="button" class="linklike" data-cloud-reset-calls>reset count</button>
        </div>
      </fieldset>`;
    }).join('');
    wrap.innerHTML = `
      <div class="modal-card cloud-card" role="dialog" aria-modal="true" aria-label="Cloud model consent">
        <div class="modal-head">
          <div class="modal-title">Connect cloud models</div>
          <button type="button" class="icon-btn" data-cloud-close title="Close">&times;</button>
        </div>
        <p class="cloud-explainer">Cloud models run in your browser and call the provider directly.
        When you run or ask the copilot with a cloud model selected, the prompt text and the graph
        context it needs (node titles, prompts, your request) are sent to that provider over HTTPS.
        The provider bills you for what you use — nothing here claims a free call. Your API key is
        stored only in this browser (this browser's own storage, remembered only if you tick
        "Remember"), never on the app's server. No call happens in the background: only on your
        Run, Test-run or copilot actions.</p>
        ${rows}
        <div class="cloud-footer">
          <button type="button" data-cloud-clear-all>Disconnect everything</button>
          <p class="cloud-note">Disconnecting removes this browser's consent and stored keys.
          Nothing is deleted from your provider account.</p>
        </div>
      </div>`;
    document.body.appendChild(wrap);
    return wrap;
  }

  function refreshDialog() {
    if (!dialogEl || !document.body.contains(dialogEl)) return;
    const scroll = dialogEl.scrollTop;
    dialogEl.remove();
    dialogEl = buildDialog();
    bindDialog();
    AGS.ui.modal.open(dialogEl);
    dialogEl.scrollTop = scroll;
  }

  function readRowInputs(fieldset) {
    const provider = fieldset.dataset.provider;
    return {
      provider,
      base: (fieldset.querySelector('[name="cloud-base"]') || {}).value || '',
      key: (fieldset.querySelector('[name="cloud-key"]') || {}).value || '',
      remember: !!(fieldset.querySelector('[name="cloud-remember"]') || {}).checked,
      models: String((fieldset.querySelector('[name="cloud-models"]') || {}).value || '')
        .split(',').map((s) => s.trim()).filter(Boolean),
    };
  }

  function bindDialog() {
    AGS.ui.modal.bindDismiss(dialogEl, closeDialog);
    dialogEl.addEventListener('click', async (ev) => {
      const btn = ev.target.closest('[data-cloud-close],[data-cloud-connect],[data-cloud-disconnect],[data-cloud-reset-calls],[data-cloud-clear-all]');
      if (!btn) return;
      const fieldset = btn.closest('.cloud-provider');
      if (btn.dataset.cloudClose !== undefined) closeDialog();
      else if (btn.dataset.cloudConnect !== undefined && fieldset) connectRow(fieldset);
      else if (btn.dataset.cloudDisconnect !== undefined && fieldset) {
        const provider = readRowInputs(fieldset).provider;
        keys.disconnect(provider);
        syncPicker();
        announce(`${provider} disconnected: key and consent cleared from this browser`, 'warn');
      } else if (btn.dataset.cloudResetCalls !== undefined && fieldset) {
        keys.resetCalls(readRowInputs(fieldset).provider);
        refreshDialog();
      } else if (btn.dataset.cloudClearAll !== undefined) {
        keys.clearAll();
        syncPicker();
        announce('All cloud keys and consent cleared from this browser', 'warn');
      }
    });
  }

  function announce(text, kind) {
    log(text, kind);
    if (AGS.ui.console && AGS.ui.console.toast) {
      try { AGS.ui.console.toast(text, kind === 'err'); } catch { /* console UI may not exist yet */ }
    }
  }

  function log(text, kind) {
    if (AGS.ui.console && AGS.ui.console.log) AGS.ui.console.log(text, kind);
  }

  function connectRow(fieldset) {
    const input = readRowInputs(fieldset);
    const r = cloud.row(input.provider);
    if (!r) return;
    if (r.baseUrl) {
      const base = input.base.trim();
      const ok = cloud.httpsOnly(base);
      if (!base || !ok) {
        announce('endpoint must be https:// (loopback http:// is fine for local dev)', 'err');
        return;
      }
      cloud.saveBaseUrl(input.provider, base);
    }
    /* The extra-models field doubles as the model list for base-url providers. */
    const explicit = input.models.length ? input.models : (r.defaultModels || []);
    if (!explicit.length && r.baseUrl) {
      announce('add at least one model name so a cloud model can be selected', 'err');
      return;
    }
    if (input.key) {
      if (!keys.set(input.provider, input.key, { remember: input.remember })) {
        announce('this browser blocked storage — the key was not saved', 'err');
        return;
      }
    } else if (!keys.has(input.provider)) {
      announce(`no key entered for ${r.label}`, 'err');
      return;
    }
    keys.saveModelNames(input.provider, explicit);
    keys.consent(input.provider, true);
    announce(`${r.label} connected: key lives in this browser's storage${input.remember ? '' : ' for this visit'}; calls go browser → ${r.label} only`);
    refreshDialog();
    if (openDone) openDone();
  }

  /* Row state changes AND picker-affecting actions must rebuild both the
     dialog rows and the model picker: a cloud option that outlives its
     provider reads as connected when it is not. */
  function syncPicker() {
    refreshDialog();
    if (openDone) openDone();
  }

  function closeDialog() {
    if (dialogEl) AGS.ui.modal.close(dialogEl);
    if (openDone) { const done = openDone; openDone = null; done(); }
  }

  function openManager(onDone) {
    openDone = typeof onDone === 'function' ? onDone : null;
    if (!dialogEl || !document.body.contains(dialogEl)) {
      dialogEl = buildDialog();
      bindDialog();
    }
    AGS.ui.modal.open(dialogEl);
  }

  function init() { /* dialog is built on first open; nothing eager, no network */ }

  AGS.features.cloudConsent = {
    init,
    openManager,
    pickerOptions,
    isCloudModel,
    isManageValue,
    counterText,
    closeDialog,
  };
})(globalThis.AGS = globalThis.AGS || {});
