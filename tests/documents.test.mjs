/* Documents tab holds intermediate outputs outside the chat transcript. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

const AGS = loadStudio(sourceFilesForLayers(['core', 'domain', 'engine', 'ui']));
const { state } = AGS.core.store;
const documents = AGS.ui.documents;

const body = { hidden: true, innerHTML: '', addEventListener(type, fn) { body._listener = fn; } };
globalThis.document = {
  getElementById: (id) => (id === 'documents-body' ? body : null),
  querySelectorAll: () => [],
};

test('documents add, render, select and clear without rendering into chat', () => {
  state.consoleTab = 'documents';
  state.documents = [];
  documents.clear();
  assert.match(body.innerHTML, /No documents yet/);

  const first = documents.add({ nodeId: 'draft', title: 'Draft <draft>', text: 'First **output**' });
  const second = documents.add({ nodeId: '', title: '', text: '<script>alert(1)</script>' });
  assert.equal(state.documents.length, 2);
  assert.equal(first.title, 'Draft <draft>');
  assert.equal(second.title, 'Untitled output');
  assert.match(body.innerHTML, /doc-row-title">Draft &lt;draft&gt;<\/span>/);
  assert.match(body.innerHTML, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(body.innerHTML, /<script>/);
  assert.match(body.innerHTML, /doc-row active/);
  assert.equal(documents.select(first.id), true);
  assert.match(body.innerHTML, /doc-title">Draft &lt;draft&gt;/);
  assert.equal(documents.select('missing-doc'), false);

  documents.bind();
  body._listener({
    target: { closest: (sel) => (sel === '.doc-row' ? { dataset: { docId: first.id } } : null) },
  });
  assert.match(body.innerHTML, /doc-title">Draft &lt;draft&gt;/);
  assert.match(body.innerHTML, /First <strong>output<\/strong>/);

  assert.equal(documents.add({ text: '   ' }), null);
  documents.add({ title: 'Third', text: 'Third output' });
  assert.equal(state.documents.length, 3);
  documents.clear();
  assert.equal(state.documents.length, 0);
  assert.match(body.innerHTML, /No documents yet/);
});

test('documents add does not rerender while another console tab is active', () => {
  state.consoleTab = 'log';
  state.documents = [];
  documents.clear();
  const before = body.innerHTML;
  documents.add({ title: 'Background', text: 'Captured while hidden' });
  assert.equal(state.documents.length, 1);
  assert.equal(body.innerHTML, before);
});

test('documents cap session history at eighty entries', () => {
  state.consoleTab = 'log';
  state.documents = [];
  for (let i = 0; i < 85; i++) documents.add({ title: `Doc ${i}`, text: `Body ${i}` });
  assert.equal(state.documents.length, 80);
  assert.equal(state.documents[0].title, 'Doc 5');
  assert.equal(state.documents[79].title, 'Doc 84');
  documents.clear();
});
