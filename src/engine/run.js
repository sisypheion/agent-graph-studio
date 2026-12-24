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
    renderBreakpointPause() {},
    renderAsk() {},
    reviewInputs: () => [],
    openConsole() {},
    log() {},
    toast() {},
    pushChat() {},
    addDocument() {},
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
  const MAX_VISITS = 20;
  function gapFields(node) {
    return (Array.isArray(node.config.fields) ? node.config.fields : []).map((f) => (typeof f === 'string'
      ? { field: f, text: f, why: '', critical: false, durable: false, kind: 'note', key: f }
      : { field: f.field, text: f.text || f.field, why: f.why || '', critical: !!f.critical, durable: !!f.durable, kind: f.kind || 'note', key: f.key || f.field }))
      .filter((f) => f.field);
  }
  function gapStep(node, sim) {
    const fields = gapFields(node);
    const crit = new Set(Array.isArray(node.config.criticalFields) ? node.config.criticalFields : fields.filter((f) => f.critical).map((f) => f.field));
    const asked = sim.asked_fields;
    const answers = sim.answers;
    const missing = fields.filter((f) => !(f.field in answers) && !asked.includes(f.field));
    const criticalUnknown = fields.some((f) => crit.has(f.field) && answers[f.field] && ['unknown', 'skipped', 'skip'].includes(answers[f.field].status));
    const maxRounds = Math.max(1, Number(node.config.maxRounds) || 2);
    const maxQuestions = Math.max(1, Math.min(3, Number(node.config.maxQuestions) || 3));
    if (criticalUnknown || (missing.length && sim.clarify_round >= maxRounds)) {
      sim.state.info_status = 'insufficient';
      sim.state.missing_info = missing.map((f) => f.field);
      sim.state.resume_target = '';
      sim.questions = [];
      return { info_status: 'insufficient', missing_info: sim.state.missing_info, questions: [], clarify_round: sim.clarify_round };
    }
    if (!missing.length) {
      sim.state.info_status = 'sufficient';
      sim.state.missing_info = [];
      sim.state.resume_target = '';
      sim.questions = [];
      return { info_status: 'sufficient', missing_info: [], questions: [], clarify_round: sim.clarify_round };
    }
    sim.state.info_status = 'needs_more';
    sim.state.missing_info = missing.map((f) => f.field);
    sim.state.resume_target = node.id;
    sim.questions = missing.slice(0, maxQuestions).map((f) => ({ id: f.field, field: f.field, text: f.text, why: f.why, durable: f.durable, kind: f.kind, key: f.key }));
    return { info_status: 'needs_more', missing_info: sim.state.missing_info, questions: sim.questions, clarify_round: sim.clarify_round };
  }
  function conditionMatches(route, simState) {
    const m = /^\s*([A-Za-z_][\w.]*)\s*==\s*(['"])(.*?)\2\s*$/.exec(String(route.expr || ''));
    if (!m) return false;
    return String(simState[m[1]] == null ? '' : simState[m[1]]) === m[3];
  }
  function clarificationRoute(node, outs, sim, decisions, text) {
    const byDecider = routeByDecider(node, decisions);
    if (byDecider) return { ...byDecider, match: outs.find((x) => x.fromPort === byDecider.route.id) };
    const routes = node.config.routes || [];
    const cond = routes.find((r) => conditionMatches(r, sim.state));
    if (cond) return { route: cond, by: 'condition', match: outs.find((x) => x.fromPort === cond.id) };
    const kw = routeFor(node, text);
    if (kw) return { route: kw, by: 'keyword', match: outs.find((x) => x.fromPort === kw.id) };
    const always = routes.find((r) => String(r.expr).trim() === 'True' || String(r.expr).trim() === 'always');
    return always ? { route: always, by: 'condition', match: outs.find((x) => x.fromPort === always.id) } : null;
  }

  async function walkPlan(start, text, carry = {}) {
    const decisions = carry.decisions || {};
    const visits = carry.visits || {};
    let incoming = carry.incoming || null;
    const flow = state.edges.filter((e) => e.kind !== 'resource');
    const steps = [];
    const sim = {
      answers: {}, asked_fields: [], clarify_round: 0, questions: [], state: {},
      ...(carry.sim || { answers: {}, asked_fields: [], clarify_round: 0, questions: [], state: {} }),
    };
    let cur = start;

    while (cur) {
      visits[cur.id] = (visits[cur.id] || 0) + 1;
      if (visits[cur.id] > MAX_VISITS) return { error: `Cycle guard: "${cur.config.title}" visited ${MAX_VISITS} times` };
      steps.push({ node: cur, edge: incoming });
      if (cur.type === 'end') break;
      if (cur.type === 'gap') {
        const out = gapStep(cur, sim);
        steps[steps.length - 1].simOut = out;
      } else if (cur.type === 'ask') {
        const qs = sim.questions.length ? sim.questions : (Array.isArray(cur.config.questions) ? cur.config.questions : []);
        steps[steps.length - 1].questions = qs;
        steps[steps.length - 1].simOut = {
          questions: qs.length,
          answered: qs.map((q) => q.field || q.id || q.key),
          answered_count: qs.length,
          action: 'answer',
          clarify_round: sim.clarify_round,
        };
        sim.clarify_round += 1;
        for (const f of gapFields(steps.find((s) => s.node.type === 'gap')?.node || { config: {} })) {
          if (!sim.asked_fields.includes(f.field)) sim.asked_fields.push(f.field);
          if (!(f.field in sim.answers)) sim.answers[f.field] = { status: 'answered', value: '(simulated)' };
        }
        sim.questions = [];
      }

      /* Decide at plan time, once per decider on the walked path: the recorded
         decision both branches the router and becomes the decider step's own
         output, so the two cannot disagree. */
      if (cur.type === 'decider' && !decisions[cur.id]) {
        decisions[cur.id] = await decideForNode(cur, text);
      }
      if (cur.type === 'ask' && typeof sim.state.resume_target === 'string' && sim.state.resume_target) {
        const target = nodeById(sim.state.resume_target);
        sim.state.resume_target = '';
        if (target) {
          incoming = flow.find((e) => e.from === cur.id && e.to === target.id) || null;
          cur = target;
          continue;
        }
      }
      const outs = flow.filter((e) => e.from === cur.id);
      if (!outs.length) break;
      if (outs.length > 1 && cur.type !== 'router') return { error: `Cannot run: "${cur.config.title}" has ${outs.length} outgoing flow edges and the walker follows a single path. Open one agent's graph from a department overview, or wire a router to choose a branch.` };
      let edge = outs[0];
      if (cur.type === 'router') {
        const got = clarificationRoute(cur, outs, sim, decisions, text);
        if (got && got.match) {
          edge = got.match;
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

  function chooseAsk(answers, remember) {
    const pending = state.resume;
    if (!pending || !pending.node || pending.node.type !== 'ask') return;
    state.askDecisions = state.askDecisions || {};
    state.askDecisions[pending.node.id] = {
      answers: answers && typeof answers === 'object' ? answers : {},
      remember: Array.isArray(remember) ? remember : [],
    };
    const count = Object.keys(state.askDecisions[pending.node.id].answers).length;
    fx.log(`Clarification answered: ${count} response${count === 1 ? '' : 's'}`, 'ok');
    pending.resolve(true);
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

  function cancelRun(quiet = false, options = {}) {
    if (!options.keepServerRun && AGS.engine.realrun && AGS.engine.realrun.interruptActive) {
      Promise.resolve(AGS.engine.realrun.interruptActive()).catch(() => {});
    }
    state.runId += 1;
    const pending = state.resume;
    finishRun();
    if (pending) pending.resolve(false);
    if (!quiet) {
      fx.log('Run cancelled', 'warn');
      fx.toast('Run cancelled');
    }
  }

  function interruptRun(quiet = false) {
    cancelRun(quiet);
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
    state.reviewDecisions = state.reviewDecisions || {};
    if (node) state.reviewDecisions[node.id] = { action, note: note || '' };
    fx.log(`Human decision: ${action}${note ? ` — "${note}"` : ''}`, 'ok');
    if (/reject|deny|refuse/.test(action)) {
      fx.log('Rejected: downstream steps will not run in this run.', 'warn');
      fx.toast('Run ended: reviewer rejected');
      cancelRun(true, { keepServerRun: true });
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
    } else if (node.type === 'ask') {
      fx.renderAsk(node, ctx);
      pauseText = `Clarification needed: "${node.config.title}"`;
    } else {
      fx.renderBreakpointPause(node, ctx);
      pauseText = `Breakpoint before "${node.config.title}" - paused before it runs`;
    }
    fx.showPause(pauseText);
    const pauseLine = node.type === 'human'
      ? `Paused for human review: ${node.config.title}`
      : node.type === 'decider'
        ? `Paused for decision review: ${node.config.title} (breakpoint)`
        : node.type === 'ask'
          ? `Paused for clarification: ${node.config.title}`
          : `Breakpoint: paused before ${node.config.title}`;
    fx.log(pauseLine, 'warn');
    if (node.type === 'ask') {
      fx.pushChat('system', `${pauseLine} - answer in the pause bar to continue.`);
    } else if (node.type !== 'human') {
      fx.pushChat('system', node.type === 'decider'
        ? pauseLine
        : `${pauseLine}. Continue runs this node and the rest of the graph; Stop cancels this run.`);
    }
    return new Promise((resolve) => {
      const pending = {
        node,
        nodeId: node.id,
        questions: ctx.questions || node.config.questions || [],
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
    state.askDecisions = {};
    fx.renderAll();
    fx.setRunButton(true);
    fx.setConsoleLive(true);
    const t0 = performance.now();
    const speed = opts.speed || 650;
    fx.log(`Run started: ${plan.steps.length} nodes`, 'head');

    for (const [idx, step] of plan.steps.entries()) {
      if (runId !== state.runId) return { cancelled: true };
      const node = step.node;
      if (state.breakpoints.has(node.id) || node.type === 'human' || node.type === 'ask') {
        const ok = await pauseRun(node, {
          plan, steps: plan.steps, idx, input: opts.input,
          questions: step.questions || (node.type === 'ask' ? (node.config.questions || []) : []),
        });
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

      const out = step.simOut || mockOutput(node, {
        input: opts.input, decisions: plan.decisions || {},
        questions: step.questions || [],
      });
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

  function realExecutionMissing() {
    return AGS.core.http.isServedOrigin()
      && !(AGS.engine.realrun && AGS.engine.realrun.isServed());
  }

  async function runGraph(options = {}) {
    if (state.running) { cancelRun(); return; }
    fx.openConsole();
    if (fx.isStalePage && fx.isStalePage()) {
      const msg = 'Studio files changed since this page loaded. Reload before running.';
      fx.log(msg, 'error');
      fx.toast(msg, true);
      return { error: msg };
    }
    if (AGS.engine.realrun && AGS.engine.realrun.isServed()) {
      const messages = options && Array.isArray(options.messages) ? options.messages : null;
      const res = await AGS.engine.realrun.execute({
        input: messages ? { messages } : state.lastMessage, fx, pauseRun, finishRun,
        chatOutputs: !!(options && options.chat),
      });
      if (res.cancelled || res.error) return res;
      fx.toast('Run complete');
      return res;
    }
    if (realExecutionMissing()) {
      const msg = 'Real execution module did not load on this served page. Reload before running; no mock run was started.';
      fx.log(msg, 'error');
      fx.toast(msg, true);
      return { error: msg };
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
    if (fx.isStalePage && fx.isStalePage()) {
      const msg = 'Studio files changed since this page loaded. Reload before testing a node.';
      fx.log(msg, 'error');
      fx.toast(msg, true);
      return;
    }
    if (realExecutionMissing() && (node.type === 'llm' || node.type === 'decider')) {
      const msg = 'Real execution module did not load on this served page. Reload before testing a node.';
      fx.log(msg, 'error');
      fx.toast(msg, true);
      return;
    }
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
    interruptRun,
    chooseDeciderOverride,
    idxSafe,
    chooseReview,
    chooseAsk,
    pauseRun,
    continueRun,
    noteDeciderFallback,
    executePlan,
    runGraph,
    runNodeTest,
  };

  AGS.engine.mock.configure({ chatReply });
})(globalThis.AGS = globalThis.AGS || {});
