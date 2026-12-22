import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio } from './load-studio.mjs';

const AGS = loadStudio();
const { state } = AGS.core.store;
const mutations = AGS.domain.mutations;

function fresh() {
  state.nodes = [];
  state.edges = [];
  state.selection = { kind: null, id: null };
  state.nodeStatus = {};
  state.edgeStatus = {};
  state.breakpoints = new Set();
}

function stubFx(overrides = {}) {
  const calls = [];
  mutations.configure({
    renderAll: () => calls.push(['renderAll']),
    renderEdges: () => calls.push(['renderEdges']),
    renderInspector: () => calls.push(['renderInspector']),
    setSelection: (kind, id) => {
      calls.push(['setSelection', kind, id]);
      state.selection = { kind, id };
    },
    saveStateSoon: () => calls.push(['saveStateSoon']),
    saveState: () => calls.push(['saveState']),
    log: (message, level) => calls.push(['log', message, level]),
    toast: (message, isError) => calls.push(['toast', message, !!isError]),
    agentComponentById: () => null,
    outputTemplateById: () => null,
    ...overrides,
  });
  return calls;
}

test('addNode adds a selected node and preserves the effect order', () => {
  fresh();
  const calls = stubFx();
  const node = mutations.addNodeWith('start', 10.4, 20.6, { title: 'Entry' });
  assert.equal(node.type, 'start');
  assert.equal(node.x, 10);
  assert.equal(node.y, 21);
  assert.equal(node.config.title, 'Entry');
  assert.deepEqual(state.selection, { kind: 'node', id: node.id });
  assert.equal(state.nodes.length, 1);
  assert.deepEqual(calls, [
    ['log', 'Added node "Entry"', 'ok'],
    ['renderAll'],
    ['saveStateSoon'],
  ]);

  const end = mutations.addNode('end', 30, 40);
  assert.equal(end.type, 'end');
  assert.equal(state.nodes.length, 2);
});

test('deleteNode removes connected edges, clears status, and logs', () => {
  fresh();
  const calls = stubFx();
  const start = mutations.addNode('start', 0, 0);
  const end = mutations.addNode('end', 100, 0);
  mutations.addEdge(start.id, null, end.id);
  state.nodeStatus[start.id] = 'done';
  calls.length = 0;

  mutations.deleteNode(start.id);
  assert.deepEqual(state.nodes.map((n) => n.id), [end.id]);
  assert.equal(state.edges.length, 0);
  assert.equal(state.nodeStatus[start.id], undefined);
  assert.deepEqual(state.selection, { kind: null, id: null });
  assert.deepEqual(calls, [
    ['renderAll'],
    ['saveStateSoon'],
    ['log', 'Deleted node "Start"', 'warn'],
  ]);
});

test('addEdge creates flow edges and rejects duplicates', () => {
  fresh();
  const calls = stubFx();
  const start = mutations.addNode('start', 0, 0);
  const end = mutations.addNode('end', 100, 0);
  calls.length = 0;

  mutations.addEdge(start.id, null, end.id);
  assert.equal(state.edges.length, 1);
  const edge = state.edges[0];
  assert.equal(edge.from, start.id);
  assert.equal(edge.to, end.id);
  assert.equal(edge.fromPort, null);
  assert.equal(edge.kind, 'flow');
  assert.equal(edge.label, undefined);
  assert.deepEqual(calls, [
    ['renderEdges'],
    ['saveStateSoon'],
    ['log', 'Connected Start \u2192 End', 'ok'],
  ]);

  calls.length = 0;
  mutations.addEdge(start.id, null, end.id);
  assert.equal(state.edges.length, 1);
  assert.deepEqual(calls, [['toast', 'That connection already exists', true]]);
});

test('deleteEdge removes the edge, clears status, and logs', () => {
  fresh();
  const calls = stubFx();
  const start = mutations.addNode('start', 0, 0);
  const end = mutations.addNode('end', 100, 0);
  mutations.addEdge(start.id, null, end.id);
  const edge = state.edges[0];
  state.edgeStatus[edge.id] = 'running';
  calls.length = 0;

  mutations.deleteEdge(edge.id);
  assert.equal(state.edges.length, 0);
  assert.equal(state.edgeStatus[edge.id], undefined);
  assert.deepEqual(state.selection, { kind: null, id: null });
  assert.deepEqual(calls, [
    ['renderAll'],
    ['saveStateSoon'],
    ['log', 'Deleted edge Start \u2192 End', 'warn'],
  ]);
});

test('applyAgentDef copies a definition onto an existing LLM node and persists the change', () => {
  fresh();
  const def = {
    id: 'researcher', name: 'Researcher', model: 'qwen3.5:9b-mlx', parsed: true,
    system: 'You research things.', tools: ['web_search'], skills: ['critique'], maxIterations: 5,
  };
  const calls = stubFx({ agentComponentById: (id) => (id === def.id ? def : null) });
  const node = mutations.addNodeWith('llm', 0, 0, { title: 'Worker', model: '' });
  calls.length = 0;

  const applied = mutations.applyAgentDef(node.id, def.id);
  assert.equal(applied, node);
  assert.equal(node.config.title, 'Worker');
  assert.equal(node.config.agentId, def.id);
  assert.equal(node.config.system, def.system);
  assert.equal(node.config.systemSource, 'inline');
  assert.equal(node.config.model, def.model);
  assert.deepEqual(node.config.tools, ['web_search']);
  assert.deepEqual(node.config.skills, ['critique']);
  assert.equal(node.config.maxIterations, 5);
  assert.deepEqual(calls, [
    ['log', 'Applied agent definition "researcher" to "Worker"', 'ok'],
    ['toast', 'Seeded from Researcher', false],
    ['saveState'],
    ['renderAll'],
  ]);
});

test('duplicateNode offsets the copy, retitles it, and renews router route ids', () => {
  fresh();
  const calls = stubFx();
  const router = mutations.addNode('router', 100, 200);
  calls.length = 0;

  const copy = mutations.duplicateNode(router);
  assert.notEqual(copy.id, router.id);
  assert.equal(copy.x, 132);
  assert.equal(copy.y, 232);
  assert.equal(copy.config.title, 'Router copy');
  assert.equal(copy.config.routes.length, router.config.routes.length);
  assert.deepEqual(copy.config.routes.map((r) => r.id).includes(router.config.routes[0].id), false);
  assert.deepEqual(state.selection, { kind: 'node', id: copy.id });
  assert.equal(state.nodes.length, 2);
  assert.deepEqual(calls, [
    ['renderAll'],
    ['saveStateSoon'],
    ['toast', 'Duplicated Router', false],
  ]);
});
