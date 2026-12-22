/* Save-back for served finance graphs: target tracking and the top-bar action. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};

  const { state } = AGS.core.store;
  const { graphJson } = AGS.domain.graph;
  const consoleUi = AGS.ui.console;

  let fx = { refreshSubgraphs() {} };
  function configure(effects = {}) { fx = { ...fx, ...effects }; }

  let servedTarget = null; // name of the served finance design currently open, if any

  function syncButton() {
    const btn = document.getElementById('btn-save-back');
    if (!btn) return;
    btn.hidden = !servedTarget;
    if (servedTarget) {
      btn.title = `Write changes back to served finance graph "${servedTarget}"`;
      btn.setAttribute('aria-label', `Save back to ${servedTarget}`);
    } else {
      btn.title = 'Write changes back to the served finance graph';
      btn.setAttribute('aria-label', 'Save back to served finance graph');
    }
  }

  function setTarget(name) {
    servedTarget = String(name || '').trim() || null;
    syncButton();
  }

  function clearTarget() {
    if (!servedTarget) return;
    servedTarget = null;
    syncButton();
  }

  async function saveToServed() {
    const target = servedTarget;
    if (!target) return;
    if (state.running) {
      consoleUi.toast('Stop the running graph before saving it back', true);
      return;
    }
    if (!confirm(`Save changes back to served finance graph "${target}"? This overwrites the file on disk.`)) return;
    const btn = document.getElementById('btn-save-back');
    if (btn) btn.disabled = true;
    try {
      const graph = JSON.parse(graphJson());
      const res = await fetch(`/components/subgraphs/${encodeURIComponent(target)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ graph }),
      });
      let data = null;
      try { data = await res.json(); } catch { /* non-JSON error body */ }
      if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
      const savedName = String((data && data.name) || graph.name || target);
      setTarget(savedName);
      fx.refreshSubgraphs();
      consoleUi.log(`Saved "${graph.name}" back to served finance graph "${savedName}"`, 'ok');
      consoleUi.toast(`Saved ${graph.name} back to finance`);
    } catch (err) {
      consoleUi.log(`Could not save "${target}" back to finance: ${err.message}`, 'warn');
      consoleUi.toast(`Save back failed: ${err.message}`, true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  let bound = false;
  function bind() {
    if (bound) return;
    bound = true;
    const btn = document.getElementById('btn-save-back');
    if (btn) btn.addEventListener('click', saveToServed);
    syncButton();
  }

  AGS.features.servedGraph = { configure, bind, setTarget, clearTarget };
})(globalThis.AGS = globalThis.AGS || {});
