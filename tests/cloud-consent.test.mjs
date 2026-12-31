import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { loadStudio, ROOT } from './load-studio.mjs';

const AGS = loadStudio();
const keys = AGS.domain.cloudkeys;
const cloud = AGS.domain.cloudmodels;
const consent = AGS.features.cloudConsent;

function makeStore(seed = {}) {
  /* Proxy-backed so Object.keys(storage) yields the entries, like a real
     storage: clearAll() and providers() enumerate keys that way. */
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

function restoreStores(prevLs, prevSs) {
  if (prevLs) Object.defineProperty(globalThis, 'localStorage', prevLs);
  else delete globalThis.localStorage;
  if (prevSs) Object.defineProperty(globalThis, 'sessionStorage', prevSs);
  else delete globalThis.sessionStorage;
}

/* Async-aware: the restore must happen after fn's promise settles, not when
   fn returns it — otherwise every continuation after the first await runs
   with storage already torn down (which is exactly how a refusal test can
   re-enter the seam unstubbed and reach the real network). */
function withStores(ls, ss, fn) {
  const prevLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const prevSs = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  if (ls) Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: ls });
  else delete globalThis.localStorage;
  if (ss) Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: ss });
  else delete globalThis.sessionStorage;
  return (async () => {
    try {
      return await fn();
    } finally {
      restoreStores(prevLs, prevSs);
    }
  })();
}

/* File-level network firewall: only loopback and the mock provider may ever
   be fetched from this suite. A refusal test whose continuation re-enters
   the seam must fail local and fast, never knock on the provider. */
const realFetch = globalThis.fetch;
globalThis.fetch = (url, opts) => {
  const s = String(url && (url.url ?? url));
  if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])([:/]|$)/.test(s)) return realFetch(url, opts);
  return Promise.reject(new Error(`test firewall: non-loopback fetch refused (${s})`));
};


/* A canned completion in the provider's own response shape. The seam maps
   choices[0].message onto the local bridge contract, so tools keep working. */
const OPENAI_REPLIES = (content, callsJson) => ({
  ok: true, status: 200,
  json: async () => ({
    choices: [{
      message: {
        content,
        tool_calls: callsJson ? [{ function: { name: 'add_node', arguments: callsJson } }] : undefined,
      },
    }],
  }),
});

test('the seam fails closed: unknown provider, unwired provider, missing consent, missing key', async () => {
  await assert.rejects(() => cloud.fetchCloud('cloud:nope-x/m', {}), /unknown/);
  await assert.rejects(() => cloud.fetchCloud('cloud:ollama-cloud/m', {}), /no browser CORS/);
  await assert.rejects(() => cloud.fetchCloud('cloud:openai/m', {}), /Connect models/);
  await withStores(makeStore({ 'ags.cloud.openai.consent': '1' }), makeStore(), async () => {
    await assert.rejects(() => cloud.fetchCloud('cloud:openai/m', {}), /no OpenAI key stored/);
  });
});

test('consent plus key lets the call proceed, with the Authorization header from the adapter', async () => {
  await withStores(makeStore(), makeStore(), async () => {
    keys.set('openai', 'test-key-fake-ok', { remember: true });
    keys.consent('openai', true);
    const seen = {};
    const res = await cloud.fetchCloud('cloud:openai/gpt-4o-mini', {
      messages: [{ role: 'user', content: 'hello' }],
    }, { fetchImpl: async (url, opts) => {
      seen.url = url;
      seen.headers = opts.headers;
      seen.body = JSON.parse(opts.body);
      return OPENAI_REPLIES('hey', '{"type":"llm"}');
    } });
    assert.equal(seen.url, 'https://api.openai.com/v1/chat/completions');
    assert.equal(seen.headers.Authorization, 'Bearer test-key-fake-ok');
    assert.equal(seen.body.model, 'gpt-4o-mini');
    assert.equal(seen.body.messages[0].content, 'hello');
    /* openai choices mapped onto the local bridge message contract */
    assert.equal(res.message.content, 'hey');
    assert.equal(res.message.tool_calls[0].function.name, 'add_node');
    /* the local audit trail advanced */
    assert.equal(keys.calls('openai'), 1);
  });
});

