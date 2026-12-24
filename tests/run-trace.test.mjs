import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

const SCHEMA_KEYS = [
  'ts', 'run_id', 'seq', 'node_id', 'node_type', 'title', 'wall_ms', 'engine',
  'status', 'state_keys', 'branch', 'llm_meta', 'tokens', 'preview', 'trunc',
];
const HEADER_KEYS = [...SCHEMA_KEYS, 'graph', 'schema_len', 'steps'];

function boot(protocol = 'http:', hostname = '127.0.0.1') {
  globalThis.location = { protocol, hostname };
  const AGS = loadStudio(sourceFilesForLayers(['core', 'domain', 'engine']));
  AGS.domain.graph.configure({ getState: () => AGS.core.store.state });
  AGS.domain.exporter.configure({ getState: () => AGS.core.store.state });
  return AGS;
}

function seed(AGS) {
  const state = AGS.core.store.state;
  state.name = 'trace-test';
  state.schema = [{ name: 'messages' }];
  state.nodes = [
    { id: 'start', type: 'start', config: { title: 'Start', writes: [] } },
    { id: 'llm1', type: 'llm', config: { title: 'LLM call', model: 'qwen3.5:9b-mlx', writes: ['messages'] } },
    { id: 'end', type: 'end', config: { title: 'End', writes: [] } },
  ];
  state.edges = [];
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
  return state;
}

function planOf(state) {
  const byId = (id) => state.nodes.find((n) => n.id === id);
  return {
    decisions: {},
    steps: [
      { node: byId('start') },
      {
        node: byId('llm1'),
        route: { id: 'r_yes', label: 'billing', expr: "category == 'billing'" },
        routeBy: 'keyword',
      },
      { node: byId('end') },
    ],
  };
}

async function withFetch(impl, fn) {
  const previous = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete globalThis.fetch;
    else globalThis.fetch = previous;
  }
}

