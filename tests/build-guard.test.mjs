import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

const AGS = loadStudio(sourceFilesForLayers(['core', 'domain', 'engine', 'ui']));
const guard = AGS.ui.buildGuard;

function installDom(pageBuild) {
  const banner = { hidden: true };
  const button = { listeners: {}, addEventListener(type, fn) { this.listeners[type] = fn; } };
  const meta = pageBuild == null
    ? null
    : { getAttribute: (name) => (name === 'content' ? pageBuild : null) };
  const listeners = {};
  const doc = {
    hidden: false,
    getElementById: (id) => (id === 'stale-build-banner' ? banner : id === 'stale-reload' ? button : null),
    querySelector: (selector) => (selector === 'meta[name="ags-build"]' ? meta : null),
    addEventListener: (type, fn) => { listeners[type] = fn; },
  };
  const win = { addEventListener: (type, fn) => { listeners[`win:${type}`] = fn; } };
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  globalThis.document = doc;
  globalThis.window = win;
  return {
    banner,
    button,
    listeners,
    restore() {
      if (prevDoc === undefined) delete globalThis.document;
      else globalThis.document = prevDoc;
      if (prevWin === undefined) delete globalThis.window;
      else globalThis.window = prevWin;
    },
  };
}

async function withServed(buildRef, fn) {
  const prevFetch = globalThis.fetch;
  const prevLocation = globalThis.location;
  globalThis.location = { protocol: 'http:', hostname: '127.0.0.1', reload() { this.reloaded = true; } };
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ build: buildRef.value }),
  });
  try {
    return await fn();
  } finally {
    guard.stop();
    if (prevFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = prevFetch;
    if (prevLocation === undefined) delete globalThis.location;
    else globalThis.location = prevLocation;
  }
}

test('build guard flags a served tab whose server build changed and reloads on click', async () => {
  const dom = installDom('aaa111');
  const buildRef = { value: 'aaa111' };
  try {
    await withServed(buildRef, async () => {
      guard.bind();
      await guard.check();
      assert.equal(guard.isStale(), false);
      assert.equal(dom.banner.hidden, true);

      buildRef.value = 'bbb222';
      await guard.check();
      assert.equal(guard.isStale(), true);
      assert.equal(dom.banner.hidden, false);

      dom.button.listeners.click();
      assert.equal(globalThis.location.reloaded, true);
    });
  } finally {
    dom.restore();
  }
});

test('build guard stays quiet when the server build matches the loaded page', async () => {
  const dom = installDom('same');
  const buildRef = { value: 'same' };
  try {
    await withServed(buildRef, async () => {
      guard.bind();
      await guard.check();
      await guard.check();
      assert.equal(guard.isStale(), false);
      assert.equal(dom.banner.hidden, true);
    });
  } finally {
    dom.restore();
  }
});

test('build guard does nothing on file:// and captures a missing meta build on first check', async () => {
  const prevFetch = globalThis.fetch;
  const prevLocation = globalThis.location;
  const fileDom = installDom('file-build');
  let fetched = 0;
  globalThis.fetch = async () => { fetched += 1; throw new Error('offline'); };
  globalThis.location = { protocol: 'file:' };
  try {
    guard.bind();
    await guard.check();
    assert.equal(fetched, 0);
    assert.equal(guard.isStale(), false);
  } finally {
    guard.stop();
    fileDom.restore();
    if (prevFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = prevFetch;
    if (prevLocation === undefined) delete globalThis.location;
    else globalThis.location = prevLocation;
  }

  const dom = installDom(null);
  const buildRef = { value: 'late' };
  try {
    await withServed(buildRef, async () => {
      guard.bind();
      await guard.check();
      assert.equal(guard.isStale(), false);
      buildRef.value = 'later';
      await guard.check();
      assert.equal(guard.isStale(), true);
    });
  } finally {
    dom.restore();
  }
});
