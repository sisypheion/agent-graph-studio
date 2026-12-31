/* Agent cards: built agents read as Agent, plain LLM steps stay LLM,
   and department-overview drill-in is a double-click. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

class FakeEl {
  constructor() {
    this.hidden = false;
    this.innerHTML = '';
    this.textContent = '';
    this.listeners = {};
    this.parts = {};
  }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  querySelector(selector) { return this.parts[selector] || null; }
}

const nodesEl = new FakeEl();
const modalEl = new FakeEl();
const bannerEl = new FakeEl();
const part = () => new FakeEl();
bannerEl.parts['.overview-label'] = part();
bannerEl.parts['.overview-lead'] = part();
bannerEl.parts['#overview-back'] = part();
const elements = {
  nodes: nodesEl,
  'overview-back': part(),
  'overview-banner': bannerEl,
};
globalThis.document = {
  getElementById: (id) => elements[id] || null,
  querySelectorAll: () => [],
};

const AGS = loadStudio(sourceFilesForLayers(['core', 'domain', 'engine', 'ui', 'features']));
const { state } = AGS.core.store;
const { departmentOverviewGraph, agentGraphFromDef } = AGS.domain.departments;
const { mkNode } = AGS.domain.graph;
AGS.domain.graph.configure({ getState: () => state });

const templates = [{
  id: 'critic', parsed: true, model: 'qwen3.8:27b-mxfp8',
  steps: [
    { title: 'Steelman', system: 'Steelman {{domain}}.', maxIterations: 1 },
    { title: 'Attack', system: 'Attack {{domain}}.', tools: ['sql_query'], maxIterations: 6 },
    { title: 'Verdict', system: 'Rule on {{domain}}.', maxIterations: 2 },
  ],
}];
const fireCritic = {
  id: 'fire-critic', name: 'FIRE Critic', department: 'finance',
  template: 'critic', params: { domain: 'FIRE readiness' },
};

test('built agents render as Agent cards while plain LLM nodes stay LLM cards', () => {
  const overview = departmentOverviewGraph({ id: 'finance', label: 'Finance', agents: [fireCritic] }, templates);
  const agentNode = overview.nodes.find((n) => n.config.agentId === 'fire-critic');
  const agentHtml = AGS.ui.canvas.nodeHtml(agentNode);
  assert.match(agentHtml, /class="node type-agent agent-card"/);
  assert.match(agentHtml, /class="node-kind">Agent</);
  assert.match(agentHtml, /3 steps/);
  assert.match(agentHtml, /Built agent - double-click to open its graph/);

  const plain = mkNode('llm', 0, 0, 'draft', { title: 'Draft reply' });
  const plainHtml = AGS.ui.canvas.nodeHtml(plain);
  assert.match(plainHtml, /class="node type-llm"/);
  assert.doesNotMatch(plainHtml, /agent-card/);
  assert.match(plainHtml, /class="node-kind">LLM</);

  const agentGraph = agentGraphFromDef(fireCritic, templates);
  const step = agentGraph.nodes.find((n) => n.type === 'llm');
  const stepHtml = AGS.ui.canvas.nodeHtml(step);
  assert.doesNotMatch(stepHtml, /agent-card/);
  assert.match(stepHtml, /class="node-kind">LLM</);
});

test('department overview opens an agent graph on double-click, not single-click', () => {
  AGS.features.resources.agentComponents = () => [fireCritic];
  AGS.features.resources.agentTemplates = () => templates;
  AGS.ui.chat.isSharedChatEnabled = () => false;
  AGS.features.departments.applyGraph = (graph) => {
    state.nodes = graph.nodes;
    state.edges = graph.edges;
  };
  AGS.features.departments.bind();
  AGS.features.departments.openDepartmentOverview('finance');
  assert.equal(AGS.features.departments.chatView().kind, 'overview');
  assert.equal(state.nodes.filter((n) => n.type === 'llm' && n.config.agentCard).length, 1);

  const node = state.nodes.find((n) => n.config.agentId === 'fire-critic');
  const nodeEl = { dataset: { id: node.id } };
  const ev = { target: { closest: (selector) => (selector === '.node' ? nodeEl : null) } };

  if (nodesEl.listeners.click) nodesEl.listeners.click(ev);
  if (nodesEl.listeners.pointerup) nodesEl.listeners.pointerup(ev);
  assert.equal(AGS.features.departments.chatView().kind, 'overview', 'single click must not drill in');

  assert.equal(typeof nodesEl.listeners.dblclick, 'function');
  nodesEl.listeners.dblclick(ev);
  assert.equal(AGS.features.departments.chatView().kind, 'agent');
  assert.equal(AGS.features.departments.chatView().label, 'FIRE Critic');
});
test('department seed grounds through a placeholder-only read file', () => {
  // Privacy contract: the grounding PATH committed to this repo is a
  // $VARS placeholder; the real path (a private local analysis
  // payload) lives only in the repo-external launchd plist and is read
  // by the server executor at run time. Nothing here may carry an
  // absolute or home-anchored path.
  const loadTemplate = (name) => JSON.parse(readFileSync(
    new URL(`../components/agent-templates/${name}.json`, import.meta.url), 'utf8'));
  const templates = ['critic', 'researcher'].map((id) => ({ ...loadTemplate(id) }));
  const cards = ['finance-fire-critic', 'finance-portfolio-researcher'].map((id) => JSON.parse(readFileSync(
    new URL(`../components/agents/${id}.json`, import.meta.url), 'utf8')));
  for (const card of cards) {
    const resolved = AGS.domain.graph.resolveAgentDef(card, templates);
    const reads = (resolved.files || []).filter((f) => f.purpose === 'read');
    assert.ok(reads.length >= 1, `${card.id} carries a read-purpose grounding file`);
    for (const file of reads) {
      assert.match(file.path, /^\$[A-Z0-9_]+$/, `${card.id} grounding stays a placeholder`);
    }
    const writes = (resolved.files || []).filter((f) => f.purpose === 'write');
    assert.ok(writes.length >= 1, `${card.id} keeps its template output files`);
    const seed = departmentOverviewGraph({ id: 'finance', label: 'Finance', agents: [card] }, templates)
      .nodes.find((n) => n.config.agentId === card.id);
    assert.ok((seed.config.files || []).some((f) => f.purpose === 'read' && f.path.startsWith('$')),
      'the department seed carries the grounding read file');
  }
});
