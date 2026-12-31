/* Production tab scaffolding: the per-graph file listing and the single
   click router for run / trace / aborted / last-status rows and monitor
   actions (graphs level, store views, deep links). The graphs level, banner
   and store views are monitor.js; the run cards are runviews.js. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};

  const { esc } = AGS.core.util;
  const runviews = () => AGS.features.runviews || {};
  const monitor = () => AGS.features.monitor || {};

  const word = (v) => (v === undefined || v === null || v === '' ? 'unknown' : String(v));
  const badge = (w) => (monitor().badge ? monitor().badge(w) : `<span class="trail-badge">${esc(word(w))}</span>`);
  const fact = (label, value) =>
    `<span class="trail-fact"><span class="trail-fact-label">${esc(label)}</span>${esc(word(value))}</span>`;

  let trailsCurrent = null; // { graph, files } — the listing behind the open view

  function bodyEl() {
    return document.getElementById('trails-console-body');
  }

  /* The listing fetches each stamp (for its status word); stamps stay in the
     files, so "Back to runs" re-renders without refetching. */
  async function showGraph(graph, notice) {
    monitor().beginView && monitor().beginView();
    trailsCurrent = { graph, files: [] };
    const body = bodyEl();
    if (!body) return;
    /* A notice here comes from monitor.enterDeep's fallback on an older
       server: it names why the listing is shown, then ages out on navigate. */
    body.innerHTML = `${notice ? `<div class="monitor-notice">${esc(notice)}</div>` : ''}<p class="library-empty">Loading runs…</p>`;
    try {
      const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data && data.error ? data.error : `HTTP ${res.status}`);
      const files = Array.isArray(data.files) ? data.files : [];
      const rows = await Promise.all(files.map(async (row) => {
        if (!row || row.kind !== 'stamp') return row;
        try {
          const sres = await fetch(
            `/agents/runs/${encodeURIComponent(graph)}/${encodeURIComponent(String(row.name))}`,
            { cache: 'no-store' });
          if (sres.ok) {
            const stamp = await sres.json();
            return { ...row, stamp: (stamp && typeof stamp === 'object') ? stamp : null };
          }
        } catch { /* the stamp view stays openable; its row just shows unknown */ }
        return { ...row };
      }));
      renderFiles(graph, rows, notice);
    } catch (err) {
      body.innerHTML = `${notice ? `<div class="monitor-notice">${esc(notice)}</div>` : ''}<p class="library-empty">Could not load the runs of "${esc(graph)}" (${esc(err.message)}).</p>`;
    }
  }

  function renderFiles(graph, files, notice) {
    trailsCurrent = { graph, files };
    /* Back at the listing: the open run leaves the URL (showRun records it). */
    monitor().recordLink && monitor().recordLink(graph);
    const body = bodyEl();
    if (!body) return;
    const head = (runviews().backBar || backBarFallback)('data-trails-back-graphs="1"', 'All graphs', graph);
    const rows = files.map((f) => {
      const isStamp = Boolean(f && f.kind === 'stamp' && f.stamp && typeof f.stamp === 'object');
      const attrs = f.kind === 'stamp'
        ? `data-trails-run="${esc(word(f.name))}" data-trails-graph="${esc(graph)}" aria-label="Open run ${esc(word(f.name))}"`
        : f.kind === 'aborted'
          ? `data-trails-aborted="${esc(word(f.name))}" data-trails-graph="${esc(graph)}" aria-label="Open aborted record ${esc(word(f.name))}"`
          : f.kind === 'trace'
            ? `data-trails-trace="${esc(word(f.name))}" data-trails-graph="${esc(graph)}" aria-label="Open trace ${esc(word(f.name))}"`
            : f.kind === 'last'
              ? `data-trails-last="1" data-trails-graph="${esc(graph)}" aria-label="Open the graph's current status"`
              : '';
      const stamp = isStamp ? runviews().statusWord(f.stamp) : null;
      const badgeHtml = isStamp ? badge(stamp) : badge(f.kind);
      const facts = isStamp
        ? `${fact('trace calls', f.stamp.trace_calls)}${fact('modified', f.mtime)}`
        : `${fact('size', `${word(f && f.size)} bytes`)}${fact('modified', f && f.mtime)}`;
      return `
        <button type="button" class="library-row trails-row" ${attrs}>
          <div class="library-info">
            <div class="trails-row-head"><b>${esc(word(f.name))}</b>${badgeHtml}</div>
            <div class="trail-facts">${facts}</div>
          </div>
        </button>`;
    }).join('');
    body.innerHTML = (notice ? `<div class="monitor-notice">${esc(notice)}</div>` : '')
      + head
      + `<div class="trails-list">${rows || '<p class="library-empty">No run files in this graph yet.</p>'}</div>`;
  }

  function backBarFallback(attr, label, right) {
    return `<div class="trails-backbar"><button class="btn tiny ghost" ${attr}>&larr; ${esc(label)}</button><span class="muted small">${esc(right || '')}</span></div>`;
  }

  /* Legacy-fallback listing for a serve.py without /agents/monitor: the old
     graphs payload, rendered as production rows with parsed status badges. */
  async function showFallbackGraphs(reason) {
    const t = monitor().beginView ? monitor().beginView() : null;
    const body = bodyEl();
    if (!body) return;
    body.innerHTML = '<p class="library-empty">Loading runs…</p>';
    let rows = [];
    let errText = '';
    try {
      const res = await fetch('/agents/runs', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data && data.error ? data.error : `HTTP ${res.status}`);
      rows = Array.isArray(data.graphs) ? data.graphs : [];
    } catch (err) { errText = err.message; }
    if (t !== null && monitor().isLive && !monitor().isLive(t)) return;
    if (errText) {
      body.innerHTML = `<p class="library-empty">Could not load run trails (${esc(errText)}). The Production panel reads its run evidence from python3 serve.py.</p>`;
      return;
    }
    const head = `<div class="monitor-head">
      <div>
        <div class="monitor-title">Production</div>
        <div class="monitor-sub">The agents' run trail: stamps, review-gate waits, escalations, research stores (briefs, verdicts, parked). The console's own session traces live in Runs.</div>
      </div>
      <div class="monitor-head-right"><button class="btn tiny ghost" data-monitor-refresh>Refresh</button></div>
    </div>`;
    const list = rows.length
      ? `<div class="trails-list">${rows.map(fallbackRow).join('')}</div>`
      : '<p class="library-empty">No run graphs yet.</p>';
    body.innerHTML = `${head}${reason ? `<div class="monitor-notice">${esc(reason)}</div>` : ''}${list}`;
  }

  function fallbackRow(g) {
    const has = Boolean(g && g.last && String(g.last).trim());
    const parsed = has ? (runviews().parseLastLine ? runviews().parseLastLine(g.last) : { status: 'unknown' }) : { status: 'unknown' };
    return `
      <button type="button" class="library-row trails-row" data-trails-graph="${esc(word(g.graph))}" aria-label="Open graph ${esc(word(g.graph))}">
        <div class="library-info">
          <div class="trails-row-head"><b>${esc(word(g.graph))}</b>${badge(has ? parsed.status : 'unknown')}</div>
          <div class="trail-facts"><span class="trail-fact"><span class="trail-fact-label">runs</span>${esc(word(g.runs))}</span></div>
          ${has ? `<div class="trail-detail"><span class="trail-detail-label">Last status</span><span class="trail-detail-value trail-mono">${esc(String(g.last))}</span></div>` : ''}
        </div>
      </button>`;
  }

  /* Click router for the whole Production tab: monitor actions (graphs
     level, banner opens, store chips), listing navigation and run-level
     openings. One delegated listener; every route resolves through the
     module that owns the view. */
  /* Binds once per body element: idempotent for the static console chrome,
     and safe if a re-render ever replaces the element (the old listener
     moves off it instead of routing clicks for a detached node). */
  let boundEl = null;
  function bind() {
    const body = document.getElementById('trails-console-body');
    if (!body || body === boundEl) return;
    AGS.core.store.setConsoleTabHook(function (tab) {
      if (boundEl) boundEl.hidden = tab !== 'trails';
      if (tab === 'trails') showConsoleTrails();
    });
    if (boundEl && boundEl.removeEventListener) boundEl.removeEventListener('click', onClick);
    boundEl = body;
    body.addEventListener('click', onClick);
  }

  function onClick(ev) {
    const mon = monitor();
    const rv = runviews();
    const open = ev.target.closest('[data-monitor-open]');
    if (open) { mon.openRef && mon.openRef(open.dataset.monitorGraph, open.dataset.monitorOpen); return; }
    const runTs = ev.target.closest('[data-monitor-open-run]');
    if (runTs) { mon.openRunTs && mon.openRunTs(runTs.dataset.monitorOpenRun); return; }
    const store = ev.target.closest('[data-monitor-store]');
    if (store) { mon.showStore && mon.showStore(store.dataset.monitorStore); return; }
    if (ev.target.closest('[data-monitor-refresh]')) { mon.showGraphs && mon.showGraphs(true); return; }
    if (ev.target.closest('[data-monitor-back]') || ev.target.closest('[data-trails-back-graphs]')) {
      mon.showGraphs && mon.showGraphs();
      return;
    }
    const backTo = ev.target.closest('[data-trails-back-to]');
    if (backTo) { showGraph(backTo.dataset.trailsBackTo); return; }
    const backFiles = ev.target.closest('[data-trails-back-files]');
    if (backFiles && trailsCurrent) { renderFiles(trailsCurrent.graph, trailsCurrent.files); return; }
    const graphEl = ev.target.closest('[data-trails-graph]');
    if (!graphEl) return;
    /* Rows carry both the graph and the row kind; the file listing itself is
       the fallthrough (its attrs name the graph only). */
    const graph = graphEl.dataset.trailsGraph;
    if (ev.target.closest('[data-trails-last]')) { rv.showLast && rv.showLast(graph); return; }
    const runEl = ev.target.closest('[data-trails-run]');
    if (runEl) { rv.showRun && rv.showRun(graph, runEl.dataset.trailsRun); return; }
    const abortedEl = ev.target.closest('[data-trails-aborted]');
    if (abortedEl) { rv.showAborted && rv.showAborted(graph, abortedEl.dataset.trailsAborted); return; }
    const traceEl = ev.target.closest('[data-trails-trace]');
    if (traceEl) { rv.showTrace && rv.showTrace(graph, traceEl.dataset.trailsTrace); return; }
    showGraph(graph);
  }

  /* chat.js's switchConsoleTab('trails') lands here; the Production graphs
     level (banner, store chips) is monitor.showGraphs' job. */
  function showConsoleTrails() {
    if (monitor().showGraphs) {
      monitor().showGraphs();
      return;
    }
    const body = bodyEl();
    if (body) body.innerHTML = 'Production evidence is served next to serve.py — open the studio from http://127.0.0.1:8770/ to browse it.';
  }

  AGS.features.trails = { bind, showConsoleTrails, showGraph, renderFiles, showFallbackGraphs };
})(globalThis.AGS = globalThis.AGS || {});
