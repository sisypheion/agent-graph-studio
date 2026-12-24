import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

const AGS = loadStudio([
  ...sourceFilesForLayers(['core', 'domain', 'engine', 'ui']),
  'src/features/templates.js',
]);
const { state } = AGS.core.store;
const runEngine = AGS.engine.run;
const templates = AGS.features.templates;

AGS.domain.graph.configure({ getState: () => state });
AGS.domain.exporter.configure({ getState: () => state });

function useGraph(graph) {
  state.name = graph.name;
  state.schema = structuredClone(graph.schema);
  state.nodes = structuredClone(graph.nodes);
  state.edges = structuredClone(graph.edges);
  state.selection = { kind: null, id: null };
  state.nodeStatus = {};
  state.edgeStatus = {};
  state.nodeOutput = {};
  state.breakpoints = new Set();
  state.running = false;
  state.runId = 0;
  state.resume = null;
  state.lastMessage = '';
  state.chat = [];
  state.reviewDecisions = {};
  state.askDecisions = {};
}

function stubHooks(calls) {
  runEngine.configure({
    setNodeStatus: (id, status) => { state.nodeStatus[id] = status; },
    setRunButton: () => {},
    setConsoleLive: () => {},
    showPause: (text) => calls.push(['showPause', text]),
    hidePause: () => calls.push(['hidePause']),
    toggleReview: () => {},
    renderHumanReview: (node) => calls.push(['renderHumanReview', node.id]),
    renderDeciderReview: () => {},
    renderBreakpointPause: () => {},
    renderAsk: (node, ctx) => calls.push(['renderAsk', node.id, ctx.questions]),
    reviewInputs: () => [],
    openConsole: () => {},
    log: () => {},
    toast: () => {},
    pushChat: () => {},
    addDocument: () => {},
    renderAll: () => {},
    renderEdges: () => {},
    renderInspector: () => {},
    setSelection: () => {},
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

test('default schema exposes clarification channels and asked_fields uses add', () => {
  const byKey = new Map(AGS.domain.schema.DEFAULT_SCHEMA.map((channel) => [channel.key, channel]));
  for (const key of [
    'user_memory', 'memory_used', 'info_status', 'missing_info', 'questions',
    'answers', 'asked_fields', 'clarify_round', 'resume_target',
  ]) {
    assert.ok(byKey.has(key), `missing schema channel ${key}`);
  }
  assert.equal(byKey.get('asked_fields').reducer, 'add');
  assert.equal(byKey.get('answers').type, 'dict');
});

test('health triage asks before research or draft and pauses at the Ask node', async () => {
  const health = templates.templateList().find((tpl) => tpl.id === 'health-triage').graph();
  useGraph(health);
  const plan = await runEngine.planRun('I have a headache');
  assert.equal(plan.error, undefined);
  const ids = plan.steps.map((step) => step.node.id);
  const askIdx = ids.indexOf('h_ask');
  assert.ok(askIdx > ids.indexOf('h_gap'));
  assert.ok(askIdx < ids.indexOf('h_draft'));
  if (ids.includes('h_research')) assert.ok(askIdx < ids.indexOf('h_research'));
  assert.ok(!ids.includes('h_handoff'));
  const askStep = plan.steps[askIdx];
  assert.equal(askStep.questions.length, 3);
  assert.deepEqual(askStep.questions.map((q) => q.field), ['red_flags', 'duration', 'severity']);

  const calls = stubHooks([]);
  const running = runEngine.executePlan(plan, { input: 'I have a headache', speed: 1 });
  await waitFor(() => state.resume && state.resume.node.id === 'h_ask', 'ask pause');
  assert.ok(calls.some((call) => call[0] === 'renderAsk' && call[1] === 'h_ask' && call[2].length === 3));
  assert.ok(calls.some((call) => call[0] === 'showPause' && /Clarification/.test(call[1])));
  runEngine.chooseAsk({
    red_flags: { status: 'answered', value: 'no' },
    duration: { status: 'answered', value: '2 days' },
    severity: { status: 'answered', value: 'mild' },
  }, []);
  await waitFor(() => state.resume && state.resume.node.id === 'h_review', 'review pause after clarification');
  assert.equal(state.nodeOutput.h_ask.answered_count, 3);
  assert.deepEqual(state.nodeOutput.h_ask.answered, ['red_flags', 'duration', 'severity']);
  runEngine.cancelRun(true);
  const result = await running;
  assert.equal(result.cancelled, true);
});

test('pre-draft gate resume_target overrides the Ask node static edge and clears', async () => {
  const health = templates.templateList().find((tpl) => tpl.id === 'health-triage').graph();
  const askEdge = health.edges.find((edge) => edge.id === 'he14');
  assert.ok(askEdge);
  askEdge.to = 'h_draft';
  useGraph(health);
  const plan = await runEngine.planRun('I have a headache');
  assert.equal(plan.error, undefined);
  const ids = plan.steps.map((step) => step.node.id);
  const askIdx = ids.indexOf('h_ask');
  const gapIdx = ids.indexOf('h_gap');
  const draftIdx = ids.indexOf('h_draft');
  assert.ok(askIdx > gapIdx);
  assert.ok(draftIdx > askIdx);
  assert.equal(ids[askIdx + 1], 'h_gap', 'Ask must follow resume_target, not the decoy edge');
  assert.equal(ids[askIdx + 2], 'h_gap_router');
  assert.equal(plan.steps[askIdx + 1].edge, null);
});

test('health triage urgent path bypasses clarification and reaches clinician hand-off', async () => {
  const health = templates.templateList().find((tpl) => tpl.id === 'health-triage').graph();
  useGraph(health);
  const plan = await runEngine.planRun('I have crushing chest pain');
  assert.equal(plan.error, undefined);
  const ids = plan.steps.map((step) => step.node.id);
  assert.ok(ids.includes('h_handoff'));
  assert.ok(ids.indexOf('h_handoff') < ids.indexOf('h_end'));
  assert.ok(!ids.includes('h_gap'));
  assert.ok(!ids.includes('h_ask'));
  assert.ok(!ids.includes('h_research'));
  assert.ok(!ids.includes('h_draft'));
  const router = plan.steps.find((step) => step.node.id === 'h_router');
  assert.equal(router.route.id, 'hr_urgent');
});
