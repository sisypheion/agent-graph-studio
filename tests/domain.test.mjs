import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadStudio, sourceFilesForLayers, ROOT } from './load-studio.mjs';

function fixtureText(name) {
  return readFileSync(path.join(ROOT, 'tests', 'fixtures', name), 'utf8');
}

function fixtureJson(name) {
  return JSON.parse(fixtureText(name));
}

async function configureModels(AGS, models) {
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

const AGS = loadStudio(sourceFilesForLayers(['core', 'domain']));
const modelsFixture = fixtureJson('validate-cases.json').models;
await configureModels(AGS, modelsFixture);

test('seedGraph matches the pre-move browser golden', () => {
  const actual = `${JSON.stringify(AGS.domain.graph.seedGraph(), null, 2)}\n`;
  assert.equal(actual, fixtureText('seed-graph.json'));
});

test('normalizeGraph matches the pre-move browser golden and is idempotent', () => {
  const fixture = fixtureJson('normalize-seed.json');
  const actual = AGS.domain.graph.normalizeGraph(structuredClone(fixture.input));
  assert.equal(JSON.stringify(actual, null, 2), JSON.stringify(fixture.expected, null, 2));
  const twice = AGS.domain.graph.normalizeGraph(JSON.parse(JSON.stringify(actual)));
  assert.equal(JSON.stringify(twice, null, 2), JSON.stringify(actual, null, 2));
});

test('normalizeGraph remaps stale models exactly as captured', () => {
  const fixture = fixtureJson('normalize-remap.json');
  const actual = AGS.domain.graph.normalizeGraph(structuredClone(fixture.input));
  assert.equal(JSON.stringify(actual, null, 2), JSON.stringify(fixture.expected, null, 2));
});

test('graphJson matches the pre-move browser golden with a fixed clock', () => {
  const normalized = fixtureJson('normalize-seed.json').expected;
  const state = {
    name: normalized.name,
    schema: normalized.schema,
    breakpoints: new Set(normalized.breakpoints),
    nodes: normalized.nodes,
    edges: normalized.edges,
  };
  AGS.domain.graph.configure({ getState: () => state });
  const RealDate = globalThis.Date;
  class FixedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super('2026-12-21T00:00:00.000Z');
      else super(...args);
    }
    static now() {
      return new RealDate('2026-12-21T00:00:00.000Z').getTime();
    }
  }
  globalThis.Date = FixedDate;
  try {
    assert.equal(`${AGS.domain.graph.graphJson()}\n`, fixtureText('graph-json-seed.json'));
  } finally {
    globalThis.Date = RealDate;
  }
});

test('toPython and useSnippet match the pre-move browser goldens', () => {
  const seed = fixtureJson('seed-graph.json');
  const state = { ...seed, breakpoints: new Set(), lastMessage: undefined };
  AGS.domain.graph.configure({ getState: () => state });
  AGS.domain.exporter.configure({ getState: () => state });
  assert.equal(AGS.domain.exporter.toPython(), fixtureText('seed-graph.py'));
  assert.equal(AGS.domain.exporter.useSnippet(), fixtureText('use-snippet.txt'));
});

test('validateGraph matches every pre-move finding case', () => {
  const fixture = fixtureJson('validate-cases.json');
  const base = fixtureJson('seed-graph.json');
  const build = (mutate) => {
    const state = structuredClone(base);
    state.breakpoints = new Set();
    if (mutate) mutate(state);
    return state;
  };
  let currentState = null;
  const deciderFeedOf = (node) => {
    for (const e of currentState.edges.filter((e) => e.kind !== 'resource' && e.to === node.id)) {
      const src = currentState.nodes.find((n) => n.id === e.from);
      if (src && src.type === 'decider') return src;
    }
    return null;
  };
  AGS.domain.validate.configure({
    getState: () => currentState,
    deciderFeedOf,
    fx: { openConsole() {}, log() {}, toast() {} },
  });

  const cases = {
    seed: build(),
    flow_cycle: build((state) => state.edges.push({
      id: 'cycle', from: 'end', to: 'intake', fromPort: null, kind: 'flow',
    })),
    conditional_loop: build((state) => state.edges.push({
      id: 'loop', from: 'router', to: 'intake', fromPort: 'r_billing', kind: 'flow',
    })),
    undeclared_channel_write: build((state) => {
      state.nodes.find((n) => n.id === 'intake').config.writes.push('ghost_channel');
    }),
    missing_model: build((state) => {
      state.nodes.find((n) => n.id === 'intake').config.model = 'missing-model:latest';
    }),
    decider_router_without_else: build((state) => {
      const router = state.nodes.find((n) => n.id === 'router');
      router.config.routes = router.config.routes.map((r) => (
        r.id === 'r_other' ? { ...r, expr: "category == 'other'" } : r
      ));
    }),
  };

  for (const [name, state] of Object.entries(cases)) {
    currentState = state;
    const actual = AGS.domain.validate.validateGraph();
    assert.equal(JSON.stringify(actual), JSON.stringify(fixture.cases[name]), name);
  }
});

