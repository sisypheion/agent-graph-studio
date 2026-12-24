import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadStudio, sourceFilesForLayers, ROOT } from './load-studio.mjs';

function fixtureJson(name) {
  return JSON.parse(readFileSync(path.join(ROOT, 'tests', 'fixtures', name), 'utf8'));
}

const AGS = loadStudio(sourceFilesForLayers(['core', 'domain', 'engine']));
const { state } = AGS.core.store;
const decider = AGS.engine.decider;
const mock = AGS.engine.mock;
const runEngine = AGS.engine.run;

AGS.domain.graph.configure({ getState: () => state });
AGS.domain.exporter.configure({ getState: () => state });

async function configureModels(models) {
  const previousFetch = globalThis.fetch;
  const previousLocation = globalThis.location;
  globalThis.location = { protocol: 'http:', hostname: '127.0.0.1' };
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ models }),
  });
  try {
    const result = await AGS.domain.models.refreshLocalModels();
    assert.equal(result.cached, false);
    assert.equal(result.error, undefined);
  } finally {
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
}

async function withFetch(impl, fn) {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
}

function seedState(mutate) {
  const seed = AGS.domain.graph.seedGraph();
  state.name = seed.name;
  state.schema = seed.schema;
  state.nodes = structuredClone(seed.nodes);
  state.edges = structuredClone(seed.edges);
  state.selection = { kind: null, id: null };
  state.nodeStatus = {};
  state.edgeStatus = {};
  state.nodeOutput = {};
  state.breakpoints = new Set();
  state.running = false;
  state.runId = 0;
  state.resume = null;
  state.lastMessage = 'Where is my refund?';
  state.chat = [];
  state.reviewDecisions = {};
  if (mutate) mutate(state);
}

function nodeById(id) {
  return state.nodes.find((n) => n.id === id);
}

function stubRunHooks(overrides = {}) {
  const calls = [];
  runEngine.configure({
    setNodeStatus: (id, status) => {
      calls.push(['setNodeStatus', id, status]);
      state.nodeStatus[id] = status;
    },
    setRunButton: (running) => calls.push(['setRunButton', running]),
    setConsoleLive: (live) => calls.push(['setConsoleLive', live]),
    showPause: (text) => calls.push(['showPause', text]),
    hidePause: () => calls.push(['hidePause']),
    toggleReview: (open) => calls.push(['toggleReview', open]),
    renderHumanReview: (node) => calls.push(['renderHumanReview', node.id]),
    renderDeciderReview: (node) => calls.push(['renderDeciderReview', node.id]),
    renderBreakpointPause: (node) => calls.push(['renderBreakpointPause', node.id]),
    reviewInputs: () => [{ label: 'Draft', text: 'Draft content' }],
    openConsole: () => calls.push(['openConsole']),
    log: (message, level) => calls.push(['log', message, level]),
    toast: (message, isError) => calls.push(['toast', message, !!isError]),
    pushChat: (role, text) => calls.push(['pushChat', role, text]),
    renderAll: () => calls.push(['renderAll']),
    renderEdges: () => calls.push(['renderEdges']),
    renderInspector: () => calls.push(['renderInspector']),
    setSelection: (kind, id) => {
      calls.push(['setSelection', kind, id]);
      state.selection = { kind, id };
    },
    ...overrides,
  });
  return calls;
}

