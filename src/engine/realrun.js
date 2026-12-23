/* Real execution through serve.py's GraphExecutor bridge (NDJSON events). */
(function (AGS) {
  'use strict';
  AGS.engine = AGS.engine || {};

  const { state } = AGS.core.store;
  const { NODE_TYPES } = AGS.domain.vocabulary;
  const { outputLine } = AGS.engine.mock;
  const {
    headerRecord, nodeRecord, footerRecord, makeRunId, tracePost,
  } = AGS.engine.trace;

  function isServed() {
    return typeof location !== 'undefined' && !!location
      && /^https?:$/.test(location.protocol)
      && typeof fetch === 'function';
  }

  function nodeById(id) {
    return state.nodes.find((n) => n.id === id) || null;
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
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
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

  async function execute({ input, fx, pauseRun, finishRun }) {
    state.running = true;
    state.runId += 1;
    const runId = state.runId;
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
    fx.renderAll();
    fx.setRunButton(true);
    fx.setConsoleLive(true);
    const t0 = performance.now();
    fx.log('Run started: real execution (local Ollama via executor)', 'head');

    let seq = 1;
    let prevNodeId = null;
    let activeEdge = null;
    const startedAt = new Map();

    const markEdge = (id, status) => {
      if (!id) return;
      state.edgeStatus[id] = status;
      fx.renderEdges();
    };
    const edgeBetween = (fromId, toId) => state.edges.find(
      (e) => e.kind !== 'resource' && e.from === fromId && e.to === toId,
    ) || null;

    const onWarnings = (warnings) => {
      for (const text of warnings || []) fx.log(text, 'warn');
    };

    const onEvent = (ev) => {
      if (!ev || !ev.node_id) return;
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
      } else if (ev.status === 'waiting_human' || ev.status === 'waiting_breakpoint') {
        fx.setNodeStatus(node.id, 'paused');
      } else if (ev.status === 'error') {
        fx.setNodeStatus(node.id, 'error');
        fx.log(`  error: ${ev.error || 'node failed'}`, 'error');
      }
    };

    function pauseBreakpoint(node) {
      fx.setNodeStatus(node.id, 'paused');
      fx.openConsole();
      fx.toggleReview(false);
      const text = `Paused before "${node.config.title}" (breakpoint)`;
      fx.showPause(text);
      fx.log(text, 'warn');
      fx.pushChat('system', text);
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
      let result = await postStream('/run/execute', {
        graph: AGS.domain.graph.currentSnapshot(),
        input,
      }, { onEvent, onWarnings });

      while (result && (result.status === 'waiting_human' || result.status === 'waiting_breakpoint')) {
        if (runId !== state.runId) return { cancelled: true };
        if (result.status === 'waiting_breakpoint') {
          const node = nodeById(result.pending_breakpoint);
          if (!node) throw new Error(`Breakpoint node "${result.pending_breakpoint}" is not in the graph`);
          const ok = await pauseBreakpoint(node);
          if (!ok || runId !== state.runId) return { cancelled: true };
          result = await postStream('/run/resume', {
            run_id: result.run_id,
            action: 'continue',
            notes: '',
          }, { onEvent, onWarnings });
        } else {
          const node = nodeById(result.pending_human);
          if (!node) throw new Error(`Human node "${result.pending_human}" is not in the graph`);
          fx.setNodeStatus(node.id, 'paused');
          const ok = await pauseRun(node, { plan: null, steps: [], idx: 0, input });
          if (!ok || runId !== state.runId) {
            const dec = (state.reviewDecisions || {})[node.id];
            const action = dec && dec.action ? dec.action : '';
            if (result.run_id && action && /reject|deny|refuse/.test(action)) {
              postStream('/run/resume', {
                run_id: result.run_id,
                action,
                notes: dec.note || '',
              }, {}).catch(() => {});
            }
            return { cancelled: true };
          }
          const dec = (state.reviewDecisions || {})[node.id] || { action: 'approve', note: '' };
          result = await postStream('/run/resume', {
            run_id: result.run_id,
            action: dec.action || 'approve',
            notes: dec.note || '',
          }, { onEvent, onWarnings });
        }
      }

      if (runId !== state.runId) return { cancelled: true };
      const secs = Math.max(0.1, (performance.now() - t0) / 1000);
      if (activeEdge) markEdge(activeEdge, 'done');
      if (result.status === 'completed') {
        fx.log(`Run complete in ${secs.toFixed(1)}s (real execution)`, 'ok');
        tracePost(footerRecord({ run_id: traceRunId, seq, wall_ms: secs * 1000 }));
        finishRun();
        return { cancelled: false, secs, status: result.status };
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
      if (runId !== state.runId) return { cancelled: true };
      const msg = err && err.message ? err.message : String(err);
      fx.log(`Run failed: ${msg}`, 'error');
      fx.toast(`Run failed: ${msg.slice(0, 140)}`, true);
      finishRun();
      return { error: msg };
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
      if (ev.status === 'done') output = ev.output;
      else if (ev.status === 'error') failed = ev.error || 'node failed';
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

  AGS.engine.realrun = { isServed, execute, testNode, postStream };
})(globalThis.AGS = globalThis.AGS || {});
