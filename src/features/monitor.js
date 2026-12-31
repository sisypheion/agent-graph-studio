/* The Production tab's graphs level: the attention-first graph table, the
   escalation banner, the Outputs store views and the deep links the
   notifications carry. The run cards are runviews.js; the file listing and
   the single click router are trails.js. No polling: one fetch per view
   entry and per Refresh click, never a background interval. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};

  const { esc } = AGS.core.util;

  /* Attention rank comes from serve.js's escalation model (failed 0,
     waiting 1, stale 2); the rows are already sorted, the client only picks
     the tone. A missing or unknowable value renders as "unknown", never a
     blank-looking zero. */
  const word = (v) => (v === undefined || v === null || v === '' ? 'unknown' : String(v));
  const TAB_LABEL = 'Production';
  const FRESH_MS = 30000; // fetch-resolution cache only — every view entry refetches

  /* One badge source: every status word in a Production view (graphs, runs, stores, traces) tones through this map. */
  const TONE = {
    OK: 'ok', SUCCESS: 'ok', PASS: 'ok',
    FAILED: 'err', ERROR: 'err', FAIL: 'err', CRASHED: 'err',
    WAITING: 'warn', WARN: 'warn', SKIPPED: 'warn', TIMEOUT: 'warn',
    NOPROPOSAL: 'noop',
  };
  function badge(status) {
    const s = word(status);
    const tone = TONE[s.toUpperCase()] || 'unknown';
    return `<span class="trail-badge ${tone}">${esc(s)}</span>`;
  }

  let monitorData = null; // the last /agents/monitor payload
  let monitorAt = 0; // Date.now() when it landed (the "as of" line)
  let monitorMissing = false; // a serve.py older than the monitor routes
  let currentLevel = null; // 'graphs' | 'store' | 'run' | 'deep'
  let renderToken = 0; // all Production views write the same body: last view wins
  let inflight = null; // the fetch in flight, so deep link + graphs share one call
  let pendingNotice = ''; // one honesty line, rendered then cleared

  const beginView = () => (++renderToken);
  const isLive = (t) => t === renderToken;
  const bodyEl = () => document.getElementById('trails-console-body');
  const trails = () => AGS.features.trails || {};
  const runviews = () => AGS.features.runviews || {};
  const served = () => typeof location !== 'undefined' &&
    (location.protocol === 'http:' || location.protocol === 'https:');

  function notice(text) {
    return text ? `<div class="monitor-notice">${esc(text)}</div>` : '';
  }
  const servedMsg = () => '<p class="library-empty">Production evidence is read from the cadence harness store next to serve.py — open the studio from http://127.0.0.1:8770/ to browse it.</p>';

  /* Tab label carries the count in a run/store view; graphs level clears it. */
  function setTabLabel(count) {
    if (typeof document === 'undefined') return;
    const tab = document.querySelector('.console-tab[data-ctab="trails"]');
    if (tab) tab.textContent = count ? `${TAB_LABEL} ⚠${count}` : TAB_LABEL;
  }
  function escalationCount() {
    return (monitorData && Array.isArray(monitorData.escalations))
      ? monitorData.escalations.length : 0;
  }
  function announceAttention() {
    if (currentLevel === 'graphs') return;
    const n = escalationCount();
    if (n) setTabLabel(n);
  }

  async function doFetch() {
    let res;
    try {
      res = await fetch('/agents/monitor', { cache: 'no-store' });
    } catch (err) {
      throw new Error(`/agents/monitor unreachable (${err.message})`);
    }
    if (res.status === 404) {
      monitorMissing = true;
      throw new Error('monitor route unavailable — this serve.py predates the Production routes');
    }
    let data = null;
    try { data = await res.json(); } catch { /* handled below */ }
    if (!res.ok) throw new Error(data && data.error ? data.error : `HTTP ${res.status}`);
    if (!data || typeof data !== 'object') throw new Error('monitor payload was not an object');
    monitorData = data;
    monitorAt = Date.now();
    announceAttention();
    return data;
  }

  async function fetchMonitor(force) {
    if (!force && monitorData && !monitorMissing && Date.now() - monitorAt < FRESH_MS) return monitorData;
    if (!force && inflight) return inflight;
    const p = doFetch();
    if (!force) inflight = p;
    try { return await p; }
    finally { if (!force) inflight = null; }
  }

  async function showGraphs(force) {
    currentLevel = 'graphs';
    setTabLabel(0);
    const body = bodyEl();
    if (!body) return;
    if (!served()) { body.innerHTML = servedMsg(); return; }
    const t = beginView();
    body.innerHTML = '<p class="library-empty">Loading production status…</p>';
    let data = null;
    let errText = '';
    try {
      data = await fetchMonitor(Boolean(force));
    } catch (err) { errText = err.message; }
    if (!isLive(t)) return;
    if (monitorMissing || !data) {
      return trails().showFallbackGraphs
        && trails().showFallbackGraphs(`monitor route unavailable${errText ? ` (${errText})` : ''} — showing the raw runs listing`);
    }
    renderGraphs(data);
  }

  function renderGraphs(data) {
    const body = bodyEl();
    if (!body) return;
    const rv = runviews();
    const escalations = Array.isArray(data.escalations) ? data.escalations : [];
    const graphs = Array.isArray(data.graphs) ? data.graphs : [];
    const asOf = monitorAt ? new Date(monitorAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    const banner = escalations.map(escalationRow).join('');
    const rows = graphs.length
      ? `<div class="trails-list">${graphs.map(graphRow).join('')}</div>`
      : '<p class="library-empty">No production graphs yet — a cadence tick writes the first stamp under AGENTS_RUNS_DIR.</p>';
    body.innerHTML = `
      <div class="monitor-head">
        <div>
          <div class="monitor-title">Production</div>
          <div class="monitor-sub">The agents' run trail: stamps, review-gate waits, escalations, research stores (briefs, verdicts, parked). The console's own session traces live in Runs.</div>
        </div>
        <div class="monitor-head-right">
          ${asOf ? `<span class="muted small monitor-asof">as of ${esc(asOf)}</span>` : ''}
          <button class="btn tiny ghost" data-monitor-refresh>Refresh</button>
        </div>
      </div>
      ${notice(pendingNotice)}
      ${banner ? `<div class="monitor-banner">${banner}</div>` : ''}
      ${rows}
      <div class="monitor-footer">
        <span class="muted small">Outputs:</span>
        <button class="btn tiny ghost" data-monitor-store="briefs">Briefs</button>
        <button class="btn tiny ghost" data-monitor-store="verdicts">Verdicts</button>
        <button class="btn tiny ghost" data-monitor-store="parked">Parked</button>
      </div>`;
    pendingNotice = '';
  }

  function escalationRow(e) {
    const tone = e.kind === 'failed' ? 'err' : 'warn';
    const label = `${word(e.graph)} ${word(e.kind)}`;
    /* announced is ledger-checked at fetch time: a new fault reads honest. */
    const announced = e.announced ? `announced ${esc(String(e.announced).slice(0, 16).replace('T', ' '))}` : 'not yet announced';
    return `
      <div class="monitor-banner-row tone-${tone}">
        <div class="monitor-banner-head">
          <span class="monitor-banner-kind tone-${tone}">${esc(label)}</span>
          <span class="muted small">${esc(announced)}</span>
        </div>
        <div class="monitor-banner-detail">${esc(word(e.detail))}</div>
        <button class="btn tiny ghost" data-monitor-open="${esc(word(e.stamp))}"
                data-monitor-graph="${esc(word(e.graph))}">Open run &rarr;</button>
      </div>`;
  }

  function graphRow(g) {
    const stamp = (g.stamp && typeof g.stamp === 'object') ? g.stamp : null;
    const stampLine = stamp && typeof stamp.stamp_line === 'string' ? stamp.stamp_line : '';
    /* Parsed ERROR is sentence prose on the row; verbatim renders mono. */
    const rv = runviews();
    const fields = stampLine ? ((rv.parseLastLine ? rv.parseLastLine(stampLine) : { fields: {} }).fields || {}) : {};
    const stampFacts = [
      `<span class="trail-fact"><span class="trail-fact-label">runs</span>${esc(word(g.runs))}</span>`,
      g.last_stamp_mtime ? `<span class="trail-fact"><span class="trail-fact-label">last</span>${esc(fmtTs(g.last_stamp_mtime))}</span>` : '',
      stamp && stamp.trace_calls !== undefined && stamp.trace_calls !== null
        ? `<span class="trail-fact"><span class="trail-fact-label">trace calls</span>${esc(stamp.trace_calls)}</span>` : '',
    ].join('');
    return `
      <button type="button" class="library-row trails-row" data-trails-graph="${esc(word(g.graph))}" aria-label="Open graph ${esc(word(g.graph))}">
        <div class="library-info">
          <div class="trails-row-head"><b>${esc(word(g.graph))}</b>${badge(g.status)}</div>
          <div class="trail-facts">${stampFacts}</div>
          ${stampLine
            ? `<div class="trail-detail"><span class="trail-detail-label">${fields.error ? 'Error' : 'Last'}</span><span class="trail-detail-value">${esc(fields.error || word(g.last_line))}</span></div>`
            : '<div class="trail-detail"><span class="trail-detail-label">Last</span><span class="trail-detail-value">No run yet — the graph has no last.txt.</span></div>'}
        </div>
      </button>`;
  }

  function fmtTs(iso) {
    const s = String(iso || '');
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return `${s.slice(11, 16)} ${s.slice(0, 10)}`;
    const m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
    return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}` : s;
  }

  /* The store views: the monitor's Outputs collections. Unparsed jsonl lines
     render as raw evidence, never silently dropped. */
  const STORES = {
    briefs: { title: 'Briefs', blurb: 'Research briefs the proposals consume.' },
    verdicts: { title: 'Verdicts', blurb: 'Verdicts from experiments on briefs.' },
    parked: { title: 'Parked', blurb: 'Claims judged parked after a verdict.' },
  };

  async function showStore(collection) {
    currentLevel = 'store';
    const body = bodyEl();
    if (!body) return;
    if (!served()) { body.innerHTML = servedMsg(); return; }
    const t = beginView();
    body.innerHTML = '<p class="library-empty">Loading outputs…</p>';
    try {
      const res = await fetch(`/agents/store/${encodeURIComponent(String(collection))}`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data && data.error ? data.error : `HTTP ${res.status}`);
      if (!isLive(t)) return;
      renderStore(String(collection), data);
    } catch (err) {
      if (!isLive(t)) return;
      body.innerHTML = `<p class="library-empty">Could not load the ${esc(word(collection))} store (${esc(err.message)}).</p>`;
    }
  }

  function renderStore(collection, data) {
    const body = bodyEl();
    if (!body) return;
    const meta = STORES[collection] || { title: word(collection), blurb: '' };
    const items = Array.isArray(data.items) ? data.items : [];
    const chips = Object.keys(STORES).map((key) =>
      `<button class="btn tiny ghost${key === collection ? ' active' : ''}" data-monitor-store="${key}">${STORES[key].title}</button>`).join('');
    const cap = data.truncated
      ? `<p class="muted small monitor-cap">showing the newest ${items.length} of a longer file — older records stay in ${esc(word(data.file))}</p>`
      : `<p class="muted small monitor-cap">${items.length} record(s) — evidence file: ${esc(word(data.file))}</p>`;
    bodyEl().innerHTML = `
      <div class="trails-backbar">
        <button class="btn tiny ghost" data-monitor-back>&larr; Production</button>
        <span class="muted small">${esc(meta.blurb)}</span>
        <span class="trail-chips">${chips}</span>
      </div>
      ${items.length ? `<div class="trails-list">${items.map((row) => storeRow(collection, row)).join('')}</div>` : `<p class="library-empty">No ${esc(meta.title.toLowerCase())} records yet.</p>`}
      ${cap}`;
  }

  function storeRow(collection, row) {
    if (!row || typeof row !== 'object') return '';
    if (row.parsed === false) {
      return `<div class="library-row trails-row"><div class="library-info">
          <div class="trails-row-head"><b>unparsed line</b></div>
          <div class="trail-detail"><span class="trail-detail-label">Raw</span><span class="trail-detail-value trail-mono">${esc(word(row.raw))}</span></div>
        </div></div>`;
    }
    const claimId = word(row.claim_id);
    /* A parked claim carries the run's stamp in its claim id — the open-run
       chip is the shortcut from the store back to the run view. A briefs
       note is an absolute path and renders as text only, never a link. */
    const m = collection === 'parked' ? claimId.match(/(\d{8}T\d{6}Z)/) : null;
    const chips = m
      ? `<button class="btn tiny ghost" data-monitor-open-run="${esc(m[1])}">Open run &rarr;</button>` : '';
    const known = Array.isArray(row.known) ? row.known : [];
    const created = word(row.created || row.ts || row.created_at);
    const facts = [
      `<span class="trail-fact"><span class="trail-fact-label">created</span>${esc(created)}</span>`,
      row.topic ? `<span class="trail-fact"><span class="trail-fact-label">topic</span>${esc(String(row.topic))}</span>` : '',
      row.experiment ? `<span class="trail-fact"><span class="trail-fact-label">experiment</span>${esc(String(row.experiment))}</span>` : '',
      known.length ? `<span class="trail-fact"><span class="trail-fact-label">known</span>${esc(String(known.length))}</span>` : '',
      row.note ? `<span class="trail-fact"><span class="trail-fact-label">note</span>${esc(String(row.note))}</span>` : '',
    ].join('');
    return `<div class="library-row trails-row"><div class="library-info">
        <div class="trails-row-head"><b>${esc(claimId)}</b>${collection === 'verdicts' && row.verdict ? badge(row.verdict) : ''}${chips}</div>
        ${row.claim ? `<div class="trail-body">${esc(String(row.claim))}</div>` : ''}
        ${facts ? `<div class="trail-facts">${facts}</div>` : ''}
      </div></div>`;
  }

  /* Deep links: /?tab=production&graph=<g>&run=<stamp-or-run-id>. recordLink is the one deep-link writer —
     landing via banner click and via notification lands the same URL, so reloads and history read identically.
     The tab value matches the visible "Production" label; tab=trails stays accepted so old links keep landing. */
  function deepHref(graph, run) {
    const params = new URLSearchParams({ tab: 'production' });
    if (graph) params.set('graph', String(graph));
    if (run) params.set('run', String(run));
    return `?${params.toString()}`;
  }
  function recordLink(graph, run) {
    if (!served()) return;
    try { history.replaceState(null, '', deepHref(graph, run)); }
    catch { /* file:// or a sandboxed history — the link just doesn't survive */ }
  }

  function parseDeepLink() {
    if (!served() || typeof URLSearchParams === 'undefined') return null;
    const params = new URLSearchParams(location.search);
    if (params.get('tab') !== 'production' && params.get('tab') !== 'trails') return null; /* trails = legacy alias */
    const graph = params.get('graph') || '';
    const run = params.get('run') || '';
    return (graph || run) ? { graph, run } : null;
  }

  /* A deep link resolves through openRef; a stamp-file name lands on the run view without any extra request. */
  async function enterDeep(link) {
    currentLevel = 'deep';
    const t = beginView();
    const graph = String((link && link.graph) || '');
    const run = String((link && link.run) || '');
    try { await fetchMonitor(); } catch { /* resolution degrades below */ }
    if (!isLive(t)) return;
    if (!graph) {
      if (monitorMissing) {
        return trails().showFallbackGraphs && trails().showFallbackGraphs('monitor route unavailable — showing the raw runs listing');
      }
      if (monitorData) { pendingNotice = run ? `Deep link without a graph — showing all graphs.` : ''; return renderGraphs(monitorData); }
      return trails().showFallbackGraphs && trails().showFallbackGraphs('');
    }
    if (/^\d{8}T\d{6}Z\.json$/.test(run)) { recordLink(graph, run); return runviews().showRun ? runviews().showRun(graph, run) : undefined; }
    if (monitorMissing) {
      return trails().showGraph
        && trails().showGraph(graph, `This serve.py predates the monitor routes — opened "${graph}" by its stamp listing instead.`);
    }
    /* Graph-only deep link (the dashboard's buttons): the run listing; an old server keeps its notice above. */
    if (!run) return trails().showGraph && trails().showGraph(graph);
    return openRef(graph, run);
  }

  function rvShowRun(graph, ref) {
    const rv = runviews();
    return rv.showRun ? rv.showRun(graph, ref) : undefined;
  }

  async function openRef(graph, ref) {
    currentLevel = 'run';
    const name = String(ref || '').trim();
    const row = (monitorData && Array.isArray(monitorData.graphs))
      ? monitorData.graphs.find((g) => g.graph === graph) : null;
    if (!row) {
      pendingNotice = `"${word(graph)}" is not a production graph — showing all graphs`;
      return showGraphs();
    }
    if (/^\d{8}T\d{6}Z\.json$/.test(name)) {
      recordLink(graph, name);
      return rvShowRun(graph, name);
    }
    /* The newest stamp's run_id resolves without a second read; anything else
       resolves through the graph's own stamps (a run_id or a trace stem). */
    const runId = row.stamp && typeof row.stamp.run_id === 'string'
      && /^\d{8}T\d{6}Z$/.test(row.stamp.run_id) ? row.stamp.run_id : '';
    if (name && name === runId && row.last_stamp) {
      recordLink(graph, name);
      return rvShowRun(graph, row.last_stamp);
    }
    if (name && Array.isArray(row.run_ids) && row.run_ids.includes(name)) {
      const stamp = runviews().locateStamp ? await runviews().locateStamp(graph, name) : null;
      if (stamp) {
        recordLink(graph, name);
        return rvShowRun(graph, stamp);
      }
      pendingNotice = `"${name}" matched no stamp in ${word(graph)} — showing all graphs`;
      return showGraphs();
    }
    if (/^\d{8}T\d{6}Z$/.test(name)) {
      /* A stamp-less killed run: the trace row is the only door. */
      recordLink(graph, name);
      return runviews().showTrace ? runviews().showTrace(graph, `${name}.trace.jsonl`) : undefined;
    }
    pendingNotice = `"${name || 'empty run reference'}" matched no run in ${word(graph)} — showing all graphs`;
    return showGraphs();
  }

  async function openRunTs(ts) {
    if (monitorData && Array.isArray(monitorData.graphs)) {
      const hit = monitorData.graphs.find((g) => Array.isArray(g.run_ids) && g.run_ids.includes(String(ts)));
      if (hit) return openRef(hit.graph, String(ts));
    }
    pendingNotice = `"${word(ts)}" matched no recorded run — showing all graphs`;
    return showGraphs();
  }

  /* Test seam: drop the 30 s warm-cache state so a test can drive the fetch path. */
  function reset() {
    monitorData = null;
    monitorAt = 0;
    monitorMissing = false;
    inflight = null;
    currentLevel = null;
    renderToken = 0;
  }

  AGS.features.monitor = {
    badge, beginView, isLive,
    showGraphs, showStore, renderStore,
    parseDeepLink, enterDeep, openRef, openRunTs,
    fetchMonitor, announceAttention, escalationCount,
    recordLink, reset,
  };
})(globalThis.AGS = globalThis.AGS || {});