async function waitFor(predicate, label) {
  for (let i = 0; i < 1000; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error(`timed out waiting for ${label}`);
}

await configureModels(fixtureJson('validate-cases.json').models);

test('parseDeciderDecision accepts a known label and rejects malformed answers', () => {
  const labels = ['billing', 'technical', 'other'];
  const valid = decider.parseDeciderDecision(labels, {
    answers: {
      decision: {
        choice: '  Billing  ',
        confidence: 0.82,
        probabilities: { billing: 0.82, technical: 0.18 },
      },
    },
  });
  assert.deepEqual(valid, {
    ok: true,
    label: 'billing',
    confidence: 0.82,
    probabilities: { billing: 0.82, technical: 0.18 },
  });

  const unknown = decider.parseDeciderDecision(labels, {
    answers: { decision: { choice: 'sales', confidence: 0.9 } },
  });
  assert.equal(unknown.ok, false);
  assert.match(unknown.reason, /unknown label "sales"/);

  const missing = decider.parseDeciderDecision(labels, { answers: {} });
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'no answer for question "decision"');

  const badConfidence = decider.parseDeciderDecision(labels, {
    answers: { decision: { choice: 'other', confidence: 'high' } },
  });
  assert.equal(badConfidence.ok, false);
  assert.equal(badConfidence.reason, 'confidence is not a number');

  const noLabels = decider.parseDeciderDecision([], {
    answers: { decision: { choice: 'billing', confidence: 0.9 } },
  });
  assert.deepEqual(noLabels, { ok: false, reason: 'no labels configured' });
});

test('gateConfidence prefers the probability-table top and falls back to confidence', () => {
  assert.equal(decider.gateConfidence({
    confidence: 0.2,
    probabilities: { billing: 0.1, technical: 0.7, other: 0.2 },
  }), 0.7);
  assert.equal(decider.gateConfidence({ confidence: 0.55 }), 0.55);
  assert.equal(decider.gateConfidence({
    confidence: 0.4,
    probabilities: { billing: 'n/a', technical: Number.NaN },
  }), 0.4);
  assert.equal(decider.gateConfidence({}), null);
});

test('deciderStepOutput writes label and confidence, notes gate and overrides', () => {
  seedState();
  const node = nodeById('decide');
  node.config.minConfidence = 0.8;
  node.config.writes = ['label', 'score'];

  const low = decider.deciderStepOutput(node, {
    source: 'systemone',
    ms: 42,
    d: {
      ok: true,
      label: 'billing',
      confidence: 0.9,
      probabilities: { billing: 0.5, technical: 0.5 },
    },
  });
  assert.deepEqual(Object.keys(low)[0], 'note');
  assert.equal(low.source, 'systemone');
  assert.equal(low.elapsed_ms, 42);
  assert.equal(low.label, 'billing');
  assert.equal(low.score, 0.9);
  assert.equal(low.confidence, 0.9);
  assert.match(low.note, /^LOW-CONF 0\.50 below gate 0\.8 - the router rides the else branch/);
  assert.match(low.note, /FIELD MISMATCH: confidence field 0\.90 vs probability-table top 0\.50/);

  const overridden = decider.deciderStepOutput(node, {
    source: 'mock',
    reason: 'no installed decision model',
    d: {
      ok: true,
      label: 'technical',
      confidence: 0.4,
      probabilities: { technical: 0.4, billing: 0.6 },
      overridden: true,
    },
  });
  assert.equal(overridden.source, 'mock');
  assert.equal(overridden.mocked, 'no installed decision model');
  assert.equal(overridden.overridden, true);
  assert.match(overridden.note, /^decision overridden by reviewer/);

  const unparsable = decider.deciderStepOutput(node, {
    source: 'systemone',
    d: { ok: false, reason: 'unknown label "sales"' },
  });
  assert.equal(unparsable.error, 'unparsable decision: unknown label "sales"');
  assert.equal(unparsable.confidence, 0);
  assert.deepEqual(unparsable.probabilities, {});
});

