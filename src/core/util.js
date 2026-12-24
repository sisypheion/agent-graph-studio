/* Core utilities with no app or DOM knowledge. */
(function (AGS) {
  'use strict';

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let uidSeq = 0;
  const uid = (prefix = 'n') => `${prefix}_${(++uidSeq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const formatTime = (ts) => {
    if (!ts) return '?';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return String(ts);
    return d.toLocaleString(undefined, {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
  };

  AGS.core = AGS.core || {};
  AGS.core.util = { clamp, clone, sleep, uid, esc, formatTime };
})(globalThis.AGS = globalThis.AGS || {});