test('tidy emits its effects in the original order', () => {
  const seed = fixtureJson('seed-graph.json');
  const state = { ...structuredClone(seed), breakpoints: new Set() };
  AGS.domain.graph.configure({ getState: () => state });
  const calls = [];
  AGS.domain.layout.configure({
    getState: () => state,
    fx: {
      renderAll: () => calls.push('renderAll'),
      scheduleFitView: () => calls.push('scheduleFitView'),
      saveStateSoon: () => calls.push('saveStateSoon'),
      log: (...args) => calls.push(['log', ...args]),
      toast: (...args) => calls.push(['toast', ...args]),
    },
  });
  AGS.domain.layout.tidy();
  assert.deepEqual(calls, [
    'renderAll',
    'scheduleFitView',
    'saveStateSoon',
    ['log', 'Graph tidied'],
    ['toast', 'Graph tidied'],
  ]);
  assert.equal(state.nodes.find((n) => n.id === 'start').x, 60);
});

const L = AGS.domain.layout;
const mkNode = (id, type = 'llm', x = 0, y = 0, config = {}) => ({ id, type, x, y, config });
const mkEdge = (id, from, to, kind = 'flow') => ({ id, from, to, kind });

test('computeLayout breaks cycles instead of piling loop nodes in layer 0', () => {
  const nodes = [mkNode('a', 'start', 0, 0), mkNode('b', 'llm', 0, 0), mkNode('c', 'llm', 0, 0), mkNode('d', 'end', 0, 0)];
  const edges = [mkEdge('e1', 'a', 'b'), mkEdge('e2', 'b', 'c'), mkEdge('e3', 'c', 'a'), mkEdge('e4', 'c', 'd')];
  const { positions, stats } = L.computeLayout(nodes, edges);
  assert.ok(stats.reversedEdges >= 1);
  assert.ok(positions.get('a').x < positions.get('b').x);
  assert.ok(positions.get('b').x < positions.get('c').x);
  assert.ok(positions.get('c').x < positions.get('d').x);
  assert.equal(new Set([...positions.values()].map((p) => p.x)).size, 4);
});

test('computeLayout uncrosses a crossed pair with barycenter sweeps', () => {
  // Sources drawn a below b; middles drawn m1 above m2. Edges a->m1 and
  // b->m2 cross as drawn. Barycenter must order the middle layer to
  // match the source order, removing the crossing.
  const nodes = [
    mkNode('a', 'start', 0, 600), mkNode('b', 'start', 0, 100),
    mkNode('m1', 'llm', 0, 100), mkNode('m2', 'llm', 0, 600),
    mkNode('c', 'end', 0, 100), mkNode('d', 'end', 0, 600),
  ];
  const edges = [mkEdge('e1', 'a', 'm1'), mkEdge('e2', 'b', 'm2'), mkEdge('e3', 'm1', 'c'), mkEdge('e4', 'm2', 'd')];
  const { positions } = L.computeLayout(nodes, edges);
  const aAboveB = positions.get('a').y < positions.get('b').y;
  const m1AboveM2 = positions.get('m1').y < positions.get('m2').y;
  assert.equal(m1AboveM2, aAboveB, 'middle layer order follows source order');
});

test('computeLayout stacks disconnected components instead of sharing layer 0', () => {
  const nodes = [mkNode('a1', 'start', 0, 100), mkNode('a2', 'end', 0, 200), mkNode('b1', 'start', 0, 100), mkNode('b2', 'end', 0, 200)];
  const edges = [mkEdge('e1', 'a1', 'a2'), mkEdge('e2', 'b1', 'b2')];
  const { positions } = L.computeLayout(nodes, edges);
  const aBottom = positions.get('a2').y + L.estimateNodeHeight(nodes[1]);
  assert.ok(positions.get('b1').y >= aBottom + 160, `second component starts below the first (b1.y=${positions.get('b1').y}, aBottom=${aBottom})`);
});

