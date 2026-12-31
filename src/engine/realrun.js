/* Real execution through serve.py's GraphExecutor bridge (NDJSON events). */
(function (AGS) {
  'use strict';
  AGS.engine = AGS.engine || {};

  const { state } = AGS.core.store;
  const { isLocalServe } = AGS.core.http;
  const { NODE_TYPES } = AGS.domain.vocabulary;
  const { outputLine } = AGS.engine.mock;
  const {
    headerRecord, nodeRecord, footerRecord, makeRunId, tracePost,
  } = AGS.engine.trace;

  let active = null;
  let clientSeq = 0;

  function nextClientId() {
    clientSeq += 1;
    return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${clientSeq}`;
  }

  function isServed() {
    return isLocalServe() && typeof fetch === 'function';
  }

  function nodeById(id) {
    return state.nodes.find((n) => n.id === id) || null;
  }

  function truncationNotice(node) {
    const title = node.config.title || node.id;
    const limit = node.config.maxTokens ? ` (${node.config.maxTokens} tokens)` : '';
    return `${title} output was cut off at its token limit${limit}. Raise Max tokens for that node.`;
  }

  function outputText(output) {
    if (typeof output === 'string') return output.trim() ? output : '';
    if (!output || typeof output !== 'object') return '';
    for (const key of ['content', 'text', 'output']) {
      const value = output[key];
      if (typeof value === 'string' && value.trim()) return value;
    }
    return '';
  }

  async function eachLine(res, onLine) {
    if (!res.body || typeof res.body.getReader !== 'function') {
      const text = await res.text();
      for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (trimmed) onLine(JSON.parse(trimmed));
      }
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    const emit = (line) => {
      const trimmed = line.trim();
      if (trimmed) onLine(JSON.parse(trimmed));
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let index = buf.indexOf('\n');
      while (index >= 0) {
        emit(buf.slice(0, index));
        buf = buf.slice(index + 1);
        index = buf.indexOf('\n');
      }
    }
    buf += decoder.decode();
    for (const line of buf.split('\n')) emit(line);
  }

  async function postStream(url, payload, handlers = {}) {
    const init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    };
    if (handlers.signal) init.signal = handlers.signal;
    const res = await fetch(url, init);
    const ctype = (res.headers && typeof res.headers.get === 'function'
      && res.headers.get('content-type')) || '';
    if (!res.ok || !ctype.includes('ndjson')) {
      let detail = `HTTP ${res.status}`;
      try {
        const data = await res.json();
        if (data && data.error) detail = data.error;
      } catch { /* keep the status line */ }
      throw new Error(detail);
    }
    let result = null;
    await eachLine(res, (line) => {
      if (!line || typeof line !== 'object') return;
      if (line.type === 'warnings') handlers.onWarnings?.(line.warnings || []);
      else if (line.type === 'event') handlers.onEvent?.(line);
      else if (line.type === 'result') result = line;
    });
    if (!result) throw new Error('Execution stream ended without a result');
    return result;
  }

  function interruptActive() {
    const session = active;
    if (!session) return Promise.resolve(false);
    session.aborted = true;
    try {
      if (session.controller) session.controller.abort();
    } catch { /* already aborted or unavailable */ }
    if (!isServed()) return Promise.resolve(false);
    const payload = { client_id: session.clientId };
    if (session.serverRunId) payload.run_id = session.serverRunId;
    return fetch('/run/interrupt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).then((res) => res.ok).catch(() => false);
  }

  async function execute({ input, fx, pauseRun, finishRun, chatOutputs = false }) {
    state.running = true;
    state.runId += 1;
    const runId = state.runId;
    const clientId = nextClientId();
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const session = {
      clientId, controller, serverRunId: null, aborted: false, runId,
    };
    active = session;
    const stale = () => session.aborted || runId !== state.runId;
    const cancelledIfStale = () => {
      if (!stale()) return false;
      if (session.aborted && state.runId === session.runId) finishRun();
      return true;
    };
    const post = (url, payload, handlers = {}) => postStream(url, payload, {
      ...handlers,
      signal: controller ? controller.signal : undefined,
    }).then((res) => {
      if (res && 'run_id' in res) session.serverRunId = res.run_id || null;
      return res;
    });
    const traceRunId = makeRunId(state.name || 'graph');
    tracePost(headerRecord({
      run_id: traceRunId,
      title: state.name,
      graph: state.name,
      schema_len: Array.isArray(state.schema) ? state.schema.length : 0,
      steps: 0,
      input,
    }));
    state.nodeStatus = {};
    state.edgeStatus = {};
    state.nodeOutput = {};
    state.askDecisions = {};
    fx.renderAll();
    fx.setRunButton(true);
    fx.setConsoleLive(true);
    const t0 = performance.now();
    fx.log('Run started: real execution (local Ollama via executor)', 'head');

    let seq = 1;
    let prevNodeId = null;
    let activeEdge = null;
    let askQuestions = [];
    const startedAt = new Map();
    const agentOutputs = [];
    const markEdge = (id, status) => {
      if (!id) return;
      state.edgeStatus[id] = status;
      fx.renderEdges();
    };
    const edgeBetween = (fromId, toId) => state.edges.find(
      (e) => e.kind !== 'resource' && e.from === fromId && e.to === toId,
    ) || null;

    const onWarnings = (warnings) => {
      if (stale()) return;
      for (const text of warnings || []) fx.log(text, 'warn');
    };
    const onEvent = (ev) => {
      if (stale() || !ev || !ev.node_id) return;
      const node = nodeById(ev.node_id);
      if (!node) return;
      if (ev.status === 'running') {
        if (activeEdge) markEdge(activeEdge, 'done');
        const edge = prevNodeId ? edgeBetween(prevNodeId, node.id) : null;
        activeEdge = edge ? edge.id : null;
        if (activeEdge) markEdge(activeEdge, 'active');
        startedAt.set(node.id, performance.now());
        fx.setNodeStatus(node.id, 'running');
        fx.log(`> ${node.config.title} (${NODE_TYPES[node.type].label})`);
      } else if (ev.status === 'done') {
        state.nodeOutput[node.id] = ev.output;
        fx.setNodeStatus(node.id, 'done');
        if (node.type === 'llm' || node.type === 'agent') {
          const text = outputText(ev.output);
          if (text) {
            const title = node.config.title || node.id;
            agentOutputs.push({ nodeId: node.id, title, text });
            if (fx.addDocument) fx.addDocument({ nodeId: node.id, title, text });
          }
          if (ev.output && ev.output.truncated) {
            const notice = truncationNotice(node);
            fx.log(`  warning: ${notice}`, 'warn');
            if (chatOutputs) fx.pushChat('system', notice);
          }
        }
        const wallMs = startedAt.has(node.id) ? performance.now() - startedAt.get(node.id) : 0;
        tracePost(nodeRecord({
          run_id: traceRunId,
          seq: seq++,
          node,
          step: null,
          out: ev.output,
          wall_ms: wallMs,
        }));
        fx.log(`  ${outputLine(ev.output)}`, 'output');
        if (state.selection.kind === 'node' && state.selection.id === node.id) fx.renderInspector();
        prevNodeId = node.id;
      } else if (ev.status === 'dispatch' || ev.status === 'dispatch_done') {
        /* A director re-asking a department member mid-run: name the member
           in the chat and flip its canvas status so the owner always sees
           who is working on the request. */
        const out = ev.output || {};
        const target = (out.node && nodeById(out.node)) || null;
        const label = (target && target.config && target.config.title) || out.agent || 'member';
        if (target && ev.status === 'dispatch') fx.setNodeStatus(target.id, 'running');
        if (target && ev.status === 'dispatch_done') fx.setNodeStatus(target.id, 'done');
        if (ev.status === 'dispatch') {
          const q = String(out.question || '').trim();
          const line = `  ↻ ${node.config.title || node.id} is asking ${label}${q ? `: ${q}` : ''}`;
          fx.log(line, 'head');
          if (chatOutputs) fx.pushChat('trace', `↻ ${label} is working on your request…`);
        } else {
          fx.log(`  ↳ ${label} answered (${out.chars ?? 0} chars)`, 'output');
          if (chatOutputs) fx.pushChat('trace', `↳ ${label} answered.`);
        }
      } else if (ev.status === 'waiting_human' || ev.status === 'waiting_breakpoint' || ev.status === 'waiting_ask') {
        fx.setNodeStatus(node.id, 'paused');
        if (ev.status === 'waiting_ask') askQuestions = (ev.output && ev.output.questions) || [];
      } else if (ev.status === 'error') {
        fx.setNodeStatus(node.id, 'error');
        fx.log(`  error: ${ev.error || 'node failed'}`, 'error');
      }
    };
    function pauseBreakpoint(node) {
      fx.setNodeStatus(node.id, 'paused');
      fx.openConsole();
      fx.renderBreakpointPause(node, { input });
      const text = `Breakpoint before "${node.config.title}" - paused before it runs`;
      fx.showPause(text);
      fx.log(text, 'warn');
      fx.pushChat('system', `Breakpoint: paused before ${node.config.title}. Continue runs this node and the rest of the graph; Stop cancels this run.`);
      return new Promise((resolve) => {
        const pending = {
          node,
          nodeId: node.id,
          resolve(ok) {
            if (state.resume !== pending) return;
            state.resume = null;
            fx.hidePause();
            fx.setNodeStatus(node.id, 'idle');
            resolve(ok);
          },
        };
        state.resume = pending;
      });
    }
    try {
      let result = await post('/run/execute', {
        graph: AGS.domain.graph.currentSnapshot(),
        input,
        client_id: clientId,
      }, { onEvent, onWarnings });
      if (cancelledIfStale()) return { cancelled: true };
      while (result && (result.status === 'waiting_human' || result.status === 'waiting_breakpoint' || result.status === 'waiting_ask')) {
        if (cancelledIfStale()) return { cancelled: true };
        if (result.status === 'waiting_ask') {
          const node = nodeById(result.pending_ask);
          if (!node) throw new Error(`Ask node "${result.pending_ask}" is not in the graph`);
          fx.setNodeStatus(node.id, 'paused');
          const ok = await pauseRun(node, { plan: null, steps: [], idx: 0, input, questions: askQuestions });
          if (cancelledIfStale() || !ok) return { cancelled: true };
          const dec = (state.askDecisions || {})[node.id] || { answers: {} };
          askQuestions = [];
          result = await post('/run/resume', { run_id: result.run_id, action: 'answer', notes: '', answers: dec.answers || {}, client_id: clientId }, { onEvent, onWarnings });
          if (cancelledIfStale()) return { cancelled: true };
        } else if (result.status === 'waiting_breakpoint') {
          const node = nodeById(result.pending_breakpoint);
          if (!node) throw new Error(`Breakpoint node "${result.pending_breakpoint}" is not in the graph`);
          const ok = await pauseBreakpoint(node);
          if (cancelledIfStale() || !ok) return { cancelled: true };
          result = await post('/run/resume', {
            run_id: result.run_id,
            action: 'continue',
            notes: '',
            client_id: clientId,
          }, { onEvent, onWarnings });
          if (cancelledIfStale()) return { cancelled: true };
        } else {
          const node = nodeById(result.pending_human);
          if (!node) throw new Error(`Human node "${result.pending_human}" is not in the graph`);
          fx.setNodeStatus(node.id, 'paused');
          const ok = await pauseRun(node, { plan: null, steps: [], idx: 0, input });
          if (cancelledIfStale() || !ok) {
            const dec = (state.reviewDecisions || {})[node.id];
            const action = dec && dec.action ? dec.action : '';
            if (!session.aborted && result.run_id && action && /reject|deny|refuse/.test(action)) {
              postStream('/run/resume', {
                run_id: result.run_id,
                action,
                notes: dec.note || '',
                client_id: clientId,
              }, {}).catch(() => {});
            }
            return { cancelled: true };
          }
          const dec = (state.reviewDecisions || {})[node.id] || { action: 'approve', note: '' };
          result = await post('/run/resume', {
            run_id: result.run_id,
            action: dec.action || 'approve',
            notes: dec.note || '',
            client_id: clientId,
          }, { onEvent, onWarnings });
          if (cancelledIfStale()) return { cancelled: true };
        }
      }
      if (cancelledIfStale()) return { cancelled: true };
      const secs = Math.max(0.1, (performance.now() - t0) / 1000);
      if (activeEdge) markEdge(activeEdge, 'done');
      if (result.status === 'interrupted') {
        fx.log('Run interrupted', 'warn');
        finishRun();
        return { cancelled: true, status: result.status };
      }
      if (result.status === 'completed') {
        fx.log(`Run complete in ${secs.toFixed(1)}s (real execution)`, 'ok');
        tracePost(footerRecord({ run_id: traceRunId, seq, wall_ms: secs * 1000 }));
        finishRun();
        return { cancelled: false, secs, status: result.status, outputs: agentOutputs };
      }
      if (result.status === 'rejected') {
        fx.log('Run rejected by reviewer', 'warn');
        tracePost(footerRecord({ run_id: traceRunId, seq, wall_ms: secs * 1000, status: 'rejected' }));
        finishRun();
        return { cancelled: true, status: result.status };
      }
      const errMsg = result.error || 'Run failed';
      fx.log(`Run failed: ${errMsg}`, 'error');
      fx.toast(`Run failed: ${errMsg.slice(0, 140)}`, true);
      tracePost(footerRecord({ run_id: traceRunId, seq, wall_ms: secs * 1000, status: 'error' }));
      finishRun();
      return { error: errMsg, status: result.status };
    } catch (err) {
      if (cancelledIfStale()) return { cancelled: true };
      const msg = err && err.message ? err.message : String(err);
      fx.log(`Run failed: ${msg}`, 'error');
      fx.toast(`Run failed: ${msg.slice(0, 140)}`, true);
      finishRun();
      return { error: msg };
    } finally {
      if (active === session) active = null;
    }
  }

  async function testNode({ node, input, fx }) {
    const schema = Array.isArray(state.schema) ? state.schema.map((c) => ({ ...c })) : [];
    const writes = Array.isArray(node.config.writes) ? node.config.writes : [];
    for (const key of writes) {
      if (key && !schema.some((c) => c.key === key)) {
        schema.push({ key, type: key === 'messages' ? 'messages' : 'any', reducer: key === 'messages' ? 'add_messages' : null });
      }
    }
    if (!schema.some((c) => c.key === 'messages')) {
      schema.unshift({ key: 'messages', type: 'messages', reducer: 'add_messages' });
    }
    const startId = '__test_start__';
    const endId = '__test_end__';
    const graph = {
      name: `node test: ${node.config.title || node.id}`,
      schema,
      breakpoints: [],
      nodes: [
        { id: startId, type: 'start', x: 0, y: 0, config: { title: 'Start', writes: [] } },
        JSON.parse(JSON.stringify(node)),
        { id: endId, type: 'end', x: 0, y: 0, config: { title: 'End', writes: [] } },
      ],
      edges: [
        { id: '__test_edge_1__', from: startId, to: node.id, fromPort: null, kind: 'flow' },
        { id: '__test_edge_2__', from: node.id, to: endId, fromPort: null, kind: 'flow' },
      ],
    };
    let output = null;
    let failed = null;
    const onEvent = (ev) => {
      if (!ev || ev.node_id !== node.id) return;
      if (ev.status === 'done') {
        output = ev.output;
        if (output && output.truncated) fx.log(`  warning: ${truncationNotice(node)}`, 'warn');
      } else if (ev.status === 'error') failed = ev.error || 'node failed';
    };
    const onWarnings = (warnings) => {
      for (const text of warnings || []) fx.log(text, 'warn');
    };
    const result = await postStream('/run/execute', { graph, input }, { onEvent, onWarnings });
    if (result.status === 'error' || result.status === 'rejected') {
      return { error: result.error || 'node test failed' };
    }
    if (failed) return { error: failed };
    if (output == null) return { error: 'node produced no output' };
    return { output };
  }
  AGS.engine.realrun = { isServed, execute, testNode, postStream, interruptActive };
})(globalThis.AGS = globalThis.AGS || {});
