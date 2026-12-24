import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

const AGS = loadStudio(sourceFilesForLayers(['core', 'domain']));

async function withLocation(location, fn) {
  const previousLocation = globalThis.location;
  globalThis.location = location;
  try {
    return await fn();
  } finally {
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
}

async function withFetch(impl, fn) {
  const previousFetch = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
}

test('hosted pages skip the local model catalog and use the hosted preview', async () => {
  let calls = 0;
  const result = await withLocation({ protocol: 'https:', hostname: 'sisypheion.dev' }, () =>
    withFetch(async () => { calls += 1; return { ok: true, status: 200, text: async () => '{"models":[]}' }; }, () =>
      AGS.domain.models.refreshLocalModels()));
  assert.equal(calls, 0);
  assert.equal(result.hosted, true);
  assert.equal(result.error, null);
  assert.deepEqual(result.models, []);
});

test('file pages still report that the model catalog needs one serve.py session', async () => {
  const result = await withLocation({ protocol: 'file:' }, () =>
    withFetch(async () => { throw new Error('no HTTP request expected'); }, () =>
      AGS.domain.models.refreshLocalModels()));
  assert.equal(result.error, 'the model catalog needs one serve.py session');
  assert.equal(result.hosted, undefined);
});

test('loopback serve pages still fetch the installed model catalog', async () => {
  const models = [{ name: 'qwen3.5:9b-mlx', capabilities: ['completion'] }];
  const result = await withLocation({ protocol: 'http:', hostname: '127.0.0.1' }, () =>
    withFetch(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ models }) }), () =>
      AGS.domain.models.refreshLocalModels()));
  assert.equal(result.hosted, undefined);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.models, models);
});
