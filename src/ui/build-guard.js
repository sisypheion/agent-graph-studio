/* Detect a served tab still running front-end code the server has replaced. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const POLL_MS = 30000;
  let loadedBuild = null;
  let stale = false;
  let timer = null;
  let bound = false;
  let inFlight = false;

  function setStale(next) {
    stale = !!next;
    const el = document.getElementById('stale-build-banner');
    if (el) el.hidden = !stale;
  }

  function isStale() {
    return stale;
  }

  function pageBuild() {
    const meta = document.querySelector('meta[name="ags-build"]');
    const value = meta ? String(meta.getAttribute('content') || '') : '';
    return value || null;
  }

  async function check() {
    if (!AGS.core.http.isServedOrigin() || inFlight) return stale;
    inFlight = true;
    try {
      const data = await AGS.core.http.fetchJson('/api/build');
      const current = data && typeof data.build === 'string' ? data.build : '';
      if (!current) return stale;
      if (!loadedBuild) { loadedBuild = current; return stale; }
      if (current !== loadedBuild) setStale(true);
    } catch {
      /* Server restarting or unreachable: keep state; the next check retries. */
    } finally {
      inFlight = false;
    }
    return stale;
  }

  function reload() {
    if (typeof location !== 'undefined' && typeof location.reload === 'function') location.reload();
  }

  function bind() {
    if (bound) return;
    bound = true;
    loadedBuild = pageBuild();
    const btn = document.getElementById('stale-reload');
    if (btn) btn.addEventListener('click', reload);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('focus', () => { check(); });
    }
    timer = setInterval(() => { if (!document.hidden) check(); }, POLL_MS);
  }

  function stop() {
    clearInterval(timer);
    timer = null;
    bound = false;
    inFlight = false;
    loadedBuild = null;
    setStale(false);
  }

  AGS.ui.buildGuard = { bind, stop, check, isStale, reload };
})(globalThis.AGS = globalThis.AGS || {});
