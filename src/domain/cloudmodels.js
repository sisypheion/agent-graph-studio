/* Cloud model catalog and the one browser-direct fetch seam.
   Catalog rows are static and each carries its CORS matrix status; a provider
   is only wired after its row records a probed outcome. Calls go from the page
   straight to the provider with the key from AGS.domain.cloudkeys — serve.py
   never sees a credential and gains no cloud egress.
   CORS matrix, probed 2026-12-31 (preflight + junk-key POST from browser
   origins, curl host-side preflight from the deploy origin):
     openai      preflight echoes origin (verified for the deploy origin);
                 401 body readable from a browser -> PASS
     openrouter  preflight "*" + broad allow-headers; 401 readable -> PASS
     ollama-cloud OPTIONS 405, no ACAO anywhere; browser fetch refuses -> FAIL
                 (kept as an unwired row so the refusal is recorded, not lost)
     anthropic   preflight lacks allow-origin -> BLOCKED (no row wired) */
(function (AGS) {
  'use strict';
  AGS.domain = AGS.domain || {};

  const keys = AGS.domain.cloudkeys;

  const CATALOG = [
    {
      id: 'openrouter',
      label: 'OpenRouter',
      kind: 'openai',
      endpoint: 'https://openrouter.ai/api/v1/chat/completions',
      defaultModels: ['openrouter/auto'],
      cors: { status: 'pass', probed: '2026-12-31' },
      note: 'Browser-direct verified 2026-12-31: preflight allows Authorization, error body readable from a browser origin.',
    },
    {
      id: 'openai',
      label: 'OpenAI',
      kind: 'openai',
      endpoint: 'https://api.openai.com/v1/chat/completions',
      defaultModels: ['gpt-4o-mini'],
      cors: { status: 'pass', probed: '2026-12-31' },
      note: 'Preflight echoes the deploy origin and the 401 body is browser-readable (verified 2026-12-31 with a probe key).',
    },
    {
      id: 'custom',
      label: 'OpenAI-compatible endpoint',
      kind: 'openai',
      /* The endpoint is the user-declared base URL; see baseUrlFor(). */
      baseUrl: true,
      endpoint: null,
      defaultModels: [],
      cors: { status: 'endpoint', probed: '2026-12-31' },
      note: 'CORS depends on the host you point at. If a call fails with a network error, that host has no browser CORS; probe it before trusting (see the S144 session doc for the probe recipe).',
    },
    {
      id: 'ollama-cloud',
      label: 'Ollama Cloud',
      kind: 'ollama',
      endpoint: 'https://ollama.com/api/chat',
      wired: false,
      defaultModels: [],
      cors: { status: 'fail', probed: '2026-12-31' },
      note: 'Not available from a browser: the endpoint refuses CORS preflights (OPTIONS 405, no allow-origin headers, probed 2026-12-31). It stays unwired until Ollama ships browser CORS.',
    },
  ];

  const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]', '::1'];

  function wiredRows() {
    return CATALOG.filter((row) => row.wired !== false);
  }

  function row(id) {
    return CATALOG.find((r) => r.id === id) || null;
  }

  function isLoopback(url) {
    try { return LOOPBACK_HOSTS.includes(new URL(url).hostname.toLowerCase()); } catch { return false; }
  }

  /* HTTPS only, except loopback hosts the integration tests and a local dev
     proxy may use. Returns the normalized endpoint or null. */
  function httpsOnly(url) {
    const s = String(url || '').trim().replace(/\/+$/, '');
    if (!s) return null;
    if (/^https:\/\//i.test(s)) return s;
    if (/^http:\/\//i.test(s) && isLoopback(s)) return s;
    return null;
  }

  function baseUrlFor(id) {
    const ls = (function () { try { return globalThis.localStorage; } catch { return null; } }());
    if (!ls) return '';
    try { return String(ls.getItem(`${keys.PREFIX}${id}.base`) || ''); } catch { return ''; }
  }

  function saveBaseUrl(id, url) {
    const normalized = httpsOnly(url);
    if (!normalized) return false;
    try { globalThis.localStorage.setItem(`${keys.PREFIX}${id}.base`, normalized); return true; } catch { return false; }
  }

  function endpointFor(rowInstance) {
    if (!rowInstance.baseUrl) return rowInstance.endpoint;
    const base = httpsOnly(baseUrlFor(rowInstance.id));
    if (!base) return null;
    /* Accept a full completions URL or a bare host; a trailing /v1 is not doubled. */
    if (/\/chat\/completions$/.test(base)) return base;
    if (/\/v\d+$/.test(base)) return `${base}/chat/completions`;
    return `${base}/v1/chat/completions`;
  }

  /* The model picker namespace: cloud:<provider>/<model>. */
  function parseCloudModel(name) {
    const s = String(name || '');
    if (!s.startsWith('cloud:')) return null;
    const rest = s.slice('cloud:'.length);
    const slash = rest.indexOf('/');
    if (slash <= 0) return null;
    return { provider: rest.slice(0, slash), model: rest.slice(slash + 1) };
  }

  function cloudModelName(provider, model) {
    return `cloud:${provider}/${model}`;
  }

  function modelsFor(rowInstance) {
    const fromCatalog = (rowInstance.defaultModels || []).filter(Boolean);
    const added = keys.modelNames(rowInstance.id);
    const seen = new Set();
    const out = [];
    for (const m of [...fromCatalog, ...added]) {
      if (seen.has(m)) continue;
      seen.add(m);
      out.push(m);
    }
    return out;
  }

  /* Picker rows: providers that are wired AND connected (consent + key). */
  function connectedRows() {
    return wiredRows().filter((r) => keys.hasConsent(r.id) && keys.has(r.id));
  }

  function connected(provider) {
    /* Callers may pass a provider id ("openrouter") or a full picker value
       ("cloud:provider/model"); only the id names a catalog row. */
    const parsed = /^cloud:/i.test(String(provider)) ? parseCloudModel(provider) : null;
    const id = parsed ? parsed.provider : provider;
    const r = row(id);
    return !!(r && r.wired !== false && keys.hasConsent(id) && keys.has(id));
  }

  function providerErrorMessage(data, fallback) {
    const err = data && data.error;
    if (typeof err === 'string' && err) return err;
    if (err && typeof err === 'object' && err.message) return String(err.message);
    return fallback;
  }

  /* The seam every cloud call goes through. Fails closed: unknown provider,
     no consent record, missing key, and a non-https endpoint all refuse here,
     with copy that names the "Connect models" dialog where the gate lives.
     Returns the provider response normalized to the local bridge contract
     ({ message: { content, tool_calls } }) so callers need no kind branches. */
  async function fetchCloud(modelName, body, { fetchImpl = null, signal = null } = {}) {
    const parsed = parseCloudModel(modelName);
    if (!parsed) throw new Error(`not a cloud model name: ${String(modelName)}`);
    const r = row(parsed.provider);
    if (!r) throw new Error(`cloud provider "${parsed.provider}" is unknown — connect one from the model picker's Connect models dialog`);
    if (r.wired === false) {
      throw new Error(`${r.label} is not available from a browser (${r.cors.status === 'fail' ? 'its endpoint has no browser CORS, probed 2026-12-31' : 'not wired'}) — use another provider from the Connect models dialog`);
    }
    if (!keys.hasConsent(r.id)) {
      throw new Error(`${r.label} is not connected: open the model picker's "Connect models" dialog to consent first (it explains what is sent and where the key is stored)`);
    }
    if (!keys.has(r.id)) {
      throw new Error(`no ${r.label} key stored in this browser — reopen the Connect models dialog to enter it`);
    }
    const endpoint = endpointFor(r);
    if (!endpoint) {
      throw new Error(`${r.label} needs an HTTPS endpoint — set one in the Connect models dialog (no keys are sent to the app's own server either way)`);
    }
    if (r.baseUrl && !httpsOnly(endpoint)) {
      /* httpsOnly accepts loopback http:// for local dev and tests. */
      throw new Error(`${r.label} endpoint must be https:// (loopback http:// is allowed for local dev) — refusing ${endpoint}`);
    }

    keys.bumpCalls(r.id);
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${keys.get(r.id)}` };
    if (r.kind === 'openai') {
      /* OpenRouter asks apps to identify themselves; a plain title is fine. */
      headers['X-Title'] = 'Agent Graph Studio';
    }

    let res;
    try {
      res = await (fetchImpl || globalThis.fetch)(endpoint, {
        method: 'POST',
        headers,
        signal: signal || undefined,
        body: JSON.stringify(r.kind === 'openai'
          ? { model: parsed.model, messages: body.messages || [], tools: body.tools || undefined }
          : { model: parsed.model, messages: body.messages || [], stream: false, options: body.options || undefined, tools: body.tools || undefined }),
      });
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      /* Deliberately generic: never echo headers or URLs that carry key material. */
      const corsHint = r.baseUrl ? ' — if this persists, the endpoint has no browser CORS (see its note in the Connect models dialog)' : '';
      throw new Error(`could not reach ${r.label} (${err && err.message ? err.message : err})${corsHint}`);
    }
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) {
      throw new Error(providerErrorMessage(data, `${r.label} returned HTTP ${res.status}`));
    }
    if (r.kind === 'openai') {
      const choice = Array.isArray(data.choices) ? data.choices[0] : null;
      if (!choice || !choice.message) {
        throw new Error(providerErrorMessage(data, `${r.label} returned no message`));
      }
      return { message: choice.message };
    }
    /* ollama kind: response already carries message: { content, tool_calls? }. */
    if (!data.message) throw new Error(providerErrorMessage(data, `${r.label} returned no message`));
    return data;
  }


  AGS.domain.cloudmodels = {
    CATALOG,
    wiredRows,
    row,
    httpsOnly,
    isLoopback,
    baseUrlFor,
    saveBaseUrl,
    endpointFor,
    parseCloudModel,
    cloudModelName,
    modelsFor,
    connectedRows,
    connected,
    fetchCloud,
  };
})(globalThis.AGS = globalThis.AGS || {});
