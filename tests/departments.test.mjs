import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

const AGS = loadStudio(sourceFilesForLayers(['core', 'domain']));
const { groupAgentsByDepartment, departmentSlug, departmentLabel, departmentOverviewGraph, agentGraphFromDef } = AGS.domain.departments;

test('departmentOverviewGraph lays out one Agent card per readable agent between Start and End', () => {
  const group = {
    id: 'research', label: 'Research', unassigned: false,
    agents: [
      { id: 'quant', name: 'Quant', model: 'qwen3.5:9b-mlx', tools: ['python', 'sql_query'], maxIterations: 8, system: 'verify' },
      { id: 'bad', parsed: false, error: 'bad json' },
      { id: 'critic', name: 'Critic', model: 'qwen3.8:27b-mxfp8', tools: ['sql_query'], maxIterations: 6, system: 'grade' },
    ],
  };
  const graph = departmentOverviewGraph(group);
  assert.equal(graph.name, 'Department overview — Research');
  assert.deepEqual(graph.nodes.map((n) => [n.id, n.type]), [
    ['dept-start', 'start'],
    ['dept-quant', 'llm'],
    ['dept-critic', 'llm'],
    ['dept-end', 'end'],
  ]);
  assert.equal(graph.nodes[1].config.agentId, 'quant');
  assert.equal(graph.nodes[1].config.agentCard, true);
  assert.equal(graph.nodes[1].config.agentSteps, 1);
  assert.equal(graph.nodes[2].config.agentCard, true);
  assert.equal(graph.nodes[1].config.title, 'Quant');
  assert.equal(graph.nodes[1].config.system, 'verify');
  assert.equal(graph.nodes[1].config.model, 'qwen3.5:9b-mlx');
  assert.deepEqual(graph.nodes[1].config.tools, ['python', 'sql_query']);
  assert.equal(graph.nodes[1].config.maxIterations, 8);
  assert.equal(graph.nodes[1].config.systemSource, 'inline');
  assert.deepEqual(
    graph.edges.map((e) => [e.from, e.to, e.kind]),
    [
      ['dept-start', 'dept-quant', 'flow'],
      ['dept-quant', 'dept-end', 'flow'],
      ['dept-start', 'dept-critic', 'flow'],
      ['dept-critic', 'dept-end', 'flow'],
    ],
  );
  assert.equal(new Set(graph.nodes.map((n) => `${n.x},${n.y}`)).size, 4, 'every node gets its own grid spot');
});

test('departmentOverviewGraph routes agents through a supervisor with per-agent write keys', () => {
  const group = {
    id: 'finance', label: 'Finance', unassigned: false,
    agents: [
      { id: 'fire', name: 'FIRE', template: 'critic', maxTokens: 2048, system: 'fire criteria' },
      { id: 'tax', name: 'Tax', template: 'critic', maxTokens: 2048, system: 'tax criteria' },
      {
        id: 'director', name: 'Director', system: 'brief the owner',
        writes: ['messages'],
        contextKeys: ['fire', 'tax'],
        supervises: ['fire', 'tax'],
      },
    ],
  };
  const graph = departmentOverviewGraph(group);
  assert.deepEqual(graph.nodes.map((n) => [n.id, n.type]), [
    ['dept-start', 'start'],
    ['dept-fire', 'llm'],
    ['dept-tax', 'llm'],
    ['dept-director', 'llm'],
    ['dept-end', 'end'],
  ]);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  assert.deepEqual(byId.get('dept-fire').config.writes, ['fire'], 'agents write their own verdict keys');
  assert.deepEqual(byId.get('dept-tax').config.writes, ['tax']);
  assert.deepEqual(byId.get('dept-director').config.writes, ['messages'], 'the director owns the chat output');
  assert.deepEqual(byId.get('dept-director').config.contextKeys, ['fire', 'tax']);
  const flow = graph.edges.filter((e) => e.kind === 'flow');
  assert.deepEqual(flow.map((e) => [e.from, e.to]), [
    ['dept-start', 'dept-fire'],
    ['dept-start', 'dept-tax'],
    ['dept-fire', 'dept-director'],
    ['dept-tax', 'dept-director'],
    ['dept-director', 'dept-end'],
  ]);
  assert.deepEqual(
    graph.schema.map((c) => c.key),
    ['fire', 'tax'],
    'the executor must declare the write channels the agents use',
  );
});