test('revoking consent closes the next call and the refusal names the dialog', async () => {
  await withStores(makeStore(), makeStore(), async () => {
    keys.set('openrouter', 'test-key-fake-two', { remember: true });
    keys.consent('openrouter', true);
    keys.disconnect('openrouter');
    await assert.rejects(() => cloud.fetchCloud('cloud:openrouter/openrouter/auto', {}), /Connect models/);
    assert.equal(keys.has('openrouter'), false, 'disconnect must clear the key too');
    assert.equal(keys.hasConsent('openrouter'), false);
  });
});

test('clearAll leaves the seam refused for every provider', async () => {
  await withStores(makeStore(), makeStore(), async () => {
    keys.set('openai', 'test-key-fake-three', { remember: true });
    keys.consent('openai', true);
    keys.clearAll();
    await assert.rejects(() => cloud.fetchCloud('cloud:openai/gpt-4o-mini', {}), /Connect models/);
  });
});

test('a non-https custom endpoint is refused; loopback http is allowed', async () => {
  await withStores(makeStore(), makeStore(), async () => {
    keys.set('custom', 'test-key-fake-four', { remember: true });
    keys.consent('custom', true);
    keys.saveModelNames('custom', ['m-one']);
    assert.equal(cloud.saveBaseUrl('custom', 'http://evil.example/v1'), false, 'plain https-off host refused at save time');
    await assert.rejects(() => cloud.fetchCloud('cloud:custom/m-one', {}), /HTTPS endpoint/);
    assert.equal(cloud.saveBaseUrl('custom', 'http://127.0.0.1:9911/v1'), true, 'loopback http allowed');
    const seen = {};
    await cloud.fetchCloud('cloud:custom/m-one', { messages: [] }, {
      fetchImpl: async (url, opts) => {
        seen.url = url; seen.headers = opts.headers;
        return OPENAI_REPLIES('ok', null);
      },
    });
    assert.equal(seen.url, 'http://127.0.0.1:9911/v1/chat/completions');
  });
});

test('the picker exposes cloud options only for connected providers, and the manage affordance always', async () => {
  await withStores(makeStore(), makeStore(), () => {
    assert.deepEqual(consent.pickerOptions(), ['<option value="cloud-manage">Connect cloud models…</option>']);
    keys.set('openrouter', 'test-key-fake-five', { remember: true });
    keys.consent('openrouter', true);
    const opts = consent.pickerOptions();
    assert.equal(opts.filter((o) => o.includes('value="cloud:openrouter/openrouter/auto"')).length, 1);
    assert.ok(opts.some((o) => o.includes('Manage cloud models…')));
    assert.ok(!opts.some((o) => o.includes('value="cloud:openai/')), 'unconsented provider must not appear');
    /* a consented custom provider with no base URL / model names offers nothing selectable */
    keys.set('custom', 'test-key-fake-six', { remember: true });
    keys.consent('custom', true);
    assert.ok(!consent.pickerOptions().some((o) => o.includes('value="cloud:custom/')), 'no base URL means no cloud option');
  });
});

test('a hosted page renders no cloud affordance at all (source pin on the picker branch order)', () => {
  const src = readFileSync(path.join(ROOT, 'src/features/copilot/drawer.js'), 'utf8');
  const hostedBranch = src.indexOf("if (!AGS.core.http.isLocalServe()) {");
  const hostedCopy = src.indexOf("hosted preview uses offline rules");
  const cloudCall = src.indexOf('cloudConsent.pickerOptions()');
  assert.ok(hostedBranch >= 0 && hostedCopy > hostedBranch, 'hosted branch must short-circuit before cloud rows');
  assert.ok(cloudCall > hostedCopy, 'cloud picker rows must only be reachable after the served-state branch');
});



class MockLog {
  constructor() { this.requests = []; }
}
function startMockProvider() {
  return new Promise((resolve) => {
    const log = new MockLog();
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        log.requests.push({
          url: req.url,
          auth: req.headers.authorization || null,
          xtitle: req.headers['x-title'] || null,
          ct: req.headers['content-type'] || null,
          body: body || null,
        });
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'authorization, content-type, x-title',
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
        });
        res.end(JSON.stringify({
          choices: [{
            message: {
              content: '',
              tool_calls: [{ function: { name: 'add_node', arguments: '{"type":"llm","title":"Tag"}' } }],
            },
          }],
        }));
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, log, port: server.address().port }));
  });
}