test('executePlan posts header, one 15-key record per step, and footer', async () => {
  const AGS = boot('http:');
  const state = seed(AGS);
  const calls = [];
  await withFetch(async (url, init) => {
    calls.push({ url, init, rec: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  }, async () => {
    const result = await AGS.engine.run.executePlan(planOf(state), { input: 'Where is my refund?', speed: 1 });
    assert.equal(result.cancelled, false);
    AGS.engine.run.finishRun();
  });

  assert.equal(calls.length, 5);
  assert.ok(calls.every((c) => c.url === '/runs/records'));
  assert.ok(calls.every((c) => c.init.method === 'POST'));
  assert.ok(calls.every((c) => c.init.keepalive === true));
  assert.deepEqual(Object.keys(calls[0].rec), HEADER_KEYS);
  for (const call of calls.slice(1)) assert.deepEqual(Object.keys(call.rec), SCHEMA_KEYS);

  const [header, step0, step1, step2, footer] = calls.map((c) => c.rec);
  assert.match(header.run_id, /^r-\d+-trace_test$/);
  assert.ok(calls.every((c) => c.rec.run_id === header.run_id));
  assert.equal(header.node_type, 'run_header');
  assert.equal(header.engine, 'run_header');
  assert.equal(header.title, 'trace-test');
  assert.equal(header.seq, 0);
  assert.equal(header.graph, 'trace-test');
  assert.equal(header.schema_len, 1);
  assert.equal(header.steps, 3);
  assert.equal(header.preview, 'Where is my refund?');
  assert.equal(header.trunc, false);

  assert.equal(step0.node_id, 'start');
  assert.equal(step0.node_type, 'start');
  assert.equal(step0.engine, 'mock');
  assert.equal(step0.status, 'done');
  assert.deepEqual(step0.state_keys, ['messages', 'user_id']);
  assert.equal(step0.branch, null);
  assert.ok(step0.wall_ms >= 0);

  assert.equal(step1.seq, 1);
  assert.equal(step1.branch.label, 'billing');
  assert.equal(step1.branch.by, 'keyword');
  assert.ok(step1.preview.length <= 200);
  assert.equal(step1.trunc, false);
  assert.equal(step1.tokens, null);
  assert.match(step1.preview, /"mock":true/);
  assert.equal(step1.llm_meta, null);

  assert.equal(step2.node_id, 'end');

  assert.equal(footer.seq, 3);
  assert.equal(footer.node_type, 'run_footer');
  assert.equal(footer.engine, 'run_footer');
  assert.equal(footer.status, 'done');
  assert.ok(footer.wall_ms > 0);
});

test('buildRecord truncates preview at 200 chars and reports truncation', () => {
  const AGS = boot('http:');
  const trace = AGS.engine.trace;
  const [cut, wasCut] = trace.truncPair('x'.repeat(250));
  assert.equal(cut.length, 200);
  assert.equal(wasCut, true);

  const rec = trace.buildRecord({
    run_id: 'r-1',
    seq: 2,
    node_id: 'n1',
    node_type: 'llm',
    title: 'LLM call',
    wall_ms: 12.5,
    engine: 'mock',
    status: 'done',
    state_keys: ['b', 'a'],
    preview: 'y'.repeat(260),
    dropped: 'ignored',
  });
  assert.deepEqual(Object.keys(rec), SCHEMA_KEYS);
  assert.equal(rec.preview.length, 200);
  assert.equal(rec.trunc, true);
  assert.equal('dropped' in rec, false);
  assert.equal(typeof rec.ts, 'string');
});

test('llmMetaOf reads decider fields and excludes mock tokens', () => {
  const AGS = boot('http:');
  const trace = AGS.engine.trace;
  const decider = { id: 'd1', type: 'decider', config: { title: 'Decide', model: 'qwen3.5:9b-mlx' } };
  const real = trace.llmMetaOf(decider, {
    source: 'systemone',
    elapsed_ms: 123.4,
    confidence: 0.81,
    overridden: true,
    probabilities: { yes: 0.81, no: 0.19 },
  });
  assert.deepEqual(real, {
    model: 'qwen3.5:9b-mlx',
    source: 'systemone',
    confidence: 0.81,
    decider_ms: 123.4,
    overridden: true,
  });

  const mocked = trace.llmMetaOf(decider, { source: 'mock', confidence: 0.5 });
  assert.deepEqual(mocked, {
    model: 'qwen3.5:9b-mlx',
    source: 'mock',
    confidence: 0.5,
    decider_ms: null,
    overridden: false,
  });

  assert.equal(trace.llmMetaOf(decider, { messages: [] }), null);
  assert.equal(trace.llmMetaOf(null, null), null);
  assert.equal(trace.engineOf(decider, { source: 'systemone' }), 'systemone');
  assert.equal(trace.engineOf({ type: 'human' }, { reviewed: true }), 'review');
  assert.equal(trace.engineOf({ type: 'llm' }, { messages: [] }), 'mock');
});

test('headerRecord appends graph, schema_len, steps and truncates long input', () => {
  const AGS = boot('http:');
  const rec = AGS.engine.trace.headerRecord({
    run_id: 'r-123-demo',
    title: 'demo',
    graph: 'demo',
    schema_len: 4,
    steps: 7,
    input: 'z'.repeat(250),
  });
  assert.deepEqual(Object.keys(rec), HEADER_KEYS);
  assert.equal(rec.graph, 'demo');
  assert.equal(rec.schema_len, 4);
  assert.equal(rec.steps, 7);
  assert.equal(rec.preview.length, 200);
  assert.equal(rec.trunc, true);
});

test('runNodeTest posts an isolated test trace without touching state.runId', async () => {
  const AGS = boot('http:');
  const state = seed(AGS);
  const node = state.nodes.find((n) => n.id === 'llm1');
  const calls = [];
  await withFetch(async (url, init) => {
    if (url === '/run/execute') {
      const body = [
        JSON.stringify({ type: 'warnings', warnings: [] }),
        JSON.stringify({ type: 'event', node_id: 'llm1', status: 'done', output: { content: 'real answer' } }),
        JSON.stringify({ type: 'result', status: 'completed', error: null, run_id: null }),
      ].join('\n');
      return {
        ok: true,
        status: 200,
        headers: { get: (key) => (key === 'content-type' ? 'application/x-ndjson' : null) },
        text: async () => body,
      };
    }
    calls.push({ url, init, rec: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  }, async () => {
    await AGS.engine.run.runNodeTest(node);
  });

  assert.equal(state.runId, 0);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((c) => c.url === '/runs/records'));
  assert.deepEqual(state.nodeOutput.llm1, { content: 'real answer' });
  const [header, rec, footer] = calls.map((c) => c.rec);
  assert.match(header.run_id, /^r-\d+-test-llm1$/);
  assert.ok(calls.every((c) => c.rec.run_id === header.run_id));
  assert.deepEqual(Object.keys(header), HEADER_KEYS);
  assert.deepEqual(Object.keys(rec), SCHEMA_KEYS);
  assert.deepEqual(Object.keys(footer), SCHEMA_KEYS);
  assert.equal(header.node_type, 'run_header');
  assert.equal(header.title, 'trace-test');
  assert.equal(header.graph, 'trace-test');
  assert.equal(header.schema_len, 1);
  assert.equal(header.steps, 1);
  assert.equal(header.preview, 'Where is my refund?');
  assert.equal(rec.node_id, 'llm1');
  assert.equal(rec.node_type, 'llm');
  assert.equal(rec.seq, 0);
  assert.equal(rec.engine, 'executor');
  assert.equal(rec.tokens, null);
  assert.equal(rec.llm_meta, null);
  assert.equal(rec.branch, null);
  assert.equal(footer.node_type, 'run_footer');
  assert.equal(footer.seq, 1);
});

test('file:// skips trace POSTs and a failed POST never breaks the run', async () => {
  const fileAgs = boot('file:');
  const fileState = seed(fileAgs);
  let fileCalls = 0;
  await withFetch(async () => {
    fileCalls += 1;
    return { ok: true, status: 200 };
  }, async () => {
    const result = await fileAgs.engine.run.executePlan(planOf(fileState), { input: 'hi', speed: 1 });
    assert.equal(result.cancelled, false);
    fileAgs.engine.run.finishRun();
  });
  assert.equal(fileCalls, 0);

  const httpAgs = boot('http:');
  const httpState = seed(httpAgs);
  let attempts = 0;
  await withFetch(async () => {
    attempts += 1;
    throw new Error('server down');
  }, async () => {
    const result = await httpAgs.engine.run.executePlan(planOf(httpState), { input: 'hi', speed: 1 });
    assert.equal(result.cancelled, false);
    httpAgs.engine.run.finishRun();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.equal(attempts, 5);
});

test('hosted https pages skip trace POSTs', async () => {
  const hostedAgs = boot('https:', 'sisypheion.dev');
  const hostedState = seed(hostedAgs);
  let hostedCalls = 0;
  await withFetch(async () => {
    hostedCalls += 1;
    return { ok: true, status: 200 };
  }, async () => {
    const result = await hostedAgs.engine.run.executePlan(planOf(hostedState), { input: 'hi', speed: 1 });
    assert.equal(result.cancelled, false);
    hostedAgs.engine.run.finishRun();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.equal(hostedCalls, 0);
});
