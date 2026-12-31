/* Copilot drawer UI: proposal preview, apply/undo and model selector.
   Size note: the drawer is one cohesive surface - proposal cards, their
   dry-run/apply/undo state and the model selector - kept together so the
   card's actions stay with the preview they depend on. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};
  AGS.features.copilot = AGS.features.copilot || {};

  const { clone, esc } = AGS.core.util;
  const { state, saveState } = AGS.core.store;
  const { NODE_TYPES } = AGS.domain.vocabulary;
  const { PREFERRED_MODEL, hasCap, refreshLocalModels } = AGS.domain.models;
  const localModels = () => AGS.domain.models.localModels();
  const consoleUi = AGS.ui.console;
  const { log, toast } = consoleUi;
  const chatUi = AGS.ui.chat;
  const overlayUi = AGS.ui.overlay;
  const tools = AGS.features.copilot.tools;
  const rules = AGS.features.copilot.rules;
  const planner = AGS.features.copilot.plannerModel;

  const COPILOT_MODEL_KEY = 'agent-graph-studio:copilot-model';
  let copilotModelName = 'rules';
  let copilotBusy = false;
  const copilotStack = [];
  const SNAPSHOT_LIMIT = 20;

  let copilotEl = null;
  let copilotLogEl = null;
  let copilotUndoEl = null;
  let bound = false;

  function ensureEls() {
    if (!copilotEl) copilotEl = document.getElementById('copilot');
    if (!copilotLogEl) copilotLogEl = document.getElementById('copilot-log');
    if (!copilotUndoEl) copilotUndoEl = document.getElementById('copilot-undo');
  }

  function updateCopilotUndo() {
    ensureEls();
    copilotUndoEl.disabled = copilotStack.length === 0;
    copilotUndoEl.textContent = copilotStack.length ? `Undo ${copilotStack.length}` : 'Undo';
  }

  function cpScroll() {
    ensureEls();
    copilotLogEl.scrollTop = copilotLogEl.scrollHeight;
  }

  /* The local model replies in markdown and the drawer used to paste it raw.
     Escape first, then convert the small subset models actually emit: bold,
     italics, inline code, and - / 1. lists. User bubbles stay verbatim. */
  function mdToHtml(text) {
    const inline = (s) =>
      String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/`([^`]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
    const html = [];
    let list = '';
    const close = () => {
      if (list) {
        html.push(`</${list}>`);
        list = '';
      }
    };
    for (const raw of String(text).split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) {
        close();
        continue;
      }
      const item = line.match(/^([-*]|\d+\.)\s+(.*)$/);
      if (item) {
        const kind = item[1] === '-' || item[1] === '*' ? 'ul' : 'ol';
        if (list !== kind) {
          close();
          html.push(`<${kind}>`);
          list = kind;
        }
        html.push(`<li>${inline(item[2])}</li>`);
        continue;
      }
      close();
      html.push(`<p>${inline(line)}</p>`);
    }
    close();
    return html.join('');
  }

  function cpAdd(kind, text) {
    ensureEls();
    const el = document.createElement('div');
    el.className = `cp-msg ${kind}`;
    if (kind === 'assistant') {
      el.classList.add('md');
      el.innerHTML = mdToHtml(text);
    } else {
      el.textContent = text;
    }
    copilotLogEl.appendChild(el);
    cpScroll();
    return el;
  }

  /* Dry-run the proposed calls the same way Apply would run them: mutate, capture,
     then restore. The preview's per-call lines are the executor's own messages, so
     the preview cannot drift from what Apply does. */
  function previewProposal(calls) {
    const before = tools.snapshotGraph();
    const chatBackup = clone(state.chat);
    consoleUi.setSuppressed(true);
    tools.resetLastNew();
    const results = [];
    let after;
    try {
      for (const call of calls) {
        const res = tools.runCopilotTool(call.tool, call.args);
        results.push({ tool: call.tool, ok: res.ok, message: res.message });
        if (!res.ok) break;
      }
      after = tools.snapshotGraph();
    } finally {
      consoleUi.setSuppressed(false);
      tools.restoreSnapshot(before);
      state.chat = chatBackup;
      chatUi.renderChat();
      tools.resetLastNew();
    }
    return { results, after, before };
  }

  /* What would visibly differ, expressed in graph terms the drawer can list. */
  function graphDiff(before, after) {
    const lines = [];
    const add = (text, rm) => lines.push(rm ? { text, rm: true } : { text });
    if (before.name !== after.name) add(`Rename graph "${before.name}" -> "${after.name}"`);
    const title = (g, id) => {
      const n = (g.nodes || []).find((x) => x.id === id);
      return n ? `"${n.config.title}"` : id;
    };
    const label = (n) => (NODE_TYPES[n.type] ? NODE_TYPES[n.type].label : n.type);
    const beforeNodes = new Map(before.nodes.map((n) => [n.id, n]));
    const afterNodes = new Map(after.nodes.map((n) => [n.id, n]));
    for (const n of after.nodes) if (!beforeNodes.has(n.id)) add(`Add ${label(n)} node "${n.config.title}"`);
    for (const n of before.nodes) if (!afterNodes.has(n.id)) add(`Remove ${label(n)} node "${n.config.title}"`);
    for (const n of after.nodes) {
      const b = beforeNodes.get(n.id);
      if (!b) continue;
      if (b.config.title !== n.config.title) add(`Rename "${b.config.title}" -> "${n.config.title}"`);
      if (b.config.model !== n.config.model) add(`Change model of "${n.config.title}" -> ${n.config.model}`);
    }
    const edgeKey = (e) => `${e.from}->${e.to}${e.fromPort ? `[${e.fromPort}]` : ''}`;
    const beforeEdges = new Set(before.edges.map(edgeKey));
    const afterEdges = new Set(after.edges.map(edgeKey));
    for (const e of after.edges) if (!beforeEdges.has(edgeKey(e))) add(`Connect ${title(after, e.from)} -> ${title(after, e.to)}`);
    for (const e of before.edges) if (!afterEdges.has(edgeKey(e))) add(`Disconnect ${title(before, e.from)} -> ${title(before, e.to)}`);
    const chanKey = (c) => `${c.key}:${c.type}:${c.reducer || ''}`;
    const beforeChan = new Set(before.schema.map(chanKey));
    for (const c of after.schema) if (!beforeChan.has(chanKey(c))) add(`Add state channel "${c.key}" (${c.type}${c.reducer ? `, ${c.reducer}` : ''})`);
    const bpSet = (g) => new Set((g.breakpoints || []).map((id) => title(g, id)));
    const beforeBp = bpSet(before);
    const afterBp = bpSet(after);
    for (const t of afterBp) if (!beforeBp.has(t)) add(`Set breakpoint before ${t}`);
    for (const t of beforeBp) if (!afterBp.has(t)) add(`Remove breakpoint from ${t}`);
    return lines;
  }

  function cpAddPlan(calls, note, onSettled) {
    ensureEls();
    let preview = null;
    if (!state.running) {
      try {
        preview = previewProposal(calls);
      } catch (err) {
        log(`Copilot preview failed (${err.message || err}); showing the raw plan`, 'warn');
      }
    }
    const failIdx = preview ? preview.results.findIndex((r) => !r.ok) : -1;

    const card = document.createElement('div');
    card.className = 'cp-plan';

    const head = document.createElement('div');
    head.className = 'cp-plan-head';
    const left = document.createElement('span');
    left.innerHTML = `Proposed <strong>${calls.length}</strong> tool call${calls.length === 1 ? '' : 's'}`;
    const right = document.createElement('span');
    right.textContent = 'nothing applied';
    head.append(left, right);
    card.appendChild(head);

    if (!preview) {
      const warn = document.createElement('div');
      warn.className = 'cp-note';
      warn.textContent = 'Dry-run preview unavailable: a run is in progress. The list below shows the raw plan.';
      card.appendChild(warn);
    } else {
      const diff = graphDiff(preview.before, preview.after);
      const box = document.createElement('div');
      box.className = 'cp-preview';
      const head2 = document.createElement('div');
      head2.className = 'cp-preview-head';
      head2.textContent = 'Dry-run of these calls (nothing applied yet)';
      box.appendChild(head2);
      const delta = document.createElement('div');
      delta.className = 'cp-preview-delta';
      delta.textContent = `${preview.before.nodes.length} nodes, ${preview.before.edges.length} edges -> ${preview.after.nodes.length} nodes, ${preview.after.edges.length} edges`;
      box.appendChild(delta);
      const list = document.createElement('ul');
      list.className = 'cp-preview-list';
      diff.slice(0, 10).forEach((item) => {
        const li = document.createElement('li');
        li.textContent = item.text;
        if (item.rm) li.className = 'rm';
        list.appendChild(li);
      });
      box.appendChild(list);
      if (diff.length > 10) {
        const more = document.createElement('div');
        more.className = 'cp-preview-more';
        more.textContent = `+ ${diff.length - 10} more changes`;
        box.appendChild(more);
      }
      card.appendChild(box);
    }

    const rows = calls.map((call, i) => {
      const row = document.createElement('div');
      row.className = 'cp-call';
      const tool = document.createElement('span');
      tool.className = 'cp-tool';
      tool.textContent = call.tool;
      row.appendChild(tool);
      if (preview) {
        const res = preview.results[i];
        const effect = document.createElement('div');
        effect.className = 'cp-effect';
        if (res) {
          effect.textContent = res.ok ? res.message : `fails: ${res.message}`;
          if (!res.ok) row.classList.add('err');
        } else {
          effect.textContent = 'would be skipped (an earlier call fails)';
          row.classList.add('skipped');
        }
        row.appendChild(effect);
      }
      const box = document.createElement('details');
      box.className = 'cp-args-box';
      const summary = document.createElement('summary');
      summary.textContent = 'args';
      const pre = document.createElement('pre');
      pre.textContent = JSON.stringify(call.args || {});
      box.append(summary, pre);
      row.appendChild(box);
      card.appendChild(row);
      return row;
    });

    if (note) {
      const n = document.createElement('div');
      n.className = 'cp-note';
      n.textContent = note;
      card.appendChild(n);
    }

    if (preview && failIdx !== -1) {
      const failing = document.createElement('div');
      failing.className = 'cp-note cp-note-err';
      failing.textContent = `This plan fails at call ${failIdx + 1}: ${preview.results[failIdx].message}. Apply is disabled - restate the request or fix the graph first.`;
      card.appendChild(failing);
    }

    const actions = document.createElement('div');
    actions.className = 'cp-plan-actions';
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.className = 'btn primary sm';
    apply.textContent = 'Apply';
    const discard = document.createElement('button');
    discard.type = 'button';
    discard.className = 'btn ghost sm';
    discard.textContent = 'Discard';
    if (preview && failIdx !== -1) apply.disabled = true;
    actions.append(apply, discard);
    card.appendChild(actions);

    apply.addEventListener('click', () => {
      if (state.running) {
        toast('Stop the run before changing the graph', true);
        return;
      }
      apply.disabled = true;
      discard.disabled = true;
      copilotStack.push(tools.snapshotGraph());
      if (copilotStack.length > SNAPSHOT_LIMIT) copilotStack.shift();
      tools.resetLastNew();
      let applied = 0;
      let failed = 0;
      let stop = false;
      calls.forEach((call, i) => {
        const row = rows[i];
        if (stop) {
          row.classList.add('skipped');
          row.querySelector('.cp-effect').textContent = 'skipped (an earlier call failed)';
          return;
        }
        const res = tools.runCopilotTool(call.tool, call.args);
        row.classList.add(res.ok ? 'done' : 'err');
        row.querySelector('.cp-effect').textContent = res.ok ? res.message : `fails: ${res.message}`;
        if (res.ok) applied += 1;
        else {
          failed += 1;
          stop = true;
        }
      });
      card.classList.add('applied');
      right.textContent = failed ? `applied ${applied}/${calls.length}` : 'applied';
      if (preview) {
        const headEl = card.querySelector('.cp-preview-head');
        if (headEl) headEl.textContent = failed ? `Dry-run of these calls (applied ${applied}/${calls.length})` : 'Dry-run of these calls (now applied)';
      }
      if (onSettled) onSettled(failed ? `applied ${applied}/${calls.length}` : 'applied');
      apply.remove();
      discard.remove();
      updateCopilotUndo();
      saveState();
      if (failed) {
        log(`Copilot: ${applied} applied, ${failed} failed`, 'error');
        toast(`Copilot applied ${applied} of ${calls.length} calls`, true);
      } else {
        log(`Copilot applied ${applied} tool call${applied === 1 ? '' : 's'}`, 'ok');
        toast('Copilot changes applied');
      }
    });

    discard.addEventListener('click', () => {
      card.classList.add('discarded');
      right.textContent = 'discarded';
      if (onSettled) onSettled('discarded');
      apply.disabled = true;
      discard.disabled = true;
      apply.remove();
      discard.remove();
    });

    copilotLogEl.appendChild(card);
    cpScroll();
  }

  async function submitCopilot(raw) {
    const text = String(raw || '').trim();
    if (!text) return;
    if (copilotBusy) {
      toast('The copilot is still planning; wait for the current request', true);
      return;
    }
    openCopilot(false);
    cpAdd('user', text);
    const transcript = planner.getTranscript();

    if (copilotModelName === 'rules') {
      const plan = rules.planCopilot(text);
      if (!plan.calls.length) {
        cpAdd('assistant', plan.note);
        return;
      }
      cpAddPlan(plan.calls, plan.note);
      return;
    }

    copilotBusy = true;
    const started = Date.now();
    const pending = cpAdd('assistant', `Planning with ${copilotModelName}... 0s`);
    const tick = setInterval(() => {
      pending.textContent = `Planning with ${copilotModelName}... ${Math.round((Date.now() - started) / 1000)}s`;
    }, 1000);
    try {
      const plan = await planner.requestModelPlan(text, copilotModelName, transcript);
      pending.remove();
      if (!plan.calls.length) {
        cpAdd('assistant', plan.note);
        transcript.push({ role: 'user', content: text }, { role: 'assistant', content: plan.note });
        planner.trimCopilotTranscript();
        log(`Copilot (${copilotModelName}) proposed no calls`, 'info');
        return;
      }
      const entry = { role: 'assistant', content: `Proposed ${plan.calls.length} tool call(s): ${planner.callsSummary(plan.calls)} (awaiting apply or discard)` };
      transcript.push({ role: 'user', content: text }, entry);
      planner.trimCopilotTranscript();
      cpAddPlan(plan.calls, plan.note, (status) => {
        entry.content = `Proposed ${plan.calls.length} tool call(s): ${planner.callsSummary(plan.calls)} - ${status}.`;
        planner.saveCopilotTranscript();
      });
      log(`Copilot (${copilotModelName}) proposed ${plan.calls.length} tool call${plan.calls.length === 1 ? '' : 's'}`, 'ok');
    } catch (err) {
      pending.remove();
      const msg = `Model planning failed: ${err.message || err}`;
      cpAdd('assistant', msg);
      transcript.push({ role: 'user', content: text }, { role: 'assistant', content: msg });
      planner.trimCopilotTranscript();
      log(`Copilot model error: ${err.message || err}`, 'error');
    } finally {
      clearInterval(tick);
      copilotBusy = false;
    }
  }

  function openCopilot(focus = true) {
    ensureEls();
    copilotEl.hidden = false;
    if (focus) {
      const input = document.getElementById('copilot-input');
      setTimeout(() => input.focus(), 20);
    }
  }

  function closeCopilot() {
    ensureEls();
    copilotEl.hidden = true;
  }

  function friendlyModelName(name) {
    const raw = String(name || '').trim();
    if (!raw) return 'model';
    const [base, tag] = raw.split(':');
    const family = base.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
    const variant = tag ? ` \u00b7 ${tag.replace(/[-_]+/g, ' ')}` : '';
    return `${family}${variant}`;
  }

  function updateCopilotMode() {
    const badge = document.getElementById('copilot-mode-badge');
    const select = document.getElementById('copilot-model');
    if (!badge || !select) return;
    copilotModelName = select.value || 'rules';
    badge.textContent = copilotModelName === 'rules' ? 'offline rules'
      : /^cloud:.+\/.+/.test(copilotModelName) ? 'cloud (billed)' : 'local model';
    localStorage.setItem(COPILOT_MODEL_KEY, copilotModelName);
  }

  function setCopilotStatus(text, kind) {
    const el = document.getElementById('copilot-model-status');
    if (!el) return;
    el.textContent = text;
    el.className = `cp-model-status${kind ? ` ${kind}` : ''}`;
  }

  async function refreshCopilotModels() {
    const select = document.getElementById('copilot-model');
    if (!select) return;
    if (!AGS.core.http.isLocalServe()) {
      select.innerHTML = '<option value="rules">Rules (offline)</option>';
      select.value = 'rules';
      copilotModelName = 'rules';
      const badge = document.getElementById('copilot-mode-badge');
      if (badge) badge.textContent = 'offline rules';
      if (AGS.core.http.isServedOrigin()) setCopilotStatus('hosted preview uses offline rules', '');
      else setCopilotStatus('open via serve.py for local models', 'err');
      return;
    }
    const catalog = await refreshLocalModels();
    const models = localModels().filter((m) => hasCap(m, 'tools'));
    const saved = localStorage.getItem(COPILOT_MODEL_KEY);
    const options = ['<option value="rules">Rules (offline)</option>'].concat(
      models.map((m) => {
        const detail = m.parameter_size && !String(m.name).includes(m.parameter_size) ? ` (${m.parameter_size})` : '';
        const label = `${friendlyModelName(m.name)}${detail}`;
        return `<option value="${esc(m.name)}" title="${esc(m.name)}">${esc(label)}</option>`;
      })
    );
    /* Cloud rows come from the consent gate: nothing cloud appears until the
       user has connected a provider in the Connect models dialog. */
    const cloudOpt = AGS.features.cloudConsent.pickerOptions();
    options.push(...cloudOpt);
    select.innerHTML = options.join('');
    const savedOk = saved && (saved === 'rules'
      || (AGS.features.cloudConsent.isCloudModel(saved) && AGS.domain.cloudmodels.connected(saved))
      || models.some((m) => m.name === saved));
    const preferred = (savedOk && saved)
      || (models.find((m) => m.name === PREFERRED_MODEL) || models[0] || {}).name
      || 'rules';
    select.value = preferred;
    copilotModelName = preferred;
    if (catalog.error) setCopilotStatus(catalog.error, 'err');
    else if (!models.length) setCopilotStatus('no tool-capable local models', 'err');
    else setCopilotStatus(`${models.length} local tool model${models.length === 1 ? '' : 's'}`, 'ok');
    const savedCloud = AGS.domain.cloudmodels.parseCloudModel(preferred);
    if (savedCloud) {
      const crow = AGS.domain.cloudmodels.row(savedCloud.provider);
      setCopilotStatus(`${(crow && crow.label) || savedCloud.provider} · ${AGS.domain.cloudkeys.calls(savedCloud.provider)} call${AGS.domain.cloudkeys.calls(savedCloud.provider) === 1 ? '' : 's'} this browser (billed by the provider)`, 'ok');
    }
    updateCopilotMode();
  }

  function bind() {
    if (bound) return;
    bound = true;
    ensureEls();
    document.getElementById('btn-copilot').addEventListener('click', () => {
      if (copilotEl.hidden) openCopilot();
      else closeCopilot();
    });
    document.getElementById('copilot-close').addEventListener('click', closeCopilot);
    const form = document.getElementById('copilot-form');
    const input = document.getElementById('copilot-input');
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const text = input.value;
      input.value = '';
      submitCopilot(text);
    });
    document.getElementById('copilot-chips').addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-cp-prompt]');
      if (btn) submitCopilot(btn.dataset.cpPrompt);
    });
    copilotUndoEl.addEventListener('click', () => {
      const snap = copilotStack.pop();
      if (!snap) return;
      tools.restoreSnapshot(snap);
      updateCopilotUndo();
      cpAdd('assistant', 'Undid the last applied proposal.');
      const transcript = planner.getTranscript();
      transcript.push({ role: 'assistant', content: 'Undid the last applied proposal.' });
      planner.trimCopilotTranscript();
      log('Copilot undid the last applied proposal', 'warn');
      toast('Undone');
    });
    const select = document.getElementById('copilot-model');
    select.addEventListener('change', () => {
      /* The manage row is an affordance, not a model: open the gate dialog and
         put the selection back where it was. */
      if (select.value === 'cloud-manage') {
        AGS.features.cloudConsent.openManager(() => refreshCopilotModels());
        select.value = copilotModelName || 'rules';
        updateCopilotMode();
        return;
      }
      updateCopilotMode();
      let status = copilotModelName === 'rules' ? 'offline rules planner' : `using ${copilotModelName}`;
      let kind = copilotModelName === 'rules' ? '' : 'ok';
      const cloudName = AGS.domain.cloudmodels.parseCloudModel(copilotModelName);
      if (cloudName) {
        const crow = AGS.domain.cloudmodels.row(cloudName.provider);
        const n = AGS.domain.cloudkeys.calls(cloudName.provider);
        status = `cloud · ${(crow && crow.label) || cloudName.provider} · ${n} call${n === 1 ? '' : 's'} this browser (billed by the provider)`;
        kind = 'ok';
      }
      setCopilotStatus(status, kind);
    });
    updateCopilotUndo();
    planner.loadCopilotTranscript();
    planner.renderCopilotDiag();
    refreshCopilotModels();
    overlayUi.register({ isOpen: () => !copilotEl.hidden, close: closeCopilot });
  }

  AGS.features.copilot.drawer = {
    bind,
    openCopilot,
    closeCopilot,
    modelName: () => copilotModelName,
  };
})(globalThis.AGS = globalThis.AGS || {});