test('deciderFeedOf and routeByDecider cover decision, gate, override and fallbacks', () => {
  seedState();
  const router = nodeById('router');
  const decide = nodeById('decide');
  assert.equal(decider.deciderFeedOf(router).id, 'decide');
  assert.equal(decider.deciderFeedOf(nodeById('start')), null);

  const billing = decider.routeByDecider(router, {
    decide: {
      source: 'systemone',
      d: { ok: true, label: 'billing', confidence: 0.9, probabilities: { billing: 0.9 } },
    },
  });
  assert.equal(billing.route.id, 'r_billing');
  assert.equal(billing.by, 'decision');

  decide.config.minConfidence = 0.8;
  const gated = decider.routeByDecider(router, {
    decide: {
      source: 'systemone',
      d: { ok: true, label: 'billing', confidence: 0.4, probabilities: { billing: 0.4, technical: 0.45 } },
    },
  });
  assert.equal(gated.route.id, 'r_other');
  assert.equal(gated.by, 'gate');

  const overridden = decider.routeByDecider(router, {
    decide: {
      source: 'systemone',
      d: { ok: true, label: 'technical', confidence: 0.4, probabilities: { technical: 0.4 }, overridden: true },
    },
  });
  assert.equal(overridden.route.id, 'r_technical');
  assert.equal(overridden.by, 'decision');

  const unparsable = decider.routeByDecider(router, {
    decide: { source: 'mock', d: { ok: false, reason: 'bad response' } },
  });
  assert.equal(unparsable.route.id, 'r_other');
  assert.equal(unparsable.by, 'unparsable');

  const unmatched = decider.routeByDecider(router, {
    decide: {
      source: 'systemone',
      d: { ok: true, label: 'sales', confidence: 0.9, probabilities: { sales: 0.9 } },
    },
  });
  assert.equal(unmatched.route.id, 'r_other');
  assert.equal(unmatched.by, 'unmatched');

  state.edges = state.edges.filter((e) => e.to !== 'router');
  state.edges.push({ id: 'x', from: 'intake', to: 'router', fromPort: null, kind: 'flow' });
  assert.equal(decider.deciderFeedOf(router), null);
  assert.equal(decider.routeByDecider(router, {}), null);
});

test('decideForNode falls back when the bridge is unreachable or returns an empty 200 body', async () => {
  seedState();
  const decide = nodeById('decide');
  let requestedUrl = null;
  let requestedBody = null;

  await withFetch(async (url, opts) => {
    requestedUrl = url;
    requestedBody = JSON.parse(opts.body);
    throw new Error('network down');
  }, async () => {
    const result = await decider.decideForNode(decide, 'Where is my refund?');
    assert.equal(result.source, 'mock');
    assert.equal(result.reason, 'bridge unreachable (network down)');
    assert.equal(result.d.ok, true);
    assert.equal(result.d.label, 'billing');
    assert.equal(result.d.confidence, 0.93);
  });

  assert.equal(requestedUrl, '/systemone');
  assert.equal(requestedBody.model, 'nimble:latest');
  assert.equal(requestedBody.questions.decision.type, 'choice');
  assert.deepEqual(Object.keys(requestedBody.questions.decision.criteria), ['billing', 'technical', 'other']);
  assert.match(requestedBody.questions.decision.criteria.billing, /Money/);

  await withFetch(async () => ({
    ok: true,
    status: 200,
    json: async () => { throw new SyntaxError('Unexpected end of JSON input'); },
  }), async () => {
    const result = await decider.decideForNode(decide, 'Where is my refund?');
    assert.equal(result.source, 'mock');
    assert.equal(result.reason, 'bridge 200');
    assert.equal(result.d.label, 'billing');
  });

  await withFetch(async () => ({
    ok: false,
    status: 502,
    json: async () => ({ error: 'bridge down' }),
  }), async () => {
    const result = await decider.decideForNode(decide, 'The API crashes');
    assert.equal(result.source, 'mock');
    assert.equal(result.reason, 'bridge 502: bridge down');
    assert.equal(result.d.label, 'technical');
  });
});

