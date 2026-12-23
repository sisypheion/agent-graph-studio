/* Chat panel and console tab state. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { esc } = AGS.core.util;
  const { state } = AGS.core.store;
  const dom = AGS.core.dom;
  const consoleUi = AGS.ui.console;
  let fx = {};
  let runsRows = [];
  let runsRecords = [];
  let runsSelected = '';
  let runsError = '';
  let runsRequest = 0;

  function configure(effects) {
    fx = effects || {};
  }

  function pushChat(kind, text) {
    state.chat.push({ kind, text, t: Date.now() });
    if (state.chat.length > 120) state.chat.shift();
    renderChat();
  }

  function renderChat() {
    const log = document.getElementById('chat-log');
    if (!log) return;
    if (!state.chat.length) {
      log.innerHTML = '    <div class="chat-empty">Send a message. Decider nodes classify through the local System-One bridge when the pinned model is installed; the keyword table steps in when it is not.<br>The execution log records every step.</div>';
      return;
    }
    log.innerHTML = state.chat.map((m) => `<div class="chat-msg ${m.kind}">${esc(m.text)}</div>`).join('');
    log.scrollTop = log.scrollHeight;
  }

  function runTime(ts) {
    if (!ts) return '?';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return String(ts);
    return d.toLocaleString(undefined, {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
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
        + `<span class="run-when">${esc(runTime(row.started || row.ended))}</span>`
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

  async function sendChat() {
    if (state.running) { consoleUi.toast('A run is in progress', true); return; }
    const inputEl = document.getElementById('chat-input');
    const input = inputEl ? inputEl.value.trim() : '';
    if (!input) return;
    inputEl.value = '';
    state.lastMessage = input;
    switchConsoleTab('chat');
    pushChat('user', input);
    if (AGS.engine.realrun && AGS.engine.realrun.isServed()) {
      pushChat('trace', 'run: real execution (local Ollama via executor)');
      const realRes = await fx.runGraph();
      if (!realRes || realRes.cancelled) { pushChat('system', realRes && realRes.error ? realRes.error : 'Run stopped.'); return; }
      if (realRes.error) { pushChat('system', realRes.error); return; }
      const realLast = [...state.nodes].reverse()
        .map((n) => state.nodeOutput[n.id])
        .find((o) => o && (typeof o.content === 'string' || typeof o.text === 'string' || typeof o.output === 'string'));
      const text = realLast && (realLast.content || realLast.text || realLast.output);
      pushChat('assistant', text || 'Run complete (no text output).');
      return;
    }
    const plan = await fx.planRun(input);
    if (plan.error) { pushChat('system', plan.error); return; }
    pushChat('trace', `run: ${plan.steps.map((s) => s.node.config.title).join(' -> ')}`);
    const dec = Object.values(plan.decisions || {})[0];
    if (dec) {
      pushChat('trace', `decider: ${dec.source === 'systemone' ? `systemone (${dec.ms} ms)` : `keyword table (${dec.reason})`}`);
    }
    consoleUi.openConsole();
    const res = await fx.executePlan(plan, { input, chat: true, speed: 420 });
    fx.finishRun();
    if (res.cancelled) { pushChat('system', 'Run stopped.'); return; }
    const last = [...plan.steps].reverse().map((s) => state.nodeOutput[s.node.id]).find((o) => o && o.text);
    pushChat('assistant', (last && last.text) || fx.chatReply(input));
  }

  function switchConsoleTab(tab) {
    const next = tab === 'chat' || tab === 'runs' ? tab : 'log';
    state.consoleTab = next;
    const logBody = dom.consoleBodyEl;
    const chatBody = document.getElementById('chat-body');
    const runsBody = dom.runsBodyEl;
    document.querySelectorAll('.console-tab').forEach((b) => b.classList.toggle('active', b.dataset.ctab === next));
    if (logBody) logBody.hidden = next !== 'log';
    if (chatBody) chatBody.hidden = next !== 'chat';
    if (runsBody) runsBody.hidden = next !== 'runs';
    if (next === 'chat') renderChat();
    if (next === 'runs') renderRuns();
  }

  function bind() {
    document.querySelectorAll('.console-tab').forEach((b) => {
      b.addEventListener('click', () => {
        consoleUi.openConsole();
        switchConsoleTab(b.dataset.ctab);
      });
    });
    const send = document.getElementById('chat-send');
    if (send) send.addEventListener('click', sendChat);
    const input = document.getElementById('chat-input');
    if (input) input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); sendChat(); }
    });
    const runsBody = dom.runsBodyEl;
    if (runsBody) runsBody.addEventListener('click', (ev) => {
      const row = ev.target && ev.target.closest ? ev.target.closest('.run-row') : null;
      if (!row || !row.dataset || !row.dataset.runId) return;
      selectRun(row.dataset.runId);
    });
  }

  AGS.ui.chat = { configure, pushChat, renderChat, renderRuns, sendChat, switchConsoleTab, bind };
})(globalThis.AGS = globalThis.AGS || {});