test('departmentOverviewGraph gives the director budgeted re-ask tools for supervised members', () => {
  const group = {
    id: 'finance', label: 'Finance', unassigned: false,
    agents: [
      { id: 'fire', name: 'FIRE', maxTokens: 2048, system: 'fire criteria' },
      { id: 'tax', name: 'Tax', maxTokens: 2048, system: 'tax criteria' },
      {
        id: 'director', name: 'Director', system: 'brief the owner',
        writes: ['messages'],
        contextKeys: ['fire', 'tax'],
        supervises: ['fire', 'tax'],
        dispatchesTo: ['fire', 'tax'],
        maxDispatches: 2,
      },
    ],
  };
  const graph = departmentOverviewGraph(group);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  assert.deepEqual(byId.get('dept-director').config.dispatches, [
    { agent: 'fire', node: 'dept-fire', tool: 'ask_fire' },
    { agent: 'tax', node: 'dept-tax', tool: 'ask_tax' },
  ]);
  assert.equal(byId.get('dept-director').config.maxDispatches, 2);
  // Members never dispatch; the budget lives on the director alone.
  assert.equal(byId.get('dept-fire').config.dispatches, undefined);
  assert.equal(byId.get('dept-fire').config.maxDispatches, undefined);
});

test('departmentOverviewGraph omits dispatch entries members not present in the group', () => {
  const group = {
    id: 'finance', label: 'Finance', unassigned: false,
    agents: [
      { id: 'fire', name: 'FIRE', maxTokens: 2048 },
      {
        id: 'director', name: 'Director', system: 'brief the owner',
        writes: ['messages'], supervises: ['fire', 'tax'],
        dispatchesTo: ['fire', 'tax'], maxDispatches: 3,
      },
    ],
  };
  const graph = departmentOverviewGraph(group);
  const director = graph.nodes.find((n) => n.id === 'dept-director');
  assert.deepEqual(director.config.dispatches, [{ agent: 'fire', node: 'dept-fire', tool: 'ask_fire' }]);
});

test('departmentOverviewGraph keeps a no-supervisor department fan-out with no extra schema', () => {
  const group = {
    id: 'plain', label: 'Plain', unassigned: false,
    agents: [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
    ],
  };
  const graph = departmentOverviewGraph(group);
  assert.deepEqual(graph.schema, []);
  const flow = graph.edges.filter((e) => e.kind === 'flow');
  assert.deepEqual(flow.map((e) => [e.from, e.to]), [
    ['dept-start', 'dept-a'],
    ['dept-a', 'dept-end'],
    ['dept-start', 'dept-b'],
    ['dept-b', 'dept-end'],
  ]);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  assert.deepEqual(
    byId.get('dept-a').config.writes,
    ['messages'],
    'legacy fan-out agents keep writing the shared thread',
  );
});

test('agentOverviewSeed prefers the def overviewSystem and carries maxTokens', () => {
  const group = {
    id: 'g', label: 'G', unassigned: false,
    agents: [
      {
        id: 'critic',
        name: 'Critic',
        template: 'critic',
        overviewSystem: 'def overview voice',
        maxTokens: 2048,
      },
    ],
  };
  const graph = departmentOverviewGraph(group);
  const node = graph.nodes.find((n) => n.id === 'dept-critic');
  assert.equal(node.config.system, 'def overview voice');
  assert.equal(node.config.maxTokens, 2048);
});

test('departmentOverviewGraph wraps to a second row past three agents and is deterministic', () => {
  const agents = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, name: id.toUpperCase() }));
  const group = { id: 'x', label: 'X', unassigned: false, agents };
  const first = departmentOverviewGraph(group);
  const second = departmentOverviewGraph(group);
  assert.deepEqual(first, second);
  const positions = first.nodes.filter((n) => n.type === 'llm').map((n) => [n.x, n.y]);
  assert.deepEqual(positions, [[360, 40], [740, 40], [1120, 40], [360, 260], [740, 260]]);
});

test('departmentOverviewGraph resolves template instances so overview nodes carry the agent definition', () => {
  const templates = [{
    id: 'critic', parsed: true,
    memory: { backend: 'memory', threadId: 'critic-{{domain:slug}}' },
    files: [{ path: 'data/agents/{{domain:slug}}/critiques.md', purpose: 'write' }],
    steps: [
      { title: 'Steelman', system: 'You defend {{domain}}.', model: 'qwen3.8:27b-mxfp8', tools: [], maxIterations: 1 },
      { title: 'Attack', system: 'You attack {{domain}}.', tools: ['sql_query', 'file_io'], skills: ['magnitudes'], maxIterations: 6 },
      { title: 'Verdict', system: 'You rule on {{domain}}.', tools: ['file_io'], skills: ['quotes'], maxIterations: 2 },
    ],
  }];
  const inst = { id: 'fire-critic', name: 'FIRE Critic', template: 'critic', params: { domain: 'FIRE readiness' } };
  const graph = departmentOverviewGraph({ id: 'finance', label: 'Finance', agents: [inst] }, templates);
  const node = graph.nodes.find((n) => n.type === 'llm');
  assert.equal(node.config.agentId, 'fire-critic');
  assert.equal(node.config.agentCard, true);
  assert.equal(node.config.agentSteps, 3);
  assert.equal(node.config.title, 'FIRE Critic');
  assert.equal(node.config.system, 'You defend FIRE readiness.');
  assert.equal(node.config.model, 'qwen3.8:27b-mxfp8');
  assert.deepEqual(node.config.tools, ['sql_query', 'file_io']);
  assert.deepEqual(node.config.skills, ['magnitudes', 'quotes']);
  assert.equal(node.config.maxIterations, 6);
  assert.deepEqual(node.config.files, [{ path: 'data/agents/fire-readiness/critiques.md', purpose: 'write' }]);
});