test('decideForNode keeps model-produced invalid answers and uses the mock when no decision model exists', async () => {
  seedState();
  const decide = nodeById('decide');
  let called = 0;

  await withFetch(async () => {
    called += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        answers: {
          decision: {
            choice: 'technical',
            confidence: 0.77,
            probabilities: { technical: 0.77, billing: 0.23 },
          },
        },
      }),
    };
  }, async () => {
    const valid = await decider.decideForNode(decide, 'Where is my refund?');
    assert.equal(valid.source, 'systemone');
    assert.equal(valid.ms >= 0, true);
    assert.equal(valid.d.ok, true);
    assert.equal(valid.d.label, 'technical');
    assert.equal(valid.d.confidence, 0.77);
  });

  await withFetch(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      answers: { decision: { choice: 'sales', confidence: 0.91 } },
    }),
  }), async () => {
    const invalid = await decider.decideForNode(decide, 'Where is my refund?');
    assert.equal(invalid.source, 'systemone');
    assert.equal(invalid.d.ok, false);
    assert.match(invalid.d.reason, /unknown label "sales"/);
  });

  decide.config.model = 'qwen3.5:9b-mlx';
  await withFetch(async () => {
    called += 1;
    throw new Error('should not call the bridge');
  }, async () => {
    const noModel = await decider.decideForNode(decide, 'Where is my refund?');
    assert.equal(noModel.source, 'mock');
    assert.equal(noModel.reason, 'no installed decision model');
    assert.equal(noModel.d.label, 'billing');
  });
  assert.equal(called, 1);
});

test('planRun refuses a fan-out graph instead of silently following the first branch', async () => {
  seedState((s) => {
    s.nodes = [
      { id: 'start', type: 'start', config: { title: 'Start' } },
      { id: 'a', type: 'llm', config: { title: 'Agent A' } },
      { id: 'b', type: 'llm', config: { title: 'Agent B' } },
      { id: 'end', type: 'end', config: { title: 'End' } },
    ];
    s.edges = [
      { id: 'e1', from: 'start', to: 'a', fromPort: null, kind: 'flow' },
      { id: 'e2', from: 'start', to: 'b', fromPort: null, kind: 'flow' },
      { id: 'e3', from: 'a', to: 'end', fromPort: null, kind: 'flow' },
      { id: 'e4', from: 'b', to: 'end', fromPort: null, kind: 'flow' },
    ];
  });
  const plan = await runEngine.planRun('hello');
  assert.match(plan.error, /"Start" has 2 outgoing flow edges/);
  assert.equal(plan.steps, undefined);
});

test('planRun walks the decider branch and mockOutput reflects decisions and reviews', async () => {
  seedState();
  await withFetch(async () => { throw new Error('network down'); }, async () => {
    const plan = await runEngine.planRun('Where is my refund?');
    assert.equal(plan.error, undefined);
    assert.deepEqual(plan.steps.map((s) => s.node.id), [
      'start', 'intake', 'decide', 'router', 'billing_agent', 'writer', 'review', 'end',
    ]);
    assert.equal(plan.decisions.decide.source, 'mock');
    assert.equal(plan.decisions.decide.reason, 'bridge unreachable (network down)');
    const routerStep = plan.steps.find((s) => s.node.id === 'router');
    assert.equal(routerStep.route.id, 'r_billing');
    assert.equal(routerStep.routeBy, 'decision');

    const ctx = { input: 'Where is my refund?', decisions: plan.decisions };
    const routerOut = mock.mockOutput(nodeById('router'), ctx);
    assert.equal(routerOut.route, 'billing');
    assert.equal(routerOut.expr, "category == 'billing'");
    assert.equal(routerOut.decided_by, 'keyword table (bridge unreachable (network down))');

    const deciderOut = mock.mockOutput(nodeById('decide'), ctx);
    assert.equal(deciderOut.source, 'mock');
    assert.equal(deciderOut.mocked, 'bridge unreachable (network down)');
    assert.equal(deciderOut.category, 'billing');
    assert.equal(deciderOut.confidence, 0.93);

    const startOut = mock.mockOutput(nodeById('start'), ctx);
    assert.deepEqual(startOut.messages, [{ role: 'user', content: 'Where is my refund?' }]);
    assert.equal(startOut.user_id, 'u_1042');

    const agentOut = mock.mockOutput(nodeById('billing_agent'), ctx);
    assert.equal(agentOut.tool_calls[0].name, 'sql_query');
    assert.match(agentOut.text, /duplicate charge/);

    const writerOut = mock.mockOutput(nodeById('writer'), ctx);
    assert.match(writerOut.text, /5-7 business days/);

    state.reviewDecisions = { review: { action: 'edit', note: 'tighten wording' } };
    const humanOut = mock.mockOutput(nodeById('review'), ctx);
    assert.equal(humanOut.decision, 'edit');
    assert.equal(humanOut.feedback, 'tighten wording');

    const endOut = mock.mockOutput(nodeById('end'), ctx);
    assert.equal(endOut.final, 'delivered');

    const custom = {
      id: 'custom', type: 'tool', config: {
        title: 'Custom', writes: ['plan', 'missing'], tool: 'web_search',
      },
    };
    const customOut = mock.mockOutput(custom, ctx);
    assert.deepEqual(customOut.plan, { depth: 'deep', queries: ['refund policy', 'refund timeline'] });
    assert.equal(customOut.missing, 'mock_missing');
  });
});

