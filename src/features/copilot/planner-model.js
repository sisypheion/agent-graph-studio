/* Copilot local model planner: request, normalization and one repair pass. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};
  AGS.features.copilot = AGS.features.copilot || {};

  const { state } = AGS.core.store;
  const { NODE_TYPES, humanPrompt } = AGS.domain.vocabulary;
  const tools = AGS.features.copilot.tools;
  const { COPILOT_TOOLS, resolveNodeRef } = tools;
  const { copilotToolSpecs, COPILOT_SYSTEM_PROMPT, graphContextForModel } = AGS.features.copilot.prompt;
  const templateList = () => AGS.features.templates.templateList();

  // Prior turns of this page session, fed back to the planner so a follow-up
  // ("Did you do it?") arrives with context. In-memory only, capped, mirrored
  // to localStorage so a reload does not amnesiac the planner.
  const copilotTranscript = [];
  const COPILOT_HISTORY_MAX = 12;
  const COPILOT_THREAD_KEY = 'agent-graph-studio:copilot-thread';

  function trimCopilotTranscript() {
    while (copilotTranscript.length > COPILOT_HISTORY_MAX) copilotTranscript.shift();
    saveCopilotTranscript();
  }

  function callsSummary(calls) {
    return calls.map((c) => `${c.tool}(${JSON.stringify(c.args || {})})`).join('; ');
  }

  function loadCopilotTranscript() {
    try {
      const rows = JSON.parse(localStorage.getItem(COPILOT_THREAD_KEY) || '[]');
      if (Array.isArray(rows)) {
        const good = rows.filter((r) => r && typeof r.content === 'string' && (r.role === 'user' || r.role === 'assistant'));
        copilotTranscript.push(...good.slice(-COPILOT_HISTORY_MAX));
      }
    } catch (err) {
      // corrupt stored thread: start empty
    }
  }

  function saveCopilotTranscript() {
    try {
      localStorage.setItem(COPILOT_THREAD_KEY, JSON.stringify(copilotTranscript.slice(-COPILOT_HISTORY_MAX)));
    } catch (err) {
      // storage full or unavailable: thread stays in memory only
    }
  }

  // One-line forensics per planning turn, kept next to the transcript so a
  // misbehaving turn is readable after the fact instead of reproduced.
  const COPILOT_DIAG_KEY = 'agent-graph-studio:copilot-diag';
  const COPILOT_DIAG_MAX = 8;

  function recordCopilotDiag(diag) {
    try {
      const rows = JSON.parse(localStorage.getItem(COPILOT_DIAG_KEY) || '[]');
      const list = Array.isArray(rows) ? rows : [];
      list.push(diag);
      while (list.length > COPILOT_DIAG_MAX) list.shift();
      localStorage.setItem(COPILOT_DIAG_KEY, JSON.stringify(list));
    } catch (err) {
      // diagnostics are a courtesy: never let them break a planning turn
    }
    renderCopilotDiag();
  }

  function renderCopilotDiag() {
    if (typeof document === 'undefined') return;
    const el = document.getElementById('copilot-diag');
    if (!el) return;
    let rows = [];
    try {
      rows = JSON.parse(localStorage.getItem(COPILOT_DIAG_KEY) || '[]');
    } catch (err) {
      rows = [];
    }
    const last = Array.isArray(rows) && rows.length ? rows[rows.length - 1] : null;
    el.textContent = last
      ? `planner: ${last.model} - ${last.secs}s, ${last.historyMsgs} history msg${last.historyMsgs === 1 ? '' : 's'}, ${last.rounds} round${last.rounds === 1 ? '' : 's'}, ${last.calls ? `${last.calls} tool call${last.calls === 1 ? '' : 's'}` : `${last.responseChars}-char reply`}${last.error ? `, error: ${last.error}` : ''}`
      : '';
  }

  function normalizeModelCalls(calls) {
    const bad = calls.filter((c) => !COPILOT_TOOLS[c.tool]);
    if (bad.length) throw new Error(`model proposed unknown tool(s): ${bad.map((c) => c.tool).join(', ')}`);
    const usedTitles = new Set(state.nodes.map((n) => n.config.title.toLowerCase()));
    let lastNewTitles = [];
    const normalized = calls.map((call) => {
      const args = { ...(call.args || {}) };
      if (Array.isArray(args) || typeof args !== 'object') throw new Error(`invalid arguments for ${call.tool}`);
      const useNew = (value) => {
        if (!lastNewTitles.length || typeof value !== 'string') return value;
        return lastNewTitles.includes(value.trim().toLowerCase()) ? '@new' : value;
      };
      if (call.tool === 'connect') {
        args.from = useNew(args.from);
        args.to = useNew(args.to);
      }
      if (call.tool === 'add_node') {
        const type = String(args.type || '').toLowerCase();
        if (!NODE_TYPES[type]) throw new Error(`unknown node type "${args.type}"`);
        const fallback = NODE_TYPES[type].defaults.title;
        const requested = typeof args.title === 'string' ? args.title.trim().slice(0, 80) : '';
        let title = requested;
        if (!title || usedTitles.has(title.toLowerCase())) {
          title = fallback;
          let n = 2;
          while (usedTitles.has(title.toLowerCase())) title = `${fallback} ${n++}`;
        }
        args.title = title;
        usedTitles.add(title.toLowerCase());
        lastNewTitles = [title.toLowerCase()];
        if (requested && requested.toLowerCase() !== title.toLowerCase()) lastNewTitles.push(requested.toLowerCase());
        if (type === 'human') {
          const given = typeof args.prompt === 'string' ? args.prompt.trim().slice(0, 240) : '';
          args.prompt = given || humanPrompt(args.after);
        } else {
          delete args.prompt;
        }
      }
      return { tool: call.tool, args };
    });
    // A model often emits only add_node(after=...). The placement is incomplete
    // without its edge, so complete the pair and show it in the proposal.
    const out = [];
    normalized.forEach((call, i) => {
      out.push(call);
      if (call.tool !== 'add_node' || !call.args.after) return;
      const next = normalized[i + 1];
      const anchor = String(call.args.after).trim().toLowerCase();
      const already = next
        && next.tool === 'connect'
        && String(next.args.from || '').trim().toLowerCase() === anchor
        && String(next.args.to || '').trim() === '@new';
      if (!already) out.push({ tool: 'connect', args: { from: call.args.after, to: '@new' } });
    });

    // Fail before showing a plan when a reference cannot resolve in this graph.
    const known = new Set(state.nodes.map((n) => n.config.title.toLowerCase()));
    const checkRef = (ref, what) => {
      const value = typeof ref === 'string' ? ref.trim() : '';
      if (!value) throw new Error(`${what} is missing`);
      if (value === '@new') return;
      if (known.has(value.toLowerCase())) return;
      const hit = resolveNodeRef(value);
      if (hit.error) throw new Error(hit.error);
      known.add(hit.node.config.title.toLowerCase());
    };
    out.forEach((call) => {
      if (call.tool === 'add_node' && call.args.after) checkRef(call.args.after, 'placement anchor');
      if (call.tool === 'connect') {
        checkRef(call.args.from, 'connection source');
        checkRef(call.args.to, 'connection target');
      }
      if (call.tool === 'rename_node' || call.tool === 'delete_node' || call.tool === 'set_breakpoint') {
        checkRef(call.args.node, 'node');
      }
      if (call.tool === 'add_channel' && !(typeof call.args.key === 'string' && call.args.key.trim())) {
        throw new Error('state channel key is missing');
      }
      if (call.tool === 'load_template' && !templateList().some((t) => t.id === call.args.id)) {
        throw new Error(`unknown template "${call.args.id}"`);
      }
    });
    return out;
  }

  // A planning model's first response is not always usable: some models emit
  // add_node without the required type, reply with a JSON array in content
  // instead of native tool calls, or return nothing at all. requestModelPlan
  // resolves a plan in this order: native tool calls, calls parsed from the
  // reply's JSON, then one bounded repair turn that re-asks with the failure.
  // Prose replies (clarifying questions) are shown unchanged; other failures throw.
  function callsFromContent(content) {
    const text = String(content || '');
    const clampArgs = (v) => {
      if (typeof v === 'string') {
        try {
          v = JSON.parse(v);
        } catch (err) {
          return {};
        }
      }
      return v && typeof v === 'object' ? v : {};
    };
    for (const open of ['[', '{']) {
      const close = open === '[' ? ']' : '}';
      const a = text.indexOf(open);
      if (a < 0) continue;
      const b = text.lastIndexOf(close);
      if (b <= a) continue;
      let parsed;
      try {
        parsed = JSON.parse(text.slice(a, b + 1));
      } catch (err) {
        continue;
      }
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.calls) ? parsed.calls : [];
      const calls = list.flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return [];
        if (entry.function && entry.function.name) {
          return [{ tool: entry.function.name, args: clampArgs(entry.function.arguments) }];
        }
        const tool = entry.tool || entry.name;
        if (!tool) return [];
        return [{ tool, args: clampArgs(entry.args !== undefined ? entry.args : entry.arguments) }];
      });
      if (calls.length) return calls;
    }
    return [];
  }

  async function chatPlanOnce(model, messages, fetchImpl = globalThis.fetch) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180000);
    let data;
    try {
      if (String(model).startsWith('cloud:')) {
        /* Cloud path: browser-direct provider call. fetchCloud fails closed on
           missing consent / key / https, and its refusal copy names the Connect
           models dialog — pass those errors through untouched. */
        data = await AGS.domain.cloudmodels.fetchCloud(
          model,
          { messages, tools: copilotToolSpecs() },
          { fetchImpl, signal: controller.signal },
        );
      } else {
        let res;
        try {
          res = await fetchImpl('/ollama/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              model,
              stream: false,
              think: false,
              options: { temperature: 0, num_predict: 512 },
              messages,
              tools: copilotToolSpecs(),
            }),
          });
        } catch (err) {
          if (err && err.name === 'AbortError') throw new Error('the model took longer than 180 seconds');
          throw new Error(`could not reach the local model bridge (${err.message || err})`);
        }
        data = await res.json().catch(() => null);
        if (!res.ok || !data) throw new Error((data && data.error) || `bridge returned HTTP ${res.status}`);
      }
    } catch (err) {
      if (err && err.name === 'AbortError') throw new Error('the model took longer than 180 seconds');
      throw err;
    } finally {
      clearTimeout(timer);
    }
    if (data.error) throw new Error(typeof data.error === 'object' && data.error && data.error.message ? data.error.message : String(data.error));
    const msg = data.message || {};
    const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    const calls = rawCalls.map((tc) => {
      const fn = tc.function || tc;
      let args = fn.arguments;
      if (typeof args === 'string') {
        try {
          args = JSON.parse(args);
        } catch (err) {
          args = {};
        }
      }
      return { tool: fn.name, args: args && typeof args === 'object' ? args : {} };
    });
    return { calls, content: String(msg.content || '').trim() };
  }

  async function requestModelPlan(text, model, history, fetchImpl = globalThis.fetch) {
    if (typeof location !== 'undefined' && location.protocol === 'file:') {
      throw new Error('model mode needs `python3 serve.py`; reload from http://127.0.0.1:8770');
    }
    const diag = {
      at: new Date().toISOString(),
      model,
      historyMsgs: Array.isArray(history) ? Math.min(history.length, COPILOT_HISTORY_MAX) : 0,
      rounds: 1,
      responseChars: 0,
      calls: 0,
      error: null,
      secs: 0,
    };
    const t0 = performance.now();
    try {
      const plan = await planWithRepair(text, model, history, diag, fetchImpl);
      diag.calls = plan.calls.length;
      return plan;
    } catch (err) {
      diag.error = String((err && err.message) || err);
      throw err;
    } finally {
      diag.secs = Math.round(((performance.now() - t0) / 1000) * 10) / 10;
      recordCopilotDiag(diag);
    }
  }

  async function planWithRepair(text, model, history, diag, fetchImpl = globalThis.fetch) {
    const base = (extra) => [
      { role: 'system', content: COPILOT_SYSTEM_PROMPT },
      ...(Array.isArray(history) ? history.slice(-COPILOT_HISTORY_MAX) : []),
      { role: 'user', content: `Current graph:\n${JSON.stringify(graphContextForModel())}\n\nRequest: ${text}` },
      ...(Array.isArray(extra) ? extra : []),
    ];
    const resolve = (r) => {
      if (r.calls.length) return { calls: normalizeModelCalls(r.calls), fromContent: false };
      const parsed = callsFromContent(r.content);
      if (parsed.length) return { calls: normalizeModelCalls(parsed), fromContent: true };
      return null;
    };
    const repairText = (reason) =>
      `Your previous response could not be used (${reason}). Re-plan the same request now: call the provided tools, never answer in prose, and include EVERY required argument (add_node needs "type", one of ${Object.keys(NODE_TYPES).join('|')}).`;
    const first = await chatPlanOnce(model, base(), fetchImpl);
    diag.responseChars = first.content.length;
    try {
      const plan = resolve(first);
      if (plan) return { calls: plan.calls, note: plan.fromContent ? "planned from the model's JSON reply" : '' };
      if (first.content) return { calls: [], note: first.content };
    } catch (err) {
      diag.rounds = 2;
      const second = await chatPlanOnce(model, base([{ role: 'user', content: repairText(err.message) }]), fetchImpl);
      diag.responseChars = second.content.length;
      let fixed = null;
      try {
        fixed = resolve(second);
      } catch (err2) {
        throw new Error(`still unusable after one repair pass (${err2.message}; first pass: ${err.message})`);
      }
      if (fixed) return { calls: fixed.calls, note: 'repaired on a second pass' };
      throw new Error(`still unusable after one repair pass (${err.message})`);
    }
    diag.rounds = 3;
    const third = await chatPlanOnce(model, base([{ role: 'user', content: repairText('your reply contained no tool calls and no text') }]), fetchImpl);
    diag.responseChars = third.content.length;
    try {
      const plan = resolve(third);
      if (plan) return { calls: plan.calls, note: 'planned after one repair pass' };
    } catch (err) {
      throw new Error(`still unusable after a repair pass (${err.message})`);
    }
    if (third.content) return { calls: [], note: third.content };
    throw new Error('the model returned no tool calls, even after a repair pass');
  }

  AGS.features.copilot.plannerModel = {
    COPILOT_HISTORY_MAX,
    COPILOT_THREAD_KEY,
    COPILOT_DIAG_KEY,
    COPILOT_DIAG_MAX,
    callsSummary,
    getTranscript: () => copilotTranscript,
    loadCopilotTranscript,
    saveCopilotTranscript,
    trimCopilotTranscript,
    recordCopilotDiag,
    renderCopilotDiag,
    normalizeModelCalls,
    callsFromContent,
    chatPlanOnce,
    requestModelPlan,
    planWithRepair,
  };
})(globalThis.AGS = globalThis.AGS || {});
