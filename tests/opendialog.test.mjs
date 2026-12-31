// Open-dialog safety: the Replace path's pre-snapshot (library.snapshotCurrent).
// Dialog DOM behavior itself is verified in-browser (plan step 8 acceptance).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

function boot() {
  // library.js reads AGS.ui.console at module load: stub the DOM surface first,
  // then load core + domain + ui + library in index.html order.
  globalThis.document = { getElementById: () => null };
  globalThis.location = { protocol: 'file:' };
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  const AGS = loadStudio([...sourceFilesForLayers(['core', 'domain', 'engine', 'ui']), 'src/features/library.js']);
  // main.js does this wiring in the browser; tests load layers only.
  AGS.domain.graph.configure({ getState: () => AGS.core.store.state });
  return { AGS, storage };
}

test('snapshotCurrent writes the current graph as a same-name entry', () => {
  const { AGS, storage } = boot();
  AGS.core.store.state.name = 'replace-safety';
  AGS.core.store.state.nodes = [{ id: 'n1', type: 'llm', label: 'LLM' }];
  const seen = [];
  globalThis.confirm = () => { seen.push('confirm'); return true; };

  const entry = AGS.features.library.snapshotCurrent();

  assert.equal(seen.length, 0, 'a safety snapshot must never prompt');
  assert.equal(entry.name, 'replace-safety');
  const raw = JSON.parse(storage.get('agent-graph-studio:library:v1'));
  assert.equal(raw.length, 1);
  assert.equal(raw[0].snapshot.name, 'replace-safety');
  assert.equal(raw[0].snapshot.nodes.length, 1);
});

test('snapshotCurrent upserts the same name instead of duplicating', () => {
  const { AGS, storage } = boot();
  AGS.core.store.state.name = 'replace-safety';
  AGS.features.library.snapshotCurrent();
  AGS.core.store.state.nodes = [{ id: 'n1', type: 'llm', label: 'LLM' }, { id: 'n2', type: 'llm', label: 'LLM2' }];
  const entry = AGS.features.library.snapshotCurrent();
  const raw = JSON.parse(storage.get('agent-graph-studio:library:v1'));
  assert.equal(raw.length, 1, 'same-name snapshot replaces in place');
  assert.equal(entry.id, raw[0].id);
  assert.equal(raw[0].snapshot.nodes.length, 2);
});

// path guard: every wired dialog element id must exist in index.html, checked
// in the file that actually binds it (chrome.js -> open dialog; served-graph.js
// -> download-modal save-back row).
test('wired open-dialog and save-back element ids exist in index.html', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const html = readFileSync(path.join(root, 'index.html'), 'utf8');
  const expectations = [
    ['src/ui/chrome.js', ['open-modal', 'open-as-new', 'open-replace', 'open-cancel', 'open-modal-note']],
    ['src/features/served-graph.js', ['modal-save-back']],
  ];
  for (const [relFile, ids] of expectations) {
    const source = readFileSync(path.join(root, relFile), 'utf8');
    for (const id of ids) {
      assert.match(source, new RegExp(`'(${id})'`), `${id} should be wired in ${relFile}`);
      assert.match(html, new RegExp(`id="${id}"`), `${id} should exist in index.html`);
    }
  }
});