test('router mock output carries the gate redirect note', async () => {
  seedState((s) => {
    const decide = s.nodes.find((n) => n.id === 'decide');
    decide.config.minConfidence = 0.8;
  });
  await withFetch(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      answers: {
        decision: {
          choice: 'billing',
          confidence: 0.4,
          probabilities: { billing: 0.4, technical: 0.45, other: 0.15 },
        },
      },
    }),
  }), async () => {
    const plan = await runEngine.planRun('Where is my refund?');
    assert.deepEqual(plan.steps.map((s) => s.node.id), [
      'start', 'intake', 'decide', 'router', 'writer', 'review', 'end',
    ]);
    const routerStep = plan.steps.find((s) => s.node.id === 'router');
    assert.equal(routerStep.route.id, 'r_other');
    assert.equal(routerStep.routeBy, 'gate');
    const out = mock.mockOutput(nodeById('router'), {
      input: 'Where is my refund?',
      decisions: plan.decisions,
    });
    assert.equal(out.route, 'other');
    assert.match(out.decided_by, /^systemone/);
    assert.match(out.routing_note, /^gate redirects: decided "billing" at 0\.40 below gate 0\.8/);
  });
});

test('chatReply returns branch-specific mock answers', () => {
  assert.match(runEngine.chatReply('Where is my refund?'), /duplicate charge/);
  assert.match(runEngine.chatReply('The API crashes on login'), /expired token/);
  assert.match(runEngine.chatReply('Revise the draft'), /^Revised:/);
  assert.match(runEngine.chatReply('hello'), /Processed "hello"/);
});

test('pauseRun, continueRun and chooseReview pause, approve, edit and reject', async () => {
  seedState();
  const calls = stubRunHooks();
  const plan = { steps: [{ node: nodeById('review'), edge: null }], decisions: {} };
  const human = nodeById('review');

  const approved = runEngine.pauseRun(human, { plan, steps: plan.steps, idx: 0, input: 'Where is my refund?' });
  assert.deepEqual(state.selection, { kind: null, id: null });
  assert.equal(state.resume.node.id, 'review');
  assert.equal(state.nodeStatus.review, 'paused');
  assert.deepEqual(calls.slice(0, 5), [
    ['setNodeStatus', 'review', 'paused'],
    ['openConsole'],
    ['renderHumanReview', 'review'],
    ['showPause', 'Human review required: "Review"'],
    ['log', 'Paused for human review: Review', 'warn'],
  ]);
  assert.equal(calls.some((c) => c[0] === 'pushChat'), false);

  runEngine.chooseReview('approve', '');
  assert.equal(await approved, true);
  assert.equal(state.resume, null);
  assert.equal(state.nodeStatus.review, 'idle');
  assert.deepEqual(state.reviewDecisions.review, { action: 'approve', note: '' });
  assert.deepEqual(calls.find((c) => c[0] === 'log' && c[1] === 'Human decision: approve'), [
    'log', 'Human decision: approve', 'ok',
  ]);

  calls.length = 0;
  const edited = runEngine.pauseRun(human, { plan, steps: plan.steps, idx: 0, input: 'Where is my refund?' });
  runEngine.chooseReview('edit', 'tighten wording');
  assert.equal(await edited, true);
  assert.deepEqual(state.reviewDecisions.review, { action: 'edit', note: 'tighten wording' });
  assert.deepEqual(calls.find((c) => c[0] === 'log' && c[1].startsWith('Human decision')), [
    'log', 'Human decision: edit — "tighten wording"', 'ok',
  ]);
  assert.equal(calls.some((c) => c[0] === 'pushChat' && c[1] === 'user'), false);

  calls.length = 0;
  const rejected = runEngine.pauseRun(human, { plan, steps: plan.steps, idx: 0, input: 'Where is my refund?' });
  const runIdBefore = state.runId;
  runEngine.chooseReview('reject', 'not ready');
  assert.equal(await rejected, false);
  assert.equal(state.runId, runIdBefore + 1);
  assert.equal(state.resume, null);
  assert.deepEqual(state.reviewDecisions.review, { action: 'reject', note: 'not ready' });
  assert.deepEqual(calls.find((c) => c[0] === 'log' && c[1].startsWith('Rejected:')), [
    'log', 'Rejected: downstream steps will not run in this run.', 'warn',
  ]);
  assert.deepEqual(calls.find((c) => c[0] === 'toast'), ['toast', 'Run ended: reviewer rejected', false]);
  assert.equal(calls.some((c) => c[0] === 'log' && c[1] === 'Run cancelled'), false);
});

