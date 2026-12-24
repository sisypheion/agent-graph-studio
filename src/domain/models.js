(function (AGS) {
  'use strict';
  AGS.domain = AGS.domain || {};

  /* ---------------- node vocabulary ---------------- */
  /* Node model names resolve to installed local Ollama tags (fetched from serve.py
     /api/models). Arbitrary cloud names are never offered; a saved or imported
     graph carrying one is remapped once, and the console names each swap. */
  const PREFERRED_MODEL = 'qwen3.5:9b-mlx';
  const MODEL_CACHE_KEY = 'agent-graph-studio:models';
  let LOCAL_MODELS = [];
  let LOCAL_MODELS_READY = false;

  const hasCap = (m, cap) => Array.isArray(m.capabilities) && m.capabilities.includes(cap);

  function modelNames(type) {
    if (type === 'decider') {
      return LOCAL_MODELS.filter((m) => hasCap(m, 'decision')).map((m) => m.name);
    }
    return LOCAL_MODELS
      .filter((m) => hasCap(m, 'completion'))
      .map((m) => m.name);
  }

  function defaultLocalModel(type) {
    const wanted = modelNames(type);
    if (wanted.length) return wanted.includes(PREFERRED_MODEL) ? PREFERRED_MODEL : wanted[0];
    const anyChat = modelNames('llm');
    return anyChat[0] || PREFERRED_MODEL;
  }

  function localModelOk(name, type) {
    return !!name && modelNames(type).includes(name);
  }

  function migrateNodeModel(type, config, remaps) {
    if (type !== 'llm') return;
    if (!LOCAL_MODELS_READY || localModelOk(config.model, type)) return;
    const next = defaultLocalModel(type);
    /* Mapping a name onto itself changes nothing; leave it and let the
       validator carry the complaint instead of replays of an empty receipt. */
    if (next === config.model) return;
    if (remaps) remaps.push({ type, title: config.title || AGS.domain.vocabulary.NODE_TYPES[type].label, from: config.model, to: next });
    config.model = next;
  }

  /* The one model reference for the whole app: live from /api/models when the
     bridge answers, mirrored into localStorage so file:// and a bridge outage
     still resolve names and remap stale ones against the last known catalog. */
  function cacheModels(list) {
    /* Only cache a populated list: an empty catalog carries no information
       about the machine and must never clobber a known-good one. */
    if (!Array.isArray(list) || !list.length) return;
    try { localStorage.setItem(MODEL_CACHE_KEY, JSON.stringify(list)); } catch { /* best effort */ }
  }

  function readCachedModels() {
    try {
      const arr = JSON.parse(localStorage.getItem(MODEL_CACHE_KEY) || '[]');
      return Array.isArray(arr) ? arr.filter((m) => m && typeof m.name === 'string' && Array.isArray(m.capabilities)) : [];
    } catch {
      return [];
    }
  }

  async function refreshLocalModels() {
    if (!AGS.core.http.isLocalServe()) {
      LOCAL_MODELS = readCachedModels();
      LOCAL_MODELS_READY = LOCAL_MODELS.length > 0;
      if (AGS.core.http.isServedOrigin()) {
        return { models: LOCAL_MODELS, cached: LOCAL_MODELS_READY, hosted: true, error: null };
      }
      return { models: LOCAL_MODELS, cached: LOCAL_MODELS_READY, error: LOCAL_MODELS_READY ? null : 'the model catalog needs one serve.py session' };
    }
    try {
      const data = await AGS.core.http.fetchJson('/api/models', { cache: 'no-store' });
      const models = Array.isArray(data.models) ? data.models : [];
      if (!models.length) {
        /* A genuinely empty machine (Ollama up, nothing chat-capable installed)
           is distinct from a bridge failure, which now 502s and falls back. */
        LOCAL_MODELS = [];
        LOCAL_MODELS_READY = true;
        return { models: [], cached: false };
      }
      LOCAL_MODELS = models;
      LOCAL_MODELS_READY = true;
      cacheModels(models);
      return { models, cached: false };
    } catch (err) {
      LOCAL_MODELS = readCachedModels();
      LOCAL_MODELS_READY = LOCAL_MODELS.length > 0;
      return {
        models: [],
        cached: LOCAL_MODELS_READY,
        error: (err && err.message ? err.message : 'model bridge unavailable') + (LOCAL_MODELS_READY ? '; using the cached model catalog' : ''),
      };
    }
  }

  function modelOptions(current, type) {
    const names = modelNames(type);
    if (!names.length) return [current];
    return names.includes(current) ? names : [current, ...names];
  }

  /* A decider wants a `decision`-capability model (System One); a chat model
     there would be a wrong neighbor, so the select warns instead of faking it. */
  function decisionModelNote() {
    if (!LOCAL_MODELS_READY) return '<p class="state-note">Open the app through <code>serve.py</code> once; it reads the installed models and the page remembers them afterward.</p>';
    if (modelNames('decider').length) return '';
    return '<p class="state-note">No local decision model; <code>ollama pull nimble</code> adds the one this machine keeps (System One, sub-second).</p>';
  }

  function modelNote() {
    if (LOCAL_MODELS_READY && LOCAL_MODELS.length) return '';
    if (LOCAL_MODELS_READY) {
      return '<p class="state-note">No local chat models found; pull one with <code>ollama pull &lt;name&gt;</code>.</p>';
    }
    return '<p class="state-note">Open the app through <code>serve.py</code> once; it reads the installed models and the page remembers them afterward.</p>';
  }

  AGS.domain.models = {
    PREFERRED_MODEL,
    MODEL_CACHE_KEY,
    hasCap,
    modelNames,
    defaultLocalModel,
    localModelOk,
    migrateNodeModel,
    cacheModels,
    readCachedModels,
    refreshLocalModels,
    modelOptions,
    decisionModelNote,
    modelNote,
    localModels: () => LOCAL_MODELS,
    modelsReady: () => LOCAL_MODELS_READY,
  };
})(globalThis.AGS = globalThis.AGS || {});
