/* Core utilities with no app or DOM knowledge. */
(function (AGS) {
  'use strict';

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let uidSeq = 0;
  const uid = (prefix = 'n') => `${prefix}_${(++uidSeq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  AGS.core = AGS.core || {};
  AGS.core.util = { clamp, clone, sleep, uid, esc };
})(globalThis.AGS = globalThis.AGS || {});
