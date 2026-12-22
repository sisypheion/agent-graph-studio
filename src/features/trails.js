/* Run trails: read-only research evidence browser. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};

  const { esc } = AGS.core.util;
  const modalUi = AGS.ui.modal;
  const overlayUi = AGS.ui.overlay;

  let trailsCurrent = null; // { graph, files } — the listing behind the open view
  /* Missing or unknowable evidence renders as the word unknown — never a
     blank-looking zero, never an invented value. */
  const trailsWord = (v) => (v === undefined || v === null || v === '' ? 'unknown' : String(v));

  function trailsBadge(word) {
    const s = trailsWord(word);
    const up = s.toUpperCase();
    const tone = up === 'OK' || up === 'SUCCESS' || up === 'PASS'
      ? 'ok'
      : up === 'FAILED' || up === 'ERROR' || up === 'FAIL'
        ? 'err'
        : up === 'WAITING' || up === 'WARN' || up === 'SKIPPED' || up === 'TIMEOUT'
          ? 'warn'
          : 'unknown';
    return `<span class="trail-badge ${tone}">${esc(s)}</span>`;
  }

  function trailsFact(label, value) {
    return `<span class="trail-fact"><span class="trail-fact-label">${esc(label)}</span>${esc(trailsWord(value))}</span>`;
  }

  function trailsParseLast(line) {
    const text = String(line || '').trim();
    const out = { status: 'unknown', nodes: [], branches: [], wallMs: null, parsed: false };
    if (!text) return out;
    const statusMatch = text.match(/\b(OK|FAILED|WAITING|ERROR)\b/i);
    if (statusMatch) { out.status = statusMatch[1].toUpperCase(); out.parsed = true; }
    const nodesMatch = text.match(/nodes=\[([^\]]*)\]/);
    if (nodesMatch) {
      out.nodes = nodesMatch[1].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
      out.parsed = true;
    }
    const branchesMatch = text.match(/branches=\[(.*?)\](?=\s|$)/);
    if (branchesMatch) {
      const re = /\(\s*['"]([^'"]*)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/g;
      let m;
      while ((m = re.exec(branchesMatch[1]))) out.branches.push({ router: m[1], target: m[2] });
      out.parsed = true;
    }
    const wallMatch = text.match(/wall_ms=([^\s]+)/);
    if (wallMatch) { out.wallMs = wallMatch[1]; out.parsed = true; }
    return out;
  }

  function trailsModal() {
    return document.getElementById('trails-modal');
  }

  function trailsStatusWord(stamp) {
    if (!stamp || typeof stamp !== 'object') return 'unknown';
    if (stamp.awaiting_review === true) return 'WAITING';
    if (stamp.finished === true) return 'OK';
    if (stamp.finished === false) return 'FAILED';
    return 'unknown';
  }

  function trailsStampFacts(row) {
    const s = row && row.stamp && typeof row.stamp === 'object' ? row.stamp : null;
    const wall = s && s.wall_ms !== undefined && s.wall_ms !== null ? `${s.wall_ms} ms` : 'unknown';
    return `<span class="trail-fact"><span class="trail-fact-label">wall</span>${esc(wall)}</span>
      ${trailsFact('trace calls', s ? s.trace_calls : undefined)}`;
  }

  function trailsStampMeta(row) {
    const s = row && row.stamp && typeof row.stamp === 'object' ? row.stamp : null;
    return trailsBadge(trailsStatusWord(s)) + trailsStampFacts(row);
  }

  function trailsBackBar(backAttr, backLabel, rightText) {
    const right = rightText ? `<span class="muted small">${esc(rightText)}</span>` : '';
    return `<div class="trails-backbar"><button class="btn tiny ghost" ${backAttr}>&larr; ${esc(backLabel)}</button>${right}</div>`;
  }

  function openTrails() {
    modalUi.open(trailsModal());
    trailsShowGraphs();
  }

  function closeTrails() {
    modalUi.close(trailsModal());
  }

  async function trailsShowGraphs() {
    trailsCurrent = null;
    const body = document.getElementById('trails-body');
    if (!body) return;
    if (location.protocol === 'file:') {
      body.innerHTML = '<p class="library-empty">Run evidence is served next to serve.py — open the studio from http://127.0.0.1:8770/ to browse trails.</p>';
      return;
    }
    body.innerHTML = '<p class="library-empty">Loading run trails…</p>';
    try {
      const res = await fetch('/agents/runs', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      trailsRenderGraphs(Array.isArray(data.graphs) ? data.graphs : []);
    } catch (err) {
      body.innerHTML = `<p class="library-empty">Could not load run trails (${esc(err.message)}). The panel reads /agents/runs from python3 serve.py only.</p>`;
    }
  }

  function trailsRenderGraphs(graphs) {
    const body = document.getElementById('trails-body');
    if (!body) return;
    if (!graphs.length) {
      body.innerHTML = '<p class="library-empty">No run graphs yet. Cadence stamps and per-call traces land in the runs root (AGENTS_RUNS_DIR on serve.py\'s side), one directory per graph.</p>';
      return;
    }
    const rows = graphs.map((g) => {
      const last = trailsParseLast(g.last);
      const hasStamp = Boolean(g.last && String(g.last).trim());
      const facts = [
        trailsFact('runs', g.runs),
        last.wallMs ? trailsFact('wall', `${last.wallMs} ms`) : '',
      ].join('');
      const nodes = last.nodes.length
        ? `<div class="trail-detail"><span class="trail-detail-label">Nodes</span><span class="trail-chips">${last.nodes.map((n) => `<span class="trail-chip">${esc(n)}</span>`).join('')}</span></div>`
        : '';
      const branches = last.branches.length
        ? `<div class="trail-detail"><span class="trail-detail-label">Branches</span><span class="trail-chips">${last.branches.map((b) => `<span class="trail-chip">${esc(b.router)} &rarr; ${esc(b.target)}</span>`).join('')}</span></div>`
        : '';
      const fallback = hasStamp && !last.parsed
        ? `<div class="trail-detail"><span class="trail-detail-label">Last stamp</span><span class="trail-detail-value">${esc(String(g.last))}</span></div>`
        : '';
      const empty = hasStamp ? '' : '<div class="trail-detail"><span class="trail-detail-label">Last run</span><span class="trail-detail-value">no stamp yet</span></div>';
      return `
      <div class="library-row trails-row" data-trails-graph="${esc(trailsWord(g.graph))}">
        <div class="library-info">
          <div class="trails-row-head"><b>${esc(trailsWord(g.graph))}</b>${trailsBadge(hasStamp ? last.status : 'unknown')}</div>
          <div class="trail-facts">${facts}</div>
          ${nodes}${branches}${fallback}${empty}
        </div>
      </div>`;
    }).join('');
    body.innerHTML = `<div class="trails-list">${rows}</div>`;
  }

  async function trailsShowGraph(graph) {
    trailsCurrent = { graph, files: [] };
    const body = document.getElementById('trails-body');
    if (!body) return;
    body.innerHTML = '<p class="library-empty">Loading runs…</p>';
    try {
      const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const files = Array.isArray(data.files) ? data.files : [];
      // Each stamp is fetched so its row can show wall_ms, the result word and
      // trace_calls; a stamp that vanished or fails keeps the word unknown.
      const rows = await Promise.all(files.map(async (row) => {
        if (row.kind !== 'stamp') return { ...row };
        try {
          const sres = await fetch(`/agents/runs/${encodeURIComponent(graph)}/${encodeURIComponent(String(row.name))}`, { cache: 'no-store' });
          if (sres.ok) return { ...row, stamp: await sres.json() };
        } catch { /* stamp fields stay unknown */ }
        return { ...row };
      }));
      trailsRenderFiles(graph, rows);
    } catch (err) {
      body.innerHTML = `<p class="library-empty">Could not load the runs of "${esc(graph)}" (${esc(err.message)}).</p>`;
    }
  }

  function trailsRenderFiles(graph, files) {
    trailsCurrent = { graph, files };
    const body = document.getElementById('trails-body');
    if (!body) return;
    const head = trailsBackBar('data-trails-back-graphs', 'All graphs', graph);
    const rows = files.map((f) => {
      const isStamp = f.kind === 'stamp';
      const badge = isStamp ? trailsBadge(trailsStatusWord(f.stamp)) : trailsBadge(f.kind);
      const facts = isStamp
        ? `${trailsStampFacts(f)}${trailsFact('modified', f.mtime)}`
        : `${trailsFact('size', `${trailsWord(f.size)} bytes`)}${trailsFact('modified', f.mtime)}`;
      const attrs = f.kind === 'stamp'
        ? `data-trails-run="${esc(trailsWord(f.name))}" data-trails-graph="${esc(graph)}"`
        : f.kind === 'aborted'
          ? `data-trails-aborted="${esc(trailsWord(f.name))}" data-trails-graph="${esc(graph)}"`
          : f.kind === 'trace'
            // a killed run carries a trace but no stamp: the trace row is the
            // only door into that run's evidence
            ? `data-trails-trace="${esc(trailsWord(f.name))}" data-trails-graph="${esc(graph)}"`
            : '';
      return `
        <div class="library-row trails-row" ${attrs}>
          <div class="library-info">
            <div class="trails-row-head"><b>${esc(trailsWord(f.name))}</b>${badge}</div>
            <div class="trail-facts">${facts}</div>
          </div>
        </div>`;
    }).join('');
    body.innerHTML = head + `<div class="trails-list">${rows || '<p class="library-empty">No run files in this graph yet.</p>'}</div>`;
  }

  async function trailsShowRun(graph, name) {
    const body = document.getElementById('trails-body');
    if (!body) return;
    const row = (trailsCurrent && trailsCurrent.graph === graph && Array.isArray(trailsCurrent.files))
      ? trailsCurrent.files.find((f) => f.name === name) : null;
    // The stamp carries the trace's real file name (the trace is named for the
    // run's start, the stamp is written at the run's end, so the names differ);
    // trust the stamp and only fall back to the name mapping (pre-trace runs).
    const traceName = (row && row.stamp && typeof row.stamp.trace === 'string' && row.stamp.trace)
      ? row.stamp.trace
      : String(name).replace(/\.json$/, '.trace.jsonl');
    const stamp = row && row.stamp && typeof row.stamp === 'object' ? row.stamp : null;
    const head = trailsBackBar('data-trails-back-files', 'Back to runs', graph) + `
      <div class="library-row trails-row">
        <div class="library-info">
          <div class="trails-row-head"><b>${esc(trailsWord(name))}</b>${trailsBadge(trailsStatusWord(stamp))}</div>
          <div class="trail-facts">${trailsStampFacts(row || {})}${trailsFact('trace file', traceName)}</div>
        </div>
      </div>`;
    body.innerHTML = head + '<p class="library-empty">Loading trace…</p>';
    let out;
    try {
      const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}/${encodeURIComponent(traceName)}`, { cache: 'no-store' });
      if (res.status === 404) {
        out = '<p class="library-empty">No trace file for this run — pre-trace runs carry a stamp only.</p>';
      } else if (!res.ok) {
        out = `<p class="library-empty">Trace unavailable (HTTP ${esc(String(res.status))}).</p>`;
      } else {
        out = trailsTraceCards(await res.text());
      }
    } catch (err) {
      out = `<p class="library-empty">Could not load the trace (${esc(err.message)}).</p>`;
    }
    body.innerHTML = head + out;
  }

  function trailsTraceCards(text) {
    const cards = [];
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        if (!rec || typeof rec !== 'object' || Array.isArray(rec)) throw new Error('not a record');
        cards.push(`
          <div class="library-row trails-row">
            <div class="library-info">
              <div class="trails-row-head"><b>#${esc(trailsWord(rec.seq))} ${esc(trailsWord(rec.kind))}</b>${trailsBadge(rec.outcome)}</div>
              <div class="trail-facts">${trailsFact('model', rec.model)}${trailsFact('wall', rec.wall_ms !== undefined && rec.wall_ms !== null ? `${rec.wall_ms} ms` : 'unknown')}</div>
              <div class="trail-detail"><span class="trail-detail-label">Detail</span><span class="trail-detail-value">${esc(trailsWord(rec.detail))}</span></div>
            </div>
          </div>`);
      } catch {
        cards.push(`<div class="library-row"><div class="library-info"><b>unparsed line</b><span class="library-meta">${esc(line)}</span></div></div>`);
      }
    }
    return cards.length
      ? `<div class="trails-list">${cards.join('')}</div>`
      : '<p class="library-empty">The trace file exists but holds no records.</p>';
  }

  async function trailsShowTrace(graph, name) {
    const body = document.getElementById('trails-body');
    if (!body) return;
    const head = trailsBackBar('data-trails-back-files', 'Back to runs', graph) + `
      <div class="library-row trails-row">
        <div class="library-info">
          <div class="trails-row-head"><b>${esc(trailsWord(name))}</b>${trailsBadge('trace')}</div>
          <div class="trail-detail"><span class="trail-detail-value">Per-call trace &mdash; one record per model call</span></div>
        </div>
      </div>`;
    body.innerHTML = head + '<p class="library-empty">Loading trace…</p>';
    let out;
    try {
      const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}/${encodeURIComponent(String(name))}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      out = trailsTraceCards(await res.text());
    } catch (err) {
      out = `<p class="library-empty">Could not load the trace (${esc(err.message)}).</p>`;
    }
    body.innerHTML = head + out;
  }

  async function trailsShowAborted(graph, name) {
    const body = document.getElementById('trails-body');
    if (!body) return;
    const head = trailsBackBar('data-trails-back-files', 'Back to runs', graph) + `
      <div class="library-row trails-row">
        <div class="library-info">
          <div class="trails-row-head"><b>${esc(trailsWord(name))}</b>${trailsBadge('aborted')}</div>
          <div class="trail-detail"><span class="trail-detail-value">Aborted record &mdash; one line per kill</span></div>
        </div>
      </div>`;
    body.innerHTML = head + '<p class="library-empty">Loading…</p>';
    let out;
    try {
      const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}/${encodeURIComponent(String(name))}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      out = lines.length
        ? `<div class="trails-list">${lines.map((l) => `<div class="library-row trails-row"><div class="library-info"><div class="trail-detail"><span class="trail-detail-label">Record</span><span class="trail-detail-value">${esc(l)}</span></div></div></div>`).join('')}</div>`
        : '<p class="library-empty">The aborted record is empty.</p>';
    } catch (err) {
      out = `<p class="library-empty">Could not load the aborted record (${esc(err.message)}).</p>`;
    }
    body.innerHTML = head + out;
  }

  let bound = false;
  function bind() {
    if (bound) return;
    bound = true;
    document.getElementById('btn-trails').addEventListener('click', openTrails);
    document.getElementById('trails-close').addEventListener('click', closeTrails);
    const modal = trailsModal();
    modalUi.bindDismiss(modal, closeTrails);
    document.getElementById('trails-body').addEventListener('click', (ev) => {
      if (ev.target.closest('[data-trails-back-files]')) {
        if (trailsCurrent) trailsRenderFiles(trailsCurrent.graph, trailsCurrent.files);
        return;
      }
      if (ev.target.closest('[data-trails-back-graphs]')) return trailsShowGraphs();
      const graphEl = ev.target.closest('[data-trails-graph]');
      if (!graphEl) return;
      const runEl = ev.target.closest('[data-trails-run]');
      if (runEl) return trailsShowRun(graphEl.dataset.trailsGraph, runEl.dataset.trailsRun);
      const abortedEl = ev.target.closest('[data-trails-aborted]');
      if (abortedEl) return trailsShowAborted(graphEl.dataset.trailsGraph, abortedEl.dataset.trailsAborted);
      const traceEl = ev.target.closest('[data-trails-trace]');
      if (traceEl) return trailsShowTrace(graphEl.dataset.trailsGraph, traceEl.dataset.trailsTrace);
      trailsShowGraph(graphEl.dataset.trailsGraph);
    });
    overlayUi.register({ isOpen: () => modalUi.isOpen(modal), close: closeTrails });
  }

  AGS.features.trails = { bind, openTrails, closeTrails };
})(globalThis.AGS = globalThis.AGS || {});
