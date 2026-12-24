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

test('saved health triage graphs migrate the old 256-token intake limit', () => {
  const old = templates.templateList().find((t) => t.id === 'health-triage').graph();
  old.nodes.find((n) => n.id === 'h_intake').config.maxTokens = 256;
  old.nodes.find((n) => n.id === 'h_draft').config.maxTokens = 700;
  assert.equal(templates.migrateSavedGraph(old), true);
  assert.equal(old.nodes.find((n) => n.id === 'h_intake').config.maxTokens, 1024);
  assert.equal(old.nodes.find((n) => n.id === 'h_draft').config.maxTokens, 700);
  assert.equal(templates.migrateSavedGraph(old), false);
});