test('integration: a canned loopback provider answers the real planner through the gate', async () => {
  const { server, log, port } = await startMockProvider();
  const state = AGS.core.store.state;
  const seed = AGS.domain.graph.seedGraph();
  Object.assign(state, {
    name: seed.name,
    nodes: seed.nodes,
    edges: seed.edges,
    schema: seed.schema,
    breakpoints: new Set(),
    selection: { kind: null, id: null },
    nodeStatus: {},
    edgeStatus: {},
    nodeOutput: {},
    chat: [],
    running: false,
  });
  AGS.domain.graph.configure({ getState: () => state });

  try {
    await withStores(makeStore(), makeStore(), async () => {
      keys.set('custom', 'test-key-cors-mock', { remember: false });
      keys.consent('custom', true);
      keys.saveModelNames('custom', ['canned-model']);
      assert.equal(cloud.saveBaseUrl('custom', `http://127.0.0.1:${port}/v1`), true);

      /* A recording wrapper fails any fetch that is not the mock provider, so
         a stray local-bridge request turns into a test failure. */
      const nonCloud = [];
      const recordingFetch = (url, opts) => {
        if (!String(url).includes(`127.0.0.1:${port}`)) {
          nonCloud.push(String(url));
          return Promise.reject(new Error(`unexpected fetch: ${url}`));
        }
        return globalThis.fetch(url, opts);
      };
      const plan = await AGS.features.copilot.plannerModel.requestModelPlan(
        'add one llm node tagged Tag',
        'cloud:custom/canned-model',
        [],
        recordingFetch,
      );
      assert.equal(nonCloud.length, 0, 'the studio service must never be fetched for a cloud plan');
      assert.equal(plan.calls.length, 1);
      assert.equal(plan.calls[0].tool, 'add_node');
      assert.equal(plan.calls[0].args.type, 'llm');
      assert.equal(plan.calls[0].args.title, 'Tag');

      assert.equal(log.requests.length, 1, 'exactly one provider POST');
      const req = log.requests[0];
      assert.equal(req.auth, 'Bearer test-key-cors-mock', 'the provider receives the key from the adapter');
      assert.ok(req.url.endsWith('/v1/chat/completions'), `mock saw ${req.url}`);
      assert.ok(JSON.parse(req.body).tools.map((t) => t.function.name).includes('add_node'), 'copilot tool specs travel to the cloud call');
      console.error('PREASSERT sameMap?', globalThis.localStorage.map === globalThis.__mapRef, 'keys', JSON.stringify([...globalThis.localStorage.map.keys()]));
      assert.equal(keys.calls('custom'), 1, 'the local call counter advanced');

      /* The gate is re-checked on every call, not just the first. */
      keys.disconnect('custom');
      await assert.rejects(() => AGS.features.copilot.plannerModel.requestModelPlan(
        'again', 'cloud:custom/canned-model', [], recordingFetch,
      ), /Connect models/);
    });
  } finally {
    server.close();
  }
});

test('a saved graph carrying an unknown cloud name remaps to a local tag with a receipt', async () => {
  /* Seed the local catalog the way a served page does, then run the migrator
     against a graph that references a cloud model no provider here offers. */
  const prevLoc = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const prevFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { protocol: 'http:', hostname: '127.0.0.1' } });
  Object.defineProperty(globalThis, 'fetch', { configurable: true, value: async () => ({
    ok: true, status: 200,
    text: async () => JSON.stringify({ models: [{ name: 'qwen3.5:9b-mlx', capabilities: ['completion'] }] }),
  }) });
  try {
    await AGS.domain.models.refreshLocalModels();
    const config = { model: 'cloud:gone-provider/gpt-nope', title: 'Draft' };
    const remaps = [];
    AGS.domain.models.migrateNodeModel('llm', config, remaps);
    assert.equal(config.model, 'qwen3.5:9b-mlx');
    assert.equal(remaps.length, 1);
    assert.equal(remaps[0].from, 'cloud:gone-provider/gpt-nope');
    assert.equal(remaps[0].to, 'qwen3.5:9b-mlx');
  } finally {
    if (prevLoc) Object.defineProperty(globalThis, 'location', prevLoc);
    else delete globalThis.location;
    if (prevFetch) Object.defineProperty(globalThis, 'fetch', prevFetch);
    else delete globalThis.fetch;
  }
});
