/* Chat panel and console tab state. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { esc, formatTime } = AGS.core.util;
  const { render: renderMarkdown } = AGS.core.markdown;
  const { state } = AGS.core.store;
  const dom = AGS.core.dom;
  const consoleUi = AGS.ui.console;
  const history = AGS.ui.chatHistory;
  const reports = AGS.ui.reports;
  const chatReview = AGS.ui.chatReview;
  const chatQueue = AGS.ui.chatQueue;
  let fx = {};
  let activeTurn = null;
  let draining = false;
  let turnEpoch = 0;
  let runsRows = [];
  let runsRecords = [];
  let runsSelected = '';
  let runsError = '';
  let runsRequest = 0;

  function configure(effects) {
    fx = effects || {};
    reports.configure({
      getState: () => state,
      getView: () => (fx.chatView && fx.chatView()) || {},
    });
  }

  function isSharedChatEnabled() {
    return history.isSharedEnabled();
  }

  function setSharedChatEnabled(enabled) {
    history.setSharedEnabled(enabled);
    if (!enabled) {
      clearChatHistory();
      state.chat = [];
      renderChat();
    }
  }

  function clearChatHistory() {
    history.clear();
    chatReview.reset();
  }

  function restoreTranscript() {
    chatReview.reset();
    state.chat = history.load().map((row) => ({
      kind: row.role,
      text: row.content,
      t: Date.now(),
    }));
    renderChat();
  }

  function pushChat(kind, text, meta) {
    const message = { kind, text, t: Date.now() };
    if (meta && typeof meta === 'object') Object.assign(message, meta);
    state.chat.push(message);
    if (state.chat.length > 120) state.chat.shift();
    renderChat();
  }

  function renderCompose() {
    const send = document.getElementById('chat-send');
    if (!send) return;
    send.textContent = state.running || activeTurn ? 'Queue' : 'Send';
  }

  function renderChat() {
    chatQueue.render(); renderCompose(); if (AGS.ui.chatNav) AGS.ui.chatNav.render();
    const log = document.getElementById('chat-log'); if (!log) return;
    const visible = state.chat.filter((m) => m.kind !== 'agent');
    if (!visible.length) {
      log.innerHTML = '    <div class="chat-empty">Send a message. Decider nodes classify through the local System-One bridge when the pinned model is installed; the keyword table steps in when it is not.<br>The execution log records every step.</div>';
      return;
    }
    log.innerHTML = visible.map((m) => {
      if (m.kind === 'assistant') return `<div class="chat-msg assistant">${renderMarkdown(m.text)}${AGS.ui.chatNav ? AGS.ui.chatNav.docsLink(m) : ''}</div>`;
      if (m.kind === 'review') return chatReview.html(m);
      return `<div class="chat-msg ${m.kind}">${esc(m.text)}</div>`;
    }).join('');
    log.scrollTop = log.scrollHeight;
  }

  function requestReview(request) {
    return chatReview.requestReview(request, renderChat);
  }

  function resolveReview(id, action, note, rejected = false) {
    return chatReview.resolveReview(id, action, note, rejected, renderChat);
  }

  function closePendingReview() {
    return chatReview.closePendingReview(renderChat);
  }

  function runGraphOf(runId) {
    const id = String(runId || '');
    const match = /^r-\d+-(?:test-)?(.+)$/.exec(id);
    return (match ? match[1] : id || 'run').replace(/_/g, ' ');
  }

  function runRecordHtml(rec) {
    const seq = rec.seq == null ? '?' : rec.seq;
    const title = rec.title == null ? (rec.node_id == null ? '?' : rec.node_id) : rec.title;
    const engine = rec.engine == null ? '?' : rec.engine;
    const wall = Number.isFinite(rec.wall_ms) ? `${Math.round(rec.wall_ms)} ms` : '?';
    const status = rec.status == null ? '?' : rec.status;
    const preview = rec.preview == null ? '' : String(rec.preview);
    return `<div class="run-record">`
      + `<span class="run-seq">#${esc(seq)}</span>`
      + `<span class="run-title">${esc(title)}</span>`
      + `<span class="run-meta">${esc(engine)} | ${esc(wall)} | ${esc(status)}</span>`
      + `<span class="run-preview">${esc(preview)}${rec.trunc ? '...' : ''}</span>`
      + `</div>`;
  }

  function renderRunsList() {
    const list = document.getElementById('runs-list');
    if (!list) return;
    if (!runsRows.length) {
      list.innerHTML = '<div class="runs-empty">No runs yet.</div>';
      return;
    }
    list.innerHTML = runsRows.map((row) => {
      const id = row.run_id || '';
      const nodes = row.records == null ? '?' : row.records;
      const isTest = /^r-\d+-test-/.test(id);
      const graph = runGraphOf(id);
      return `<button type="button" class="run-row${id === runsSelected ? ' active' : ''}" data-run-id="${esc(id)}">`
        + `<span class="run-when">${esc(formatTime(row.started || row.ended))}</span>`
        + `<span class="run-graph">${esc(graph)}${isTest ? ' (test)' : ''}</span>`
        + `<span class="run-nodes">${esc(nodes)} nodes</span>`
        + `</button>`;
    }).join('');
  }

  function renderRunDetail() {
    const detail = document.getElementById('runs-detail');
    if (!detail) return;
    if (runsError) {
      detail.innerHTML = `<div class="runs-empty">${esc(runsError)}</div>`;
      return;
    }
    if (!runsSelected) {
      detail.innerHTML = '<div class="runs-empty">Select a run to view its records.</div>';
      return;
    }
    if (!runsRecords.length) {
      detail.innerHTML = '<div class="runs-empty">No records in this run.</div>';
      return;
    }
    detail.innerHTML = runsRecords.map(runRecordHtml).join('');
  }

  async function selectRun(runId) {
    runsSelected = runId;
    runsRecords = [];
    runsError = '';
    renderRunsList();
    const detail = document.getElementById('runs-detail');
    if (detail) detail.innerHTML = '<div class="runs-empty">Loading run...</div>';
    try {
      const res = await fetch(`/runs/${encodeURIComponent(runId)}.jsonl`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const parsed = [];
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
          const rec = JSON.parse(line);
          if (rec && typeof rec === 'object' && !Array.isArray(rec)) parsed.push(rec);
        } catch {
          /* skip malformed lines */
        }
      }
      if (runsSelected !== runId) return;
      runsRecords = parsed;
    } catch {
      if (runsSelected !== runId) return;
      runsError = 'Could not load this run trace.';
    }
    renderRunDetail();
  }

  async function renderRuns() {
    const body = dom.runsBodyEl;
    if (!body) return;
    const request = ++runsRequest;
    runsRows = [];
    runsRecords = [];
    runsSelected = '';
    runsError = '';
    if (
      typeof location === 'undefined'
      || !location
      || typeof location.protocol !== 'string'
      || !location.protocol.startsWith('http')
      || typeof fetch !== 'function'
    ) {
      body.innerHTML = '<div class="runs-empty">Run traces are available when the studio is served over HTTP.</div>';
      return;
    }
    body.innerHTML = '<div class="runs-empty">Loading runs...</div>';
    try {
      const res = await fetch('/runs', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (request !== runsRequest) return;
      runsRows = Array.isArray(data && data.runs) ? data.runs : [];
    } catch {
      if (request !== runsRequest) return;
      body.innerHTML = '<div class="runs-empty">Run traces could not be loaded.</div>';
      return;
    }
    body.innerHTML = '<div class="runs-list" id="runs-list"></div><div class="runs-detail" id="runs-detail"></div>';
    renderRunsList();
    renderRunDetail();
  }

  async function runChatTurn(input, epoch) {
    const served = AGS.core.http.isLocalServe();
    const realrun = AGS.engine.realrun;
    const realReady = !!(realrun && realrun.isServed());
    if (served && !realReady) {
      pushChat('system', 'This served page did not load the real execution module. Reload the page before sending; no mock reply was produced.');
      return;
    }
    if (served && AGS.ui.buildGuard && AGS.ui.buildGuard.isStale()) {
      pushChat('system', 'Studio files changed since this page loaded. Reload the page before sending; no mock reply was produced.');
      return;
    }
    state.lastMessage = input;
    pushChat('user', input);
    const docMark = AGS.ui.chatNav ? AGS.ui.chatNav.markDocs() : null;
    if (realReady) {
      const scope = (fx.chatScope && fx.chatScope()) || null;
      const sharing = !!(scope && isSharedChatEnabled());
      const prior = sharing ? history.load() : [];
      if (sharing && prior.length) pushChat('trace', `shared memory: ${prior.length} prior message(s)`);
      const conversation = sharing ? prior.concat([{ role: 'user', content: input }]) : null;
      const realRes = await fx.runGraph({ ...(conversation ? { messages: conversation } : {}), chat: true });
      if (epoch !== turnEpoch) return;
      if (!realRes || realRes.cancelled) { pushChat('system', realRes && realRes.error ? realRes.error : 'Run stopped.'); return; }
      if (realRes.error) { pushChat('system', realRes.error); return; }
      const realLast = [...state.nodes].reverse().map((n) => state.nodeOutput[n.id])
        .find((o) => o && (typeof o.content === 'string' || typeof o.text === 'string' || typeof o.output === 'string'));
      const text = realLast && (realLast.content || realLast.text || realLast.output);
      const reply = text || 'Run complete (no text output).';
      pushChat('assistant', reply, AGS.ui.chatNav ? AGS.ui.chatNav.docMeta(docMark) : undefined);
      if (sharing) history.remember(input, reply);
      reports.save(input, reply);
      return;
    }
    const plan = await fx.planRun(input);
    if (epoch !== turnEpoch) return;
    if (plan.error) { pushChat('system', plan.error); return; }
    pushChat('trace', `run: ${plan.steps.map((s) => s.node.config.title).join(' -> ')}`);
    const dec = Object.values(plan.decisions || {})[0];
    if (dec) pushChat('trace', `decider: ${dec.source === 'systemone' ? `systemone (${dec.ms} ms)` : `keyword table (${dec.reason})`}`);
    consoleUi.openConsole();
    const res = await fx.executePlan(plan, { input, chat: true, speed: 420 });
    fx.finishRun();
    if (epoch !== turnEpoch) return;
    if (res.cancelled) { pushChat('system', 'Run stopped.'); return; }
    const last = [...plan.steps].reverse().map((s) => state.nodeOutput[s.node.id]).find((o) => o && o.text);
    const reply = (last && last.text) || fx.chatReply(input);
    pushChat('assistant', reply, AGS.ui.chatNav ? AGS.ui.chatNav.docMeta(docMark) : undefined);
    reports.save(input, reply);
  }

  async function sendChat(forcedText) {
    const fromQueue = typeof forcedText === 'string';
    const inputEl = document.getElementById('chat-input');
    const input = (fromQueue ? forcedText : (inputEl ? inputEl.value : '')).trim();
    if (!input) return;
    switchConsoleTab('chat');
    if (state.running || activeTurn) {
      chatQueue.enqueue(input);
      if (inputEl && !fromQueue) inputEl.value = '';
      state.lastMessage = input;
      renderChat();
      return;
    }
    if (inputEl && !fromQueue) inputEl.value = '';
    const turn = runChatTurn(input, ++turnEpoch);
    activeTurn = turn;
    try { await turn; } finally {
      if (activeTurn === turn) activeTurn = null;
      renderChat();
      if (!state.running && chatQueue.list().length) drainQueue();
    }
  }

  function drainQueue() {
    if (draining || activeTurn || state.running) return;
    const next = chatQueue.shift();
    if (!next) return;
    draining = true;
    renderChat();
    Promise.resolve(sendChat(next.text)).catch(() => {}).finally(() => {
      draining = false;
      if (!activeTurn && !state.running && chatQueue.list().length) drainQueue();
    });
  }

  function onRunFinished() {
    renderChat();
    if (!activeTurn && !state.running) drainQueue();
  }

  async function interruptAndSend() {
    if (!chatQueue.list().length) return;
    const previous = activeTurn;
    turnEpoch += 1;
    if (fx.interruptRun) fx.interruptRun(true);
    else if (fx.cancelRun) fx.cancelRun(true);
    if (previous) { try { await previous; } catch { /* turn ended */ } }
    renderChat();
    if (!activeTurn && !state.running && chatQueue.list().length) drainQueue();
  }

  function switchConsoleTab(tab) {
    const next = tab === 'chat' || tab === 'runs' || tab === 'reports' || tab === 'documents' || tab === 'trails'
      ? tab : 'log';
    state.consoleTab = next; if (AGS.ui.chatNav) AGS.ui.chatNav.sync(next);
    const logBody = dom.consoleBodyEl;
    const chatBody = document.getElementById('chat-body');
    const runsBody = dom.runsBodyEl;
    document.querySelectorAll('.console-tab').forEach((b) => b.classList.toggle('active', b.dataset.ctab === next));
    if (logBody) logBody.hidden = next !== 'log';
    if (chatBody) chatBody.hidden = next !== 'chat';
    if (runsBody) runsBody.hidden = next !== 'runs';
    if (dom.documentsBodyEl) dom.documentsBodyEl.hidden = next !== 'documents';
    if (dom.reportsBodyEl) dom.reportsBodyEl.hidden = next !== 'reports';
    if (dom.trailsBodyEl) dom.trailsBodyEl.hidden = next !== 'trails';
    if (next === 'chat') renderChat();
    if (next === 'documents') AGS.ui.documents.render();
    if (next === 'runs') renderRuns();
    if (next === 'reports') reports.render();
    if (next === 'trails') AGS.features.trails.showConsoleTrails();
  }

  function bind() {
    document.querySelectorAll('.console-tab').forEach((b) => {
      b.addEventListener('click', () => {
        consoleUi.openConsole();
        switchConsoleTab(b.dataset.ctab);
      });
    });
    const share = document.getElementById('chat-share-context');
    if (share) {
      const enabled = isSharedChatEnabled();
      share.checked = enabled;
      if (!enabled) clearChatHistory();
      share.addEventListener('change', () => setSharedChatEnabled(share.checked));
    }
    const send = document.getElementById('chat-send');
    if (send) send.addEventListener('click', sendChat);
    const input = document.getElementById('chat-input');
    if (input) input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); sendChat(); }
    });
    const chatLog = document.getElementById('chat-log');
    chatReview.bind(chatLog);
    if (AGS.ui.chatNav) AGS.ui.chatNav.bind();
    chatQueue.bind(interruptAndSend);
    const runsBody = dom.runsBodyEl;
    if (runsBody) runsBody.addEventListener('click', (ev) => {
      const row = ev.target && ev.target.closest ? ev.target.closest('.run-row') : null;
      if (!row || !row.dataset || !row.dataset.runId) return;
      selectRun(row.dataset.runId);
    });
    reports.bind();
  }

  AGS.ui.chat = {
    configure,
    pushChat,
    renderChat,
    requestReview,
    resolveReview,
    closePendingReview,
    renderRuns,
    sendChat,
    renderCompose,
    onRunFinished,
    interruptAndSend,
    switchConsoleTab,
    bind,
    clearChatHistory,
    restoreTranscript,
    isSharedChatEnabled,
  };
})(globalThis.AGS = globalThis.AGS || {});