test('pauseRun distinguishes breakpoint and decision-review text; chooseDeciderOverride rewrites the tail', async () => {
  seedState();
  const calls = stubRunHooks();
  await withFetch(async () => { throw new Error('network down'); }, async () => {
    const plan = await runEngine.planRun('Where is my refund?');
    const decideIdx = plan.steps.findIndex((s) => s.node.id === 'decide');
    const decide = nodeById('decide');

    const paused = runEngine.pauseRun(decide, {
      plan, steps: plan.steps, idx: decideIdx, input: 'Where is my refund?',
    });
    assert.deepEqual(calls.find((c) => c[0] === 'renderDeciderReview'), ['renderDeciderReview', 'decide']);
    assert.deepEqual(calls.find((c) => c[0] === 'showPause'), ['showPause', 'Decision review: "Category" (breakpoint)']);
    assert.deepEqual(calls.find((c) => c[0] === 'log' && c[2] === 'warn' && c[1].includes('Paused for decision')), [
      'log', 'Paused for decision review: Category (breakpoint)', 'warn',
    ]);

    runEngine.chooseDeciderOverride(decide, {
      plan, steps: plan.steps, idx: decideIdx, input: 'Where is my refund?',
    }, 'technical');
    assert.equal(await paused, true);
    assert.equal(plan.decisions.decide.d.label, 'technical');
    assert.equal(plan.decisions.decide.d.overridden, true);
    assert.deepEqual(plan.steps.map((s) => s.node.id), [
      'start', 'intake', 'decide', 'router', 'tech_agent', 'writer', 'review', 'end',
    ]);
    const routerStep = plan.steps.find((s) => s.node.id === 'router');
    assert.equal(routerStep.route.id, 'r_technical');
    assert.equal(routerStep.routeBy, 'decision');
    assert.deepEqual(calls.find((c) => c[0] === 'log' && c[1].startsWith('Decision overridden')), [
      'log', 'Decision overridden: Category "billing" -> "technical"', 'warn',
    ]);
    assert.deepEqual(calls.find((c) => c[0] === 'pushChat' && c[1] === 'system' && c[2].startsWith('Decision override')), [
      'pushChat', 'system', 'Decision override (Category): billing -> technical',
    ]);

    calls.length = 0;
    const writer = nodeById('writer');
    const bp = runEngine.pauseRun(writer, { plan, steps: plan.steps, idx: 5, input: 'Where is my refund?' });
    assert.deepEqual(calls.find((c) => c[0] === 'renderBreakpointPause'), ['renderBreakpointPause', 'writer']);
    assert.equal(calls.some((c) => c[0] === 'toggleReview' && c[1] === false), false);
    assert.deepEqual(calls.find((c) => c[0] === 'showPause'), ['showPause', 'Breakpoint before "Draft reply" - paused before it runs']);
    assert.deepEqual(calls.find((c) => c[0] === 'log' && c[1].startsWith('Breakpoint:')), [
      'log', 'Breakpoint: paused before Draft reply', 'warn',
    ]);
    assert.deepEqual(calls.find((c) => c[0] === 'pushChat' && c[1] === 'system' && c[2].includes('Continue')), [
      'pushChat', 'system', 'Breakpoint: paused before Draft reply. Continue runs this node and the rest of the graph; Stop cancels this run.',
    ]);
    runEngine.continueRun();
    assert.equal(await bp, true);
    assert.deepEqual(calls.find((c) => c[0] === 'log' && c[1] === 'Continued from pause'), [
      'log', 'Continued from pause', 'ok',
    ]);
  });
});

