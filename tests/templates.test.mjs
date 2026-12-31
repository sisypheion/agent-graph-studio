import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

const AGS = loadStudio([
  ...sourceFilesForLayers(['core', 'domain', 'engine', 'ui']),
  'src/features/templates.js',
]);
const templates = AGS.features.templates;

test('health triage intake has room for a full structured form', () => {
  const health = templates.templateList().find((t) => t.id === 'health-triage');
  const intake = health.graph().nodes.find((n) => n.id === 'h_intake');
  assert.ok(intake.config.maxTokens >= 1024);
});

test('finance picture template gap-checks money facts before computing', () => {
  const fin = templates.templateList().find((t) => t.id === 'finance-picture');
  assert.ok(fin, 'finance template is registered');
  const graph = fin.graph();
  const gap = graph.nodes.find((n) => n.type === 'gap');
  assert.ok(gap, 'gap node present');
  const kinds = new Set((gap.config.fields || []).map((f) => f.kind));
  for (const kind of ['income', 'asset', 'expense', 'liability', 'goal', 'preference']) {
    assert.ok(kinds.has(kind), `gap pack covers the ${kind} kind`);
  }
  const recall = graph.nodes.find((n) => n.type === 'recall');
  assert.ok((recall.config.keys || []).includes('income.gross'));
  assert.ok(graph.nodes.some((n) => n.type === 'ask'), 'ask pause present');
  assert.ok(graph.nodes.some((n) => n.type === 'human'), 'human interrupts present');
  for (const nodeId of ['f_intake', 'f_draft']) {
    const node = graph.nodes.find((n) => n.id === nodeId);
    assert.ok(node, `${nodeId} present`);
    const file = (node.config.files || [])[0] || {};
    assert.equal(file.path, '$AGS_GROUNDING_FILE');
    assert.equal(file.purpose, 'read');
  }
});

test('saved health triage graphs migrate the old 256-token intake limit', () => {
  const old = templates.templateList().find((t) => t.id === 'health-triage').graph();
  old.nodes.find((n) => n.id === 'h_intake').config.maxTokens = 256;
  old.nodes.find((n) => n.id === 'h_draft').config.maxTokens = 700;
  assert.equal(templates.migrateSavedGraph(old), true);
  assert.equal(old.nodes.find((n) => n.id === 'h_intake').config.maxTokens, 1024);
  assert.equal(old.nodes.find((n) => n.id === 'h_draft').config.maxTokens, 700);
  assert.equal(templates.migrateSavedGraph(old), false);
});
