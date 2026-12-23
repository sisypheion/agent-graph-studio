/* Run planning, pause/resume transitions, execution and isolated node tests. */
(function (AGS) {
  'use strict';
  AGS.engine = AGS.engine || {};

  const { sleep } = AGS.core.util;
  const { state } = AGS.core.store;
  const { NODE_TYPES } = AGS.domain.vocabulary;
  const {
    decideForNode, routeFor, routeByDecider, deciderFeedOf,
  } = AGS.engine.decider;
  const { mockOutput, outputLine } = AGS.engine.mock;
  const {
    headerRecord, nodeRecord, footerRecord, makeRunId, tracePost,
  } = AGS.engine.trace;

  let fx = {
    setNodeStatus() {},
    setRunButton() {},
    setConsoleLive() {},
    showPause() {},
    hidePause() {},
    toggleReview() {},
    renderHumanReview() {},
    renderDeciderReview() {},
    reviewInputs: () => [],
    openConsole() {},
    log() {},
    toast() {},
    pushChat() {},
    renderAll() {},
    renderEdges() {},
    renderInspector() {},
    setSelection() {},
  };

  function configure(effects = {}) {
    fx = { ...fx, ...effects };
  }

  const nodeById = (id) => state.nodes.find((n) => n.id === id);

  /* The walk behind planRun, reusable from a mid-graph point: a decision
     override at a paused decider re-walks only the tail with the new decision. */
  async function walkPlan(start, text, carry = {}) {
    const decisions = carry.decisions || {};
    const seen = carry.seen || new Set();
    let incoming = carry.incoming || null;
    const flow = state.edges.filter((e) => e.kind !== 'resource');
    const steps = [];
    let cur = start;

    while (cur) {
      if (seen.has(cur.id)) return { error: `Cycle detected at "${cur.config.title}": not a DAG` };
      seen.add(cur.id);
      steps.push({ node: cur, edge: incoming });
      if (cur.type === 'end') break;

      /* Decide at plan time, once per decider on the walked path: the recorded
         decision both branches the router and becomes the decider step's own
         output, so the two cannot disagree. */
      if (cur.type === 'decider' && !decisions[cur.id]) {
        decisions[cur.id] = await decideForNode(cur, text);
      }
      const outs = flow.filter((e) => e.from === cur.id);
      if (!outs.length) break;
      if (outs.length > 1 && cur.type !== 'router') return { error: `Cannot run: "${cur.config.title}" has ${outs.length} outgoing flow edges and the walker follows a single path. Open one agent's graph from a department overview, or wire a router to choose a branch.` };
      let edge = outs[0];
      if (cur.type === 'router') {
        const kw = routeFor(cur, text);
        const got = routeByDecider(cur, decisions) || (kw ? { route: kw, by: 'keyword' } : null);
        const match = got && got.route && outs.find((x) => x.fromPort === got.route.id);
        if (match) {
          edge = match;
          steps[steps.length - 1].route = got.route;
          if (got.by) steps[steps.length - 1].routeBy = got.by;
        }
      }
      incoming = edge;
      cur = nodeById(edge.to);
    }
    return steps;
  }

  async function planRun(input) {
    const start = state.nodes.find((n) => n.type === 'start');
    if (!start) return { error: 'Cannot run: no Start node' };
    const decisions = {};
    const text = input || state.lastMessage || '';
    const steps = await walkPlan(start, text, { decisions });
    if (steps.error) return steps;
    return { steps, decisions };
  }

  function chatReply(input) {
    if (/bill|invoice|charge|refund|payment/i.test(input)) {
      return 'The billing record shows a duplicate charge. A refund is queued and should post in 5-7 business days; reference kept on the thread.';
    }
    if (/error|bug|crash|api|technical|broken|latency/i.test(input)) {
      return 'I reproduced the API failure: an expired token triggered the crash. Rotate the key and retry; the handler now returns a 401 instead of dropping the connection.';
    }
    if (/revise|rewrite|change|reject/i.test(input)) {
      return 'Revised: the draft now leads with the outcome, drops the internal jargon, and leaves the account numbers out.';
    }
    return `Processed "${input.slice(0, 60)}". The run is valid end to end; a real model call replaces this reply once the node bodies are implemented.`;
  }

  function finishRun() {
    state.running = false;
    fx.hidePause();
    fx.setRunButton(false);
    fx.setConsoleLive(false);
  }

  function cancelRun(quiet = false) {
    state.runId += 1;
    const pending = state.resume;
    finishRun();
    if (pending) pending.resolve(false);
    if (!quiet) {
      fx.log('Run cancelled', 'warn');
      fx.toast('Run cancelled');
    }
  }

  function chooseDeciderOverride(node, ctx, newLabel) {
    const pending = state.resume;
    if (!pending) return;
    if (ctx.plan) {
      const old = ctx.plan.decisions[node.id] || {};
      ctx.plan.decisions[node.id] = {
        source: old.source || 'mock',
        ms: old.ms != null ? old.ms : null,
        channel: old.channel || 'decision',
        d: {
          ok: true,
          label: newLabel,
          confidence: old.d && old.d.confidence != null ? old.d.confidence : null,
          probabilities: old.d ? (old.d.probabilities || null) : null,
          overridden: true,
        },
      };
      const seen = new Set((ctx.plan.steps || []).slice(0, ctx.idx).map((s) => s.node.id));
      const tailWait = walkPlan(node, ctx.input || state.lastMessage, {
        decisions: ctx.plan.decisions,
        seen,
        incoming: (ctx.plan.steps[idxSafe(ctx)] || {}).edge || null,
      }).then((tail) => {
        if (tail.error || !tail.length) return;
        ctx.plan.steps.splice(ctx.idx + 1, ctx.plan.steps.length - ctx.idx - 1, ...tail.slice(1));
      });
      const prev = old.d && old.d.ok ? old.d.label : null;
      fx.log(`Decision overridden: ${node.config.title}${prev ? ` "${prev}" -> ` : ' -> '}"${newLabel}"`, 'warn');
      fx.pushChat('system', `Decision override (${node.config.title}): ${prev ? `${prev} -> ` : ''}${newLabel}`);
      Promise.resolve(tailWait).then(() => {
        if (state.resume === pending) pending.resolve(true);
      });
      return;
    }
    pending.resolve(true);
  }

  function idxSafe(ctx) {
    return Math.max(0, Math.min(ctx.idx || 0, (ctx.plan ? ctx.plan.steps.length : 0) - 1));
  }

  function chooseReview(action, note) {
    const pending = state.resume;
    if (!pending) return;
    const node = pending.node;
    const label = node ? node.config.title : 'human step';
    state.reviewDecisions = state.reviewDecisions || {};
    if (node) state.reviewDecisions[node.id] = { action, note: note || '' };
    fx.log(`Human decision: ${action}${note ? ` — "${note}"` : ''}`, 'ok');
    fx.pushChat('user', `Review (${label}): ${action}${note ? ` - ${note}` : ''}`);
    if (/reject|deny|refuse/.test(action)) {
      fx.log('Rejected: downstream steps will not run in this run.', 'warn');
      fx.toast('Run ended: reviewer rejected');
      cancelRun(true);
      return;
    }
    pending.resolve(true);
  }

  function pauseRun(node, ctx = {}) {
    let pauseText;
    fx.setNodeStatus(node.id, 'paused');
    fx.openConsole();
    if (node.type === 'human') {
      fx.renderHumanReview(node, ctx);
      pauseText = `Human review required: "${node.config.title}"`;
    } else if (node.type === 'decider') {
      fx.renderDeciderReview(node, ctx);
      pauseText = `Decision review: "${node.config.title}" (breakpoint)`;
    } else {
      fx.toggleReview(false);
      pauseText = `Breakpoint before "${node.config.title}"`;
    }
    fx.showPause(pauseText);
    const pauseLine = node.type === 'human'
      ? `Paused for human review: ${node.config.title}`
      : node.type === 'decider'
        ? `Paused for decision review: ${node.config.title} (breakpoint)`
        : `Paused before ${node.config.title} (breakpoint)`;
    fx.log(pauseLine, 'warn');
    fx.pushChat('system', pauseLine);
    if (node.type === 'human') {
      const items = fx.reviewInputs(node, ctx);
      const first = items.find((i) => !i.muted && i.label !== 'Run input') || items.find((i) => !i.muted) || null;
      if (first) fx.pushChat('system', `To review (${first.label}): ${String(first.text).slice(0, 140)}`);
    }
    return new Promise((resolve) => {
      const pending = {
        node,
        nodeId: node.id,
        resolve: (ok) => {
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

  function continueRun() {
    const pending = state.resume;
    if (!pending) return;
    fx.log('Continued from pause', 'ok');
    pending.resolve(true);
  }

  /* A decider that could not reach the bridge says why in decision.reason;
     surface that once per fallback so a run never silently rides the table. */
  function noteDeciderFallback(node, decision, pushToChat) {
    if (!node || !decision || decision.source !== 'mock' || !decision.reason) return;
    fx.log(`decider "${node.config.title}" fell back to the keyword table: ${decision.reason}`, 'warn');
    if (pushToChat) fx.pushChat('system', `decider "${node.config.title}" fell back: ${decision.reason}`);
  }

  async function executePlan(plan, opts = {}) {
    state.running = true;
    state.runId += 1;
    const runId = state.runId;
    const traceRunId = makeRunId(state.name || 'graph');
    tracePost(headerRecord({
      run_id: traceRunId,
      title: state.name,
      graph: state.name,
      schema_len: Array.isArray(state.schema) ? state.schema.length : 0,
      steps: plan.steps.length,
      input: opts.input,
    }));
    state.nodeStatus = {};
    state.edgeStatus = {};
    state.nodeOutput = {};
    fx.renderAll();
    fx.setRunButton(true);
    fx.setConsoleLive(true);
    const t0 = performance.now();
    const speed = opts.speed || 650;
    fx.log(`Run started: ${plan.steps.length} nodes`, 'head');

    for (const [idx, step] of plan.steps.entries()) {
      if (runId !== state.runId) return { cancelled: true };
      const node = step.node;
      if (state.breakpoints.has(node.id) || node.type === 'human') {
        const ok = await pauseRun(node, { plan, steps: plan.steps, idx, input: opts.input });
        if (!ok || runId !== state.runId) return { cancelled: true };
      }
      if (step.edge) {
        state.edgeStatus[step.edge.id] = 'active';
        fx.renderEdges();
      }
      fx.setNodeStatus(node.id, 'running');
      const tNode = performance.now();
      fx.log(`> ${node.config.title} (${NODE_TYPES[node.type].label})`);
      if (step.route) {
        const why = {
          gate: ' (min-confidence gate - else branch)',
          unparsable: ' (decision unparsable - else branch)',
          unmatched: ' (no matching route - else branch)',
          keyword: ' (keyword router)',
        }[step.routeBy] || '';
        fx.log(`  branch "${step.route.label}": ${step.route.expr}${why}`, 'route');
      }
      await sleep(speed);
      if (runId !== state.runId) return { cancelled: true };

      const out = mockOutput(node, { input: opts.input, decisions: plan.decisions || {} });
      state.nodeOutput[node.id] = out;
      fx.setNodeStatus(node.id, 'done');
      tracePost(nodeRecord({
        run_id: traceRunId,
        seq: idx,
        node,
        step,
        out,
        wall_ms: performance.now() - tNode,
      }));
      fx.log(`  ${outputLine(out)}`, 'output');
      noteDeciderFallback(node, (plan.decisions || {})[node.id], !opts.chat);
      if (step.edge) {
        state.edgeStatus[step.edge.id] = 'done';
        fx.renderEdges();
      }
      if (state.selection.kind === 'node' && state.selection.id === node.id) fx.renderInspector();
    }

    const secs = Math.max(0.1, (performance.now() - t0) / 1000);
    fx.log(`Run complete in ${secs.toFixed(1)}s: ${plan.steps.length} nodes executed`, 'ok');
    tracePost(footerRecord({
      run_id: traceRunId,
      seq: plan.steps.length,
      wall_ms: secs * 1000,
    }));
    return { cancelled: false, plan, secs };
  }

  async function runGraph() {
    if (state.running) { cancelRun(); return; }
    fx.openConsole();
    if (AGS.engine.realrun && AGS.engine.realrun.isServed()) {
      const res = await AGS.engine.realrun.execute({
        input: state.lastMessage, fx, pauseRun, finishRun,
      });
      if (res.cancelled || res.error) return res;
      fx.toast('Run complete');
      return res;
    }
    const plan = await planRun(state.lastMessage);
    if (plan.error) {
      fx.log(plan.error, 'error');
      fx.toast(plan.error, true);
      return;
    }
    const res = await executePlan(plan, { input: state.lastMessage, speed: 620 });
    finishRun();
    if (res.cancelled) return res;
    fx.toast('Run complete');
    return res;
  }

  async function runNodeTest(node) {
    if (state.running) { fx.toast('Wait for the current run to finish', true); return; }
    fx.openConsole();
    fx.setSelection('node', node.id);
    fx.setNodeStatus(node.id, 'running');
    const tTest = performance.now();
    const real = AGS.engine.realrun && AGS.engine.realrun.isServed()
      && (node.type === 'llm' || node.type === 'decider');
    let out;
    if (real) {
      fx.log(`Test run: ${node.config.title} (real model, isolated)`, 'head');
      const res = await AGS.engine.realrun.testNode({ node, input: state.lastMessage, fx });
      if (res.error) {
        fx.setNodeStatus(node.id, 'error');
        fx.log(`Test failed: ${res.error}`, 'error');
        fx.toast(`Test failed: ${res.error}`, true);
        return;
      }
      out = res.output;
    } else {
      fx.log(`Test run: ${node.config.title} (isolated, upstream not executed)`, 'head');
      await sleep(480);
      const decisions = {};
      if (node.type === 'decider') {
        decisions[node.id] = await decideForNode(node, state.lastMessage);
      } else if (node.type === 'router') {
        const fed = deciderFeedOf(node);
        if (fed) decisions[fed.id] = await decideForNode(fed, state.lastMessage);
      }
      for (const [id, dec] of Object.entries(decisions)) noteDeciderFallback(nodeById(id), dec, false);
      out = mockOutput(node, { input: state.lastMessage, decisions });
    }
    state.nodeOutput[node.id] = out;
    fx.setNodeStatus(node.id, 'done');
    const traceRunId = makeRunId(node.id || node.config.title || 'node', 'test');
    const wallMs = performance.now() - tTest;
    tracePost(headerRecord({
      run_id: traceRunId,
      title: state.name,
      graph: state.name,
      schema_len: Array.isArray(state.schema) ? state.schema.length : 0,
      steps: 1,
      input: state.lastMessage,
    }));
    tracePost(nodeRecord({
      run_id: traceRunId,
      seq: 0,
      node,
      step: null,
      out,
      wall_ms: wallMs,
    }));
    tracePost(footerRecord({ run_id: traceRunId, seq: 1, wall_ms: wallMs }));
    fx.log(`  ${outputLine(out)}`, 'output');
    if (state.selection.kind === 'node' && state.selection.id === node.id) fx.renderInspector();
    fx.toast(`${node.config.title}: done`);
  }

  AGS.engine.run = {
    configure,
    chatReply,
    walkPlan,
    planRun,
    finishRun,
    cancelRun,
    chooseDeciderOverride,
    idxSafe,
    chooseReview,
    pauseRun,
    continueRun,
    noteDeciderFallback,
    executePlan,
    runGraph,
    runNodeTest,
  };

  AGS.engine.mock.configure({ chatReply });
})(globalThis.AGS = globalThis.AGS || {});
