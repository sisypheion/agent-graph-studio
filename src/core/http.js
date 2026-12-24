(function (AGS) {
  'use strict';
  AGS.core = AGS.core || {};

  function isFileProtocol() {
    return typeof location !== 'undefined' && location.protocol === 'file:';
  }

  function isServedOrigin() {
    return typeof location !== 'undefined' && !!location && /^https?:$/.test(location.protocol);
  }

  function isLocalServe() {
    if (!isServedOrigin()) return false;
    const host = String(location.hostname || '').toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  }

  async function fetchJson(url, options = {}) {
    const res = await fetch(url, { cache: 'no-store', ...options });
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      throw err;
    }
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
    return data;
  }

  async function fetchText(url, options = {}) {
    const res = await fetch(url, { cache: 'no-store', ...options });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return text;
  }

  AGS.core.http = { isFileProtocol, isServedOrigin, isLocalServe, fetchJson, fetchText };
})(globalThis.AGS = globalThis.AGS || {});