test('normalizeAgentDef sanitizes the working kit and degrades malformed parts', () => {
  const { normalizeAgentDef, llmSeedFromDef } = AGS.domain.graph;
  const d = normalizeAgentDef({
    id: 'q', name: 'Quant', tools: ['python', 42, ' sql_query '], skills: 'nope',
    mcp: ['filesystem'], memory: { backend: 'bogus', threadId: ' research-experiments ' },
    files: [{ path: ' data/x.md ', purpose: 'write' }, { path: '', purpose: 'read' }, { path: 'y.md', purpose: 'sideways' }],
    coordination: { dispatchesTo: ['a', 7], reportsTo: ' head ', advises: ['b'] },
    maxIterations: 8,
  });
  assert.deepEqual(d.tools, ['python', 'sql_query']);
  assert.deepEqual(d.skills, []);
  assert.deepEqual(d.mcp, ['filesystem']);
  assert.deepEqual(d.memory, { backend: 'memory', threadId: 'research-experiments' });
  assert.deepEqual(d.files, [{ path: 'data/x.md', purpose: 'write' }]);
  assert.deepEqual(d.coordination, { dispatchesTo: ['a'], reportsTo: 'head', advises: ['b'] });
  assert.equal(d.maxIterations, 8);
  assert.equal(normalizeAgentDef(null).memory, null);
  assert.equal(normalizeAgentDef({}).maxIterations, 1);
  const seed = llmSeedFromDef({ id: 'q', name: 'Quant', tools: ['python'], skills: ['guards'], mcp: ['fs'], files: [{ path: 'x.md', purpose: 'write' }], maxIterations: 3 });
  assert.deepEqual(seed.mcp, ['fs']);
  assert.deepEqual(seed.files, [{ path: 'x.md', purpose: 'write' }]);
  assert.equal(seed.maxIterations, 3);
});

test('departmentOverviewGraph draws coordination edges and drops relations outside the group', () => {
  const group = {
    id: 'research', label: 'Research', unassigned: false,
    agents: [
      { id: 'head', name: 'Head', coordination: { dispatchesTo: ['quant', 'ghost', 'head'], reportsTo: null, advises: [] } },
      { id: 'quant', name: 'Quant', coordination: { dispatchesTo: [], reportsTo: 'head', advises: [] } },
      { id: 'critic', name: 'Critic', coordination: { dispatchesTo: [], reportsTo: null, advises: ['head', 'quant', 'outsider'] } },
    ],
  };
  const graph = departmentOverviewGraph(group);
  const coord = graph.edges.filter((e) => e.kind === 'resource');
  assert.deepEqual(
    coord.map((e) => [e.from, e.to, e.label]),
    [
      ['dept-head', 'dept-quant', 'dispatches'],
      ['dept-quant', 'dept-head', 'reports'],
      ['dept-critic', 'dept-head', 'advises'],
      ['dept-critic', 'dept-quant', 'advises'],
    ],
  );
});

test('resolveAgentDef expands a template instance into substituted steps', () => {
  const { resolveAgentDef } = AGS.domain.graph;
  const templates = [{
    id: 'researcher', parsed: true, model: 'qwen3.5:9b-mlx',
    skills: ['question-scoping'], memory: { backend: 'memory', threadId: 'researcher-{{expertise:slug}}' },
    files: [{ path: 'data/agents/{{expertise:slug}}/notes.md', purpose: 'write' }],
    steps: [
      { title: 'Pop queue', system: 'Work the {{expertise}} queue.', tools: [], maxIterations: 1 },
      { title: 'Fetch', system: 'Fetch {{expertise}} evidence.', tools: ['web_search'], skills: ['quoted-notes'], maxIterations: 6 },
    ],
  }];
  const resolved = resolveAgentDef({
    id: 'tax-researcher', name: 'Tax Researcher', template: 'researcher',
    params: { expertise: 'tax-loss harvesting' },
  }, templates);
  assert.equal(resolved.steps.length, 2);
  assert.equal(resolved.steps[1].system, 'Fetch tax-loss harvesting evidence.');
  assert.deepEqual(resolved.steps[1].tools, ['web_search']);
  assert.deepEqual(resolved.steps[1].skills, ['quoted-notes']);
  assert.equal(resolved.memory.threadId, 'researcher-tax-loss-harvesting');
  assert.deepEqual(resolved.files, [{ path: 'data/agents/tax-loss-harvesting/notes.md', purpose: 'write' }]);
  assert.equal(resolved.steps[0].maxIterations, undefined);
  /* Unknown template and flat definitions fall back to a single step. */
  assert.equal(resolveAgentDef({ id: 'x', name: 'X', template: 'missing', params: {} }, templates).steps.length, 1);
  assert.equal(resolveAgentDef({ id: 'y', name: 'Y', system: 'hi', tools: ['python'] }, []).steps[0].tools.join(), 'python');
});

