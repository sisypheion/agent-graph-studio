/* Cloud key storage adapter: the ONLY code in the app that touches key material.
   Keys live in the user's browser storage (localStorage when remembered,
   sessionStorage when not); serve.py never sees, stores or logs a credential.
   The UI is write-only: it may ask has(), never render get(). */
(function (AGS) {
  'use strict';
  AGS.domain = AGS.domain || {};

  const PREFIX = 'ags.cloud.';

  function slug(provider) {
    const s = String(provider || '').toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(s)) throw new Error(`invalid cloud provider id: ${String(provider)}`);
    return s;
  }

  function localStore() {
    try { return globalThis.localStorage || null; } catch { return null; }
  }

  function sessionStore() {
    try { return globalThis.sessionStorage || null; } catch { return null; }
  }

  function keyName(provider) { return `${PREFIX}${slug(provider)}.key`; }
  function consentName(provider) { return `${PREFIX}${slug(provider)}.consent`; }
  function rememberName(provider) { return `${PREFIX}${slug(provider)}.remember`; }
  function callsName(provider) { return `${PREFIX}${slug(provider)}.calls`; }
  function modelsName(provider) { return `${PREFIX}${slug(provider)}.models`; }

  /* Write the key into exactly the storage tier the user chose. Returns true
     when a tier accepted it, false when no storage is available. */
  function set(provider, key, { remember = true } = {}) {
    /* Validate the id loudly: the name helpers run inside try/catch blocks
       below, and a swallowed slug error would read as "storage refused". */
    slug(provider);
    const value = String(key == null ? '' : key);
    if (!value) {
      clear(provider);
      return true;
    }
    if (remember) {
      const ls = localStore();
      if (!ls) return false;
      try {
        ls.setItem(keyName(provider), value);
        ls.setItem(rememberName(provider), '1');
        const ss = sessionStore();
        if (ss) ss.removeItem(keyName(provider));
        return true;
      } catch { return false; }
    }
    const ss = sessionStore();
    if (!ss) return false;
    try {
      ss.setItem(keyName(provider), value);
      const ls = localStore();
      if (ls) {
        ls.removeItem(keyName(provider));
        ls.setItem(rememberName(provider), '0');
      }
      return true;
    } catch { return false; }
  }

  /* Read for the call path only: localStorage first (survives a reload), then
     the session tier. Callers must treat the value as secret and never log it. */
  function get(provider) {
    slug(provider);
    const ls = localStore();
    if (ls) {
      try { const v = ls.getItem(keyName(provider)); if (v) return v; } catch { /* fall through */ }
    }
    const ss = sessionStore();
    if (ss) {
      try { return ss.getItem(keyName(provider)); } catch { return null; }
    }
    return null;
  }

  function has(provider) { return !!get(provider); }

  function clear(provider) {
    slug(provider);
    for (const store of [localStore(), sessionStore()]) {
      if (!store) continue;
      try { store.removeItem(keyName(provider)); } catch { /* best effort */ }
    }
  }

  /* Consent is not a secret: it persists in localStorage so a reload keeps the
     user's choice, independently of where their key was stored. */
  function consent(provider, value) {
    slug(provider);
    const ls = localStore();
    if (!ls) return false;
    try {
      if (value === null) ls.removeItem(consentName(provider));
      else ls.setItem(consentName(provider), value ? '1' : '0');
      return true;
    } catch { return false; }
  }

  function hasConsent(provider) {
    slug(provider);
    const ls = localStore();
    if (!ls) return false;
    try { return ls.getItem(consentName(provider)) === '1'; } catch { return false; }
  }

  function rememberFlag(provider) {
    slug(provider);
    const ls = localStore();
    if (!ls) return true;
    try { return ls.getItem(rememberName(provider)) !== '0'; } catch { return true; }
  }

  /* Local-only audit trail: per-provider call count, browser lifetime. */
  function calls(provider) {
    slug(provider);
    const ls = localStore();
    if (!ls) return 0;
    try { const n = parseInt(ls.getItem(callsName(provider)) || '0', 10); return Number.isFinite(n) && n > 0 ? n : 0; } catch { return 0; }
  }

  function bumpCalls(provider) {
    slug(provider);
    const ls = localStore();
    if (!ls) return;
    try { ls.setItem(callsName(provider), String(calls(provider) + 1)); } catch { /* best effort */ }
  }

  function resetCalls(provider) {
    slug(provider);
    const ls = localStore();
    if (!ls) return;
    try { ls.removeItem(callsName(provider)); } catch { /* best effort */ }
  }

  /* Provider-added model names (not secret; user-curated, no discovery). */
  function saveModelNames(provider, names) {
    slug(provider);
    const ls = localStore();
    if (!ls) return false;
    try {
      ls.setItem(modelsName(provider), JSON.stringify((names || []).map((n) => String(n || '').trim()).filter(Boolean)));
      return true;
    } catch { return false; }
  }

  function modelNames(provider) {
    slug(provider);
    const ls = localStore();
    if (!ls) return [];
    try {
      const arr = JSON.parse(ls.getItem(modelsName(provider)) || '[]');
      return Array.isArray(arr) ? arr.filter((n) => typeof n === 'string' && n) : [];
    } catch { return []; }
  }

  function disconnect(provider) {
    slug(provider);
    clear(provider);
    consent(provider, false);
  }

  /* Remove every trace of cloud state from this browser. Used by the consent
     dialog's "Disconnect everything" action. */
  function clearAll() {
    for (const store of [localStore(), sessionStore()]) {
      if (!store) continue;
      let names = [];
      try { names = Object.keys(store); } catch { continue; }
      for (const name of names) {
        if (!String(name).startsWith(PREFIX)) continue;
        try { store.removeItem(name); } catch { /* best effort */ }
      }
    }
  }

  /* Provider ids that hold any state at all (diagnostics, tests). */
  function providers() {
    const seen = new Set();
    for (const store of [localStore(), sessionStore()]) {
      if (!store) continue;
      let names = [];
      try { names = Object.keys(store); } catch { continue; }
      for (const name of names) {
        if (!String(name).startsWith(PREFIX)) continue;
        const parts = String(name).slice(PREFIX.length).split('.');
        if (parts.length === 2) seen.add(parts[0]);
      }
    }
    return [...seen].sort();
  }

  AGS.domain.cloudkeys = {
    PREFIX,
    set, get, has, clear, clearAll,
    consent, hasConsent, rememberFlag,
    calls, bumpCalls, resetCalls,
    saveModelNames, modelNames,
    disconnect, providers,
  };
})(globalThis.AGS = globalThis.AGS || {});
