import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadStudio, sourceFilesForLayers, ROOT } from './load-studio.mjs';

const memorySource = readFileSync(path.join(ROOT, 'src/features/memory.js'), 'utf8');

test('memory panel never mirrors vault values into browser storage', async () => {
  assert.doesNotMatch(memorySource, /localStorage|sessionStorage|indexedDB/);
  assert.doesNotMatch(memorySource, /https?:\/\//);

  const AGS = loadStudio([
    ...sourceFilesForLayers(['core', 'domain', 'engine', 'ui']),
    'src/features/memory.js',
  ]);
  const touched = [];
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const originalStorage = Object.fromEntries(
    ['localStorage', 'sessionStorage'].map((name) => [
      name,
      Object.getOwnPropertyDescriptor(globalThis, name),
    ]),
  );
  globalThis.document = { getElementById: () => null };
  globalThis.location = { protocol: 'file:' };
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get() {
        touched.push(name);
        throw new Error(`${name} must not be read in file:// memory mode`);
      },
    });
  }
  try {
    await AGS.features.memory.saveRemembered([
      { kind: 'allergy', key: 'health.allergies', value: 'penicillin', source: 'question_answer' },
    ]);
    await AGS.features.memory.refresh();
  } finally {
    for (const name of ['localStorage', 'sessionStorage']) {
      if (originalStorage[name]) Object.defineProperty(globalThis, name, originalStorage[name]);
      else delete globalThis[name];
    }
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
    if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation);
    else delete globalThis.location;
  }
  assert.deepEqual(touched, []);
});

test('memory panel never contacts a hosted https origin with memory values', async () => {
  assert.doesNotMatch(memorySource, /isServedOrigin/);
  const AGS = loadStudio([
    ...sourceFilesForLayers(['core', 'domain', 'engine', 'ui']),
    'src/features/memory.js',
  ]);
  const calls = [];
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const originalFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  globalThis.document = { getElementById: () => null };
  globalThis.location = { protocol: 'https:', hostname: 'sisypheion.dev' };
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', body: options.body || '' });
    return { ok: true, text: async () => JSON.stringify({ items: [], path: '/tmp/vault.json' }) };
  };
  try {
    await AGS.features.memory.saveRemembered([
      { kind: 'allergy', key: 'health.allergies', value: 'penicillin', source: 'question_answer' },
    ]);
    await AGS.features.memory.refresh();
  } finally {
    if (originalFetch) Object.defineProperty(globalThis, 'fetch', originalFetch);
    else delete globalThis.fetch;
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
    if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation);
    else delete globalThis.location;
  }
  assert.deepEqual(calls, []);
});

test('memory panel calls /api/memory only on a loopback serve origin', async () => {
  const AGS = loadStudio([
    ...sourceFilesForLayers(['core', 'domain', 'engine', 'ui']),
    'src/features/memory.js',
  ]);
  const calls = [];
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const originalFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  globalThis.document = { getElementById: () => null };
  globalThis.location = { protocol: 'http:', hostname: '127.0.0.1' };
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', body: options.body || '' });
    if (url === '/api/memory') {
      return { ok: true, text: async () => JSON.stringify({ items: [], path: '/tmp/vault.json' }) };
    }
    return { ok: true, text: async () => JSON.stringify({ item: { id: 'mem_000000000000' } }) };
  };
  try {
    await AGS.features.memory.refresh();
    await AGS.features.memory.saveRemembered([
      { kind: 'allergy', key: 'health.allergies', value: 'penicillin', source: 'question_answer' },
    ]);
  } finally {
    if (originalFetch) Object.defineProperty(globalThis, 'fetch', originalFetch);
    else delete globalThis.fetch;
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
    if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation);
    else delete globalThis.location;
  }
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, '/api/memory');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[1].url, '/api/memory/items');
  assert.equal(calls[1].method, 'POST');
  assert.match(calls[1].body, /health\.allergies/);
});

test('graph autosave persists structure only, never memory or run values', () => {
  const AGS = loadStudio([...sourceFilesForLayers(['core', 'domain', 'engine', 'ui'])]);
  const { store } = AGS.core;
  AGS.domain.graph.configure({ getState: () => store.state });
  store.state.nodeOutput = {
    recall: { recalled: 1, memory_used: ['mem_000000000000'], user_memory: { allergies: 'penicillin' } },
  };
  store.state.chat = [{ role: 'user', content: 'I am allergic to penicillin' }];
  let captured = '';
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { setItem: (_key, value) => { captured = value; } },
  });
  try {
    store.saveState();
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  }
  assert.ok(captured);
  assert.doesNotMatch(captured, /penicillin|user_memory|memory_used|mem_000000000000/);
  const snapshot = JSON.parse(captured);
  assert.deepEqual(Object.keys(snapshot).sort(), ['breakpoints', 'edges', 'name', 'nodes', 'schema']);
  assert.equal('nodeOutput' in snapshot, false);
  assert.equal('chat' in snapshot, false);
});