test('executePlan pauses on breakpoints and human review, then completes; cancelRun aborts', async () => {
  seedState();
  const calls = stubRunHooks();
  await withFetch(async () => { throw new Error('network down'); }, async () => {
    const plan = await runEngine.planRun('Where is my refund?');
    state.breakpoints.add('writer');

    const finished = runEngine.executePlan(plan, { input: 'Where is my refund?', speed: 1 });
    await waitFor(() => state.resume && state.resume.node.id === 'writer', 'writer breakpoint');
    assert.equal(state.nodeStatus.writer, 'paused');
    assert.equal(state.nodeStatus.start, 'done');
    assert.equal(state.nodeStatus.intake, 'done');
    assert.equal(state.nodeStatus.decide, 'done');
    assert.equal(state.nodeStatus.router, 'done');
    assert.equal(state.nodeStatus.billing_agent, 'done');
    assert.equal(state.running, true);
    assert.equal(state.nodeOutput.billing_agent.tool_calls[0].name, 'sql_query');
    assert.equal(calls.some((c) => c[0] === 'log' && c[1].includes('branch "billing"')), true);

    runEngine.continueRun();
    await waitFor(() => state.resume && state.resume.node.id === 'review', 'human review pause');
    assert.equal(state.nodeStatus.writer, 'done');
    assert.equal(state.nodeStatus.review, 'paused');
    runEngine.chooseReview('approve', '');
    const result = await finished;
    assert.equal(result.cancelled, false);
    assert.equal(result.plan, plan);
    assert.equal(typeof result.secs, 'number');
    assert.equal(state.nodeStatus.review, 'done');
    assert.equal(state.nodeStatus.end, 'done');
    assert.deepEqual(state.reviewDecisions.review, { action: 'approve', note: '' });
    assert.equal(state.edgeStatus.e10, 'done');
    assert.equal(state.nodeOutput.end.final, 'delivered');

    calls.length = 0;
    state.breakpoints = new Set();
    const secondPlan = await runEngine.planRun('Where is my refund?');
    state.breakpoints.add('intake');
    const running = runEngine.executePlan(secondPlan, { input: 'Where is my refund?', speed: 1 });
    await waitFor(() => state.resume && state.resume.node.id === 'intake', 'intake breakpoint');
    runEngine.cancelRun();
    const aborted = await running;
    assert.deepEqual(aborted, { cancelled: true });
    assert.equal(state.running, false);
    assert.equal(state.resume, null);
    assert.equal(state.nodeStatus.intake, 'idle');
    assert.deepEqual(calls.find((c) => c[0] === 'log' && c[1] === 'Run cancelled'), ['log', 'Run cancelled', 'warn']);
    assert.deepEqual(calls.find((c) => c[0] === 'toast' && c[1] === 'Run cancelled'), ['toast', 'Run cancelled', false]);
    assert.deepEqual(calls.filter((c) => c[0] === 'setRunButton').at(-1), ['setRunButton', false]);
    assert.deepEqual(calls.filter((c) => c[0] === 'setConsoleLive').at(-1), ['setConsoleLive', false]);
  });
});
