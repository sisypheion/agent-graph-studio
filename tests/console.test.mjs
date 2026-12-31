/* Console panel expand control. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

const AGS = loadStudio(sourceFilesForLayers(['core', 'domain', 'engine', 'ui']));

test('chat-nav sync masks the builder graph-name field while the Production trail is up', () => {
  const prevDoc = globalThis.document;
  const field = { style: {} };
  globalThis.document = {
    getElementById: () => null,
    querySelector: (sel) => (sel === '.graph-field' ? field : null),
  };
  try {
    AGS.ui.chatNav.sync('trails');
    assert.equal(field.style.visibility, 'hidden');
    AGS.ui.chatNav.sync('chat');
    assert.equal(field.style.visibility, '');
    AGS.ui.chatNav.sync('log');
    assert.equal(field.style.visibility, '');
  } finally {
    globalThis.document = prevDoc;
  }
});

test('consoleExpand toggles expanded and clears collapsed', () => {
  const classes = new Set(['collapsed']);
  const attrs = {};
  const button = { title: '', setAttribute: (k, v) => { attrs[k] = v; } };
  const consoleEl = {
    classList: {
      toggle: (name, on) => { if (on) classes.add(name); else classes.delete(name); return classes.has(name); },
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
    },
  };
  globalThis.document = { getElementById: (id) => (id === 'console' ? consoleEl : id === 'btn-console-expand' ? button : null) };
  AGS.ui.console.consoleExpand();
  assert.equal(classes.has('expanded'), true);
  assert.equal(classes.has('collapsed'), false);
  assert.equal(attrs['aria-pressed'], 'true');
  AGS.ui.console.consoleExpand();
  assert.equal(classes.has('expanded'), false);
  assert.equal(attrs['aria-pressed'], 'false');
  classes.add('collapsed');
  classes.add('expanded');
  AGS.ui.console.consoleExpand();
  assert.equal(classes.has('collapsed'), false);
  assert.equal(classes.has('expanded'), true);
});
