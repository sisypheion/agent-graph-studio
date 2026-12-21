(function (AGS) {
  'use strict';
  AGS.core = AGS.core || {};

  function isFileProtocol() {
    return typeof location !== 'undefined' && location.protocol === 'file:';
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

  AGS.core.http = { isFileProtocol, fetchJson, fetchText };
})(globalThis.AGS = globalThis.AGS || {});