test('computeLayout leaves room for tall router cards in a layer', () => {
  const router = mkNode('r', 'router', 0, 0, { routes: [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }] });
  const nodes = [mkNode('s', 'start', 0, 0), router, mkNode('p', 'llm', 0, 0), mkNode('q', 'end', 0, 0)];
  const edges = [mkEdge('e1', 's', 'r'), mkEdge('e2', 's', 'p'), mkEdge('e3', 'r', 'q'), mkEdge('e4', 'p', 'q')];
  const { positions } = L.computeLayout(nodes, edges);
  const gap = Math.abs(positions.get('r').y - positions.get('p').y);
  assert.ok(gap >= L.estimateNodeHeight(router) + 44, `layer-mates separated by router height + gap (gap=${gap})`);
});

test('computeLayout puts tool bindings in a band below the flow graph, never stacked', () => {
  const nodes = [mkNode('a', 'llm', 0, 0), mkNode('t1', 'tool', 0, 0), mkNode('t2', 'tool', 0, 0), mkNode('m', 'memory', 0, 0)];
  const edges = [mkEdge('e1', 'a', 't1', 'resource'), mkEdge('e2', 'a', 't2', 'resource')];
  const { positions } = L.computeLayout(nodes, edges);
  const flowBottom = positions.get('a').y + L.estimateNodeHeight(nodes[0]);
  for (const id of ['t1', 't2', 'm']) assert.ok(positions.get(id).y >= flowBottom + 64, `${id} below flow bottom`);
  assert.notDeepEqual(positions.get('t1'), positions.get('t2'));
});

test('computeLayout on the seed graph has no overlaps and is deterministic', () => {
  const seed = fixtureJson('seed-graph.json');
  const first = L.computeLayout(structuredClone(seed.nodes), structuredClone(seed.edges));
  const second = L.computeLayout(structuredClone(seed.nodes), structuredClone(seed.edges));
  assert.deepEqual([...first.positions.entries()], [...second.positions.entries()]);
  const rects = seed.nodes.map((n) => {
    const p = first.positions.get(n.id);
    return { id: n.id, x: p.x, y: p.y, w: 212, h: L.estimateNodeHeight(n) };
  });
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i]; const b = rects[j];
      const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      assert.ok(!overlap, `${a.id} overlaps ${b.id}`);
    }
  }
  const flow = seed.nodes.filter((n) => !['tool', 'memory'].includes(n.type));
  const flowBottom = Math.max(...flow.map((n) => first.positions.get(n.id).y + L.estimateNodeHeight(n)));
  for (const n of seed.nodes.filter((n) => ['tool', 'memory'].includes(n.type))) {
    assert.ok(first.positions.get(n.id).y >= flowBottom + 64, `${n.id} in the satellite band`);
  }
});

test('tidy undo restores previous positions and drains the stack', () => {
  const fresh = loadStudio(sourceFilesForLayers(['core', 'domain']));
  const seed = fixtureJson('seed-graph.json');
  const state = { ...structuredClone(seed), breakpoints: new Set() };
  state.nodes.forEach((n, i) => { n.x = 500 + i * 37; n.y = 400 - i * 53; });
  const scrambled = state.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y }));
  const noop = () => {};
  fresh.domain.layout.configure({ getState: () => state, fx: { renderAll: noop, scheduleFitView: noop, saveStateSoon: noop, log: noop, toast: noop } });
  assert.equal(fresh.domain.layout.canUndo(), false);
  fresh.domain.layout.tidy();
  assert.equal(fresh.domain.layout.canUndo(), true);
  const tidied = state.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y }));
  assert.notDeepEqual(tidied, scrambled);
  assert.equal(fresh.domain.layout.undoTidy(), true);
  assert.deepEqual(state.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y })), scrambled);
  assert.equal(fresh.domain.layout.canUndo(), false);
  assert.equal(fresh.domain.layout.undoTidy(), false);
});

test('fetchJson preserves non-OK error payloads and OK parse failures', async () => {
  const previousFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({
      ok: false,
      status: 502,
      text: async () => JSON.stringify({ error: 'bridge down' }),
    });
    await assert.rejects(AGS.core.http.fetchJson('/api/models'), /bridge down/);

    globalThis.fetch = async () => ({
      ok: false,
      status: 502,
      text: async () => '{}',
    });
    await assert.rejects(AGS.core.http.fetchJson('/api/models'), /HTTP 502/);

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => '',
    });
    await assert.rejects(AGS.core.http.fetchJson('/api/models'), SyntaxError);
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});