test('agentGraphFromDef builds flow plus attached tools, memory and files', () => {
  const templates = [{
    id: 'critic', parsed: true, model: 'qwen3.8:27b-mxfp8',
    memory: { backend: 'memory', threadId: 'critic-{{domain:slug}}' },
    files: [{ path: 'data/agents/{{domain:slug}}/critiques.md', purpose: 'write' }],
    steps: [
      { title: 'Steelman', system: 'Steelman {{domain}}.', tools: [], maxIterations: 1 },
      { title: 'Attack', system: 'Attack {{domain}}.', tools: ['sql_query'], maxIterations: 6 },
    ],
  }];
  const graph = agentGraphFromDef({ id: 'risk-critic', name: 'Risk Critic', template: 'critic', params: { domain: 'portfolio risk' } }, templates);
  assert.equal(graph.nodes.filter((n) => n.type === 'llm').length, 2);
  assert.equal(graph.nodes.filter((n) => n.type === 'llm').some((n) => n.config.agentCard), false, 'steps inside an agent graph stay LLM cards');
  assert.equal(graph.nodes.filter((n) => n.type === 'tool').length, 1);
  assert.equal(graph.nodes.filter((n) => n.type === 'memory').length, 1);
  assert.equal(graph.nodes.filter((n) => n.type === 'file').length, 1);
  const res = graph.edges.filter((e) => e.kind === 'resource');
  assert.deepEqual(res.map((e) => e.label).sort(), ['binding', 'checkpoint', 'tools']);
  assert.equal(graph.edges.filter((e) => e.kind === 'flow').length, 3);
  const mem = graph.nodes.find((n) => n.type === 'memory');
  assert.equal(mem.config.threadId, 'critic-portfolio-risk');
  assert.equal(agentGraphFromDef({ id: 'broken', parsed: false }, templates), null);
});

test('departmentOverviewGraph returns null when nothing is readable', () => {
  assert.equal(departmentOverviewGraph(null), null);
  assert.equal(departmentOverviewGraph({ id: 'x', label: 'X', agents: [] }), null);
  assert.equal(departmentOverviewGraph({ id: 'x', label: 'X', agents: [{ id: 'bad', parsed: false }] }), null);
});

test('department slugs normalize case, spacing and punctuation', () => {
  assert.equal(departmentSlug(' Research '), 'research');
  assert.equal(departmentSlug('Policy-Watch'), 'policy-watch');
  assert.equal(departmentSlug('  '), '');
  assert.equal(departmentSlug('research ops'), 'research-ops');
  assert.equal(departmentSlug(null), '');
  assert.equal(departmentSlug(42), '');
  assert.equal(departmentLabel('policy-watch'), 'Policy Watch');
  assert.equal(departmentLabel(''), 'Unassigned');
});

test('groupAgentsByDepartment sorts named departments and puts unassigned last', () => {
  const agents = [
    { id: 'q', name: 'Quant', department: 'research' },
    { id: 'x', name: 'No dept' },
    { id: 'a', name: 'Adversarial', department: 'general' },
    { id: 'c', name: 'Critic', department: 'Research' },
    { id: 'bad', parsed: false, error: 'bad json' },
  ];
  const groups = groupAgentsByDepartment(agents);
  assert.deepEqual(
    groups.map((g) => [g.id, g.label, g.unassigned, g.agents.map((a) => a.id)]),
    [
      ['general', 'General', false, ['a']],
      ['research', 'Research', false, ['q', 'c']],
      ['unassigned', 'Unassigned', true, ['x', 'bad']],
    ],
  );
});

test('groupAgentsByDepartment treats blank departments as unassigned and handles empty input', () => {
  assert.deepEqual(groupAgentsByDepartment([]), []);
  assert.deepEqual(groupAgentsByDepartment(null), []);
  const groups = groupAgentsByDepartment([
    { id: 'a', department: '  ' },
    { id: 'b', department: null },
    { id: 'c', department: 42 },
    null,
    'not an object',
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].id, 'unassigned');
  assert.equal(groups[0].label, 'Unassigned');
  assert.deepEqual(groups[0].agents.map((a) => a.id), ['a', 'b', 'c']);
});
