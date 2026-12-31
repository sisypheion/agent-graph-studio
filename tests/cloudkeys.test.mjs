import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

const AGS = loadStudio(sourceFilesForLayers(['core', 'domain']));
const keys = AGS.domain.cloudkeys;
const cloud = AGS.domain.cloudmodels;
test('connected() reads both a provider id and a full picker value "cloud:provider/model"', () => {
  withStores(makeStore(), makeStore(), () => {
    keys.set('openrouter', 'test-key-persist-check', { remember: true });
    keys.consent('openrouter', true);
    assert.equal(cloud.connected('openrouter'), true, 'provider id form');
    assert.equal(cloud.connected('cloud:openrouter/openrouter/auto'), true, 'full picker value form');
    assert.equal(cloud.connected('cloud:gone-provider/m'), false, 'unknown provider still false');
    keys.consent('openrouter', false);
    assert.equal(cloud.connected('cloud:openrouter/openrouter/auto'), false, 'consent revoked');
  });
});

/* A storage stub with the real contract the adapter may rely on: getItem /
   setItem / removeItem, AND enumerable own keys (real storages answer
   Object.keys with their entries — clearAll() and providers() depend on it). */
function makeStore(seed = {}) {
  const map = new Map(Object.entries(seed));
  return new Proxy({}, {
    get: (target, prop) => {
      if (prop === 'map') return map;
      if (prop === 'getItem') return (k) => (map.has(k) ? map.get(k) : null);
      if (prop === 'setItem') return (k, v) => map.set(k, String(v));
      if (prop === 'removeItem') return (k) => map.delete(k);
      if (prop === 'clear') return () => map.clear();
      return undefined;
    },
    ownKeys: () => [...map.keys()],
    getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
  });
}

/* Sync callbacks only in this file; kept simple, same contract as the
   consents test's async-aware scope. */
function withStores(ls, ss, fn) {
  const prevLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const prevSs = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  if (ls) Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: ls });
  else delete globalThis.localStorage;
  if (ss) Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: ss });
  else delete globalThis.sessionStorage;
  try {
    return fn();
  } finally {
    if (prevLs) Object.defineProperty(globalThis, 'localStorage', prevLs);
    else delete globalThis.localStorage;
    if (prevSs) Object.defineProperty(globalThis, 'sessionStorage', prevSs);
    else delete globalThis.sessionStorage;
  }
}

test('a remembered key is stored exactly once, in localStorage', () => {
  const ls = makeStore();
  const ss = makeStore();
  withStores(ls, ss, () => {
    assert.equal(keys.set('openrouter', 'sk-a-little-fake', { remember: true }), true);
    assert.equal(ls.map.get('ags.cloud.openrouter.key'), 'sk-a-little-fake');
    assert.equal(ls.map.get('ags.cloud.openrouter.remember'), '1');
    assert.equal(ss.map.has('ags.cloud.openrouter.key'), false);
    assert.equal(keys.get('openrouter'), 'sk-a-little-fake');
    assert.equal(keys.has('openrouter'), true);
  });
});

test('an unremembered key lives in sessionStorage only and clears the remembered copy', () => {
  const ls = makeStore({ 'ags.cloud.openrouter.key': 'stale-seed-key' });
  const ss = makeStore();
  withStores(ls, ss, () => {
    assert.equal(keys.set('openrouter', 'visit-only-key', { remember: false }), true);
    assert.equal(ss.map.get('ags.cloud.openrouter.key'), 'visit-only-key');
    assert.equal(ls.map.has('ags.cloud.openrouter.key'), false);
    assert.equal(ls.map.get('ags.cloud.openrouter.remember'), '0');
    assert.equal(keys.get('openrouter'), 'visit-only-key');
  });
});

test('get prefers the remembered tier after a session copy expired', () => {
  const ls = makeStore({ 'ags.cloud.openai.key': 'remembered-key' });
  const ss = makeStore({ 'ags.cloud.openai.key': 'stale-visit-key' });
  withStores(ls, ss, () => assert.equal(keys.get('openai'), 'remembered-key'));
  withStores(null, ss, () => assert.equal(keys.get('openai'), 'stale-visit-key'));
  withStores(null, null, () => assert.equal(keys.get('openai'), null));
});

test('set with an empty key clears; clear removes every tier; has follows', () => {
  const ls = makeStore();
  const ss = makeStore();
  withStores(ls, ss, () => {
    keys.set('custom', 'first-key-cleared', { remember: false });
    assert.equal(keys.has('custom'), true);
    keys.set('custom', '', { remember: true });
    assert.equal(keys.has('custom'), false);
    keys.set('custom', 'another-fake', { remember: true });
    keys.clear('custom');
    assert.equal(keys.has('custom'), false);
    assert.equal(ls.map.has('ags.cloud.custom.key'), false);
    assert.equal(ss.map.has('ags.cloud.custom.key'), false);
  });
});

test('consent is a separate, persistent record checked independently of the key', () => {
  const ls = makeStore();
  withStores(ls, null, () => {
    keys.consent('openai', true);
    assert.equal(keys.hasConsent('openai'), true);
    assert.equal(keys.has('openai'), false);
    keys.consent('openai', false);
    assert.equal(keys.hasConsent('openai'), false);
  });
});

test('clearAll wipes only namespaced state: key, consent, remember, calls, models', () => {
  const ls = makeStore({
    'ags.cloud.openrouter.key': 'clear-me-key',
    'ags.cloud.openrouter.remember': '1',
    'ags.cloud.custom.base': 'https://host.example',
    'ags.cloud.custom.models': '["m1"]',
    'ags.cloud.openai.consent': '1',
    'ags.cloud.openai.calls': '5',
    'unrelated.key': 'keep-me',
  });
  withStores(ls, null, () => {
    keys.clearAll();
    for (const name of ls.map.keys()) {
      assert.ok(!name.startsWith('ags.cloud.'), `expected ${name} to be cleared`);
    }
    assert.equal(ls.map.get('unrelated.key'), 'keep-me');
  });
});

test('disconnect clears key and consent together', () => {
  const ls = makeStore({ 'ags.cloud.openai.key': 'gone-soon', 'ags.cloud.openai.consent': '1' });
  withStores(ls, null, () => {
    keys.disconnect('openai');
    assert.equal(keys.has('openai'), false);
    assert.equal(keys.hasConsent('openai'), false);
  });
});

test('the call counter counts locally and resets to zero, never negative', () => {
  const ls = makeStore();
  withStores(ls, null, () => {
    assert.equal(keys.calls('openrouter'), 0);
    keys.bumpCalls('openrouter');
    keys.bumpCalls('openrouter');
    keys.bumpCalls('openrouter');
    assert.equal(keys.calls('openrouter'), 3);
    keys.resetCalls('openrouter');
    assert.equal(keys.calls('openrouter'), 0);
  });
});

test('model name lists save and round-trip without discovering anything', () => {
  const ls = makeStore();
  withStores(ls, null, () => {
    keys.saveModelNames('custom', ['m-one', '', 'm-two']);
    assert.deepEqual(keys.modelNames('custom'), ['m-one', 'm-two']);
    keys.saveModelNames('custom', []);
    assert.deepEqual(keys.modelNames('custom'), []);
  });
});

test('providers() lists every id holding state; the adapter refuses bad ids', () => {
  const ls = makeStore({ 'ags.cloud.openai.key': 'k-one', 'ags.cloud.custom.calls': '2' });
  withStores(ls, null, () => {
    assert.deepEqual(keys.providers(), ['custom', 'openai']);
    assert.throws(() => keys.set('bad id with spaces', 'x'), /invalid cloud provider/);
  });
});
