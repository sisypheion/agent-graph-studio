/* Run-level views for the Production tab: the run card, trace cards, aborted
   records and the last-status view; plus the production line parser and the
   stamp locator the deep links resolve through. The graphs level, escalation
   banner and store views live in monitor.js; the file listing and the single
   click router live in trails.js. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};

  const { esc } = AGS.core.util;
  const monitor = () => AGS.features.monitor || {};

  /* Missing evidence renders as the word unknown, never a blank-looking zero. */
  const word = (v) => (v === undefined || v === null || v === '' ? 'unknown' : String(v));
  const badge = (w) => (monitor().badge ? monitor().badge(w) : `<span class="trail-badge">${esc(word(w))}</span>`);
  const fact = (label, value) =>
    `<span class="trail-fact"><span class="trail-fact-label">${esc(label)}</span>${esc(word(value))}</span>`;

  /* Production lines parse with a production-shaped parser: the fields the
     cadence actually writes (graph=, node=, needs=, error=, reason=,
     wall_ms=). Field values may carry spaces and quotes
     (needs=['review decision' (+ amend legs for edit)]), so each value runs
     to the next field name or the end of the line; the old studio-format
     parser (nodes=/branches=) parsed a line shape nothing writes anymore. */
  function parseLastLine(line) {
    const text = String(line || '').trim();
    const out = { status: 'unknown', fields: {}, wallMs: null, parsed: false };
    if (!text) return out;
    out.status = text.split(/\s+/)[0] || 'unknown';
    out.parsed = true;
    const re = /\b(graph|node|needs|error|reason|wall_ms)=([\s\S]*?)(?=\s+(?:graph|node|needs|error|reason|wall_ms)=|$)/g;
    let m;
    while ((m = re.exec(text))) {
      let value = m[2].trim().replace(/^\[/, '').replace(/\]$/, '').trim();
      value = value.replace(/^(['"])([\s\S]*)\1$/, '$2').trim();
      if (m[1] === 'wall_ms') out.wallMs = value;
      else if (value) out.fields[m[1]] = value;
    }
    return out;
  }

  /* Production truth is the stamp's own stamp_line word: a NOPROPOSAL honest
     stop stamps finished:false and must not read FAILED, and an
     honest_stop:true stamp reads neutral NOPROPOSAL even under a
     FAILED-prefixed line. Falls back to awaiting_review / finished; anything
     unparseable is unknown. */
  function statusWord(stamp) {
    if (stamp && typeof stamp === 'object') {
      if (stamp.honest_stop === true) return 'NOPROPOSAL';
      if (typeof stamp.stamp_line === 'string' && stamp.stamp_line.trim()) {
        const w = stamp.stamp_line.trim().split(/\s+/)[0];
        if (w) return w;
      }
      if (stamp.awaiting_review === true) return 'WAITING';
      if (stamp.finished === true) return 'OK';
      if (stamp.finished === false) return 'FAILED';
    }
    return 'unknown';
  }

  function backBar(backAttr, label, rightText) {
    const right = rightText ? `<span class="muted small">${esc(rightText)}</span>` : '';
    return `<div class="trails-backbar"><button class="btn tiny ghost" ${backAttr}>&larr; ${esc(label)}</button>${right}</div>`;
  }

  function bodyEl() {
    return document.getElementById('trails-console-body');
  }

  /* All Production views write the same console body with a shared view token from monitor.js, so a slow
     render whose view a newer click superseded simply drops its write (both directions). */
  let localSeq = 0;
  const token = () => (monitor().beginView ? monitor().beginView() : ++localSeq);
  const live = (t) => (monitor().isLive ? monitor().isLive(t) : t === localSeq);

  const TRACES_MAX = 200;

  async function showRun(graph, name) {
    const t = token();
    const body = bodyEl();
    if (!body) return;
    monitor().recordLink && monitor().recordLink(graph, name);
    const head = backBar(`data-trails-back-to="${esc(graph)}"`, 'Back to runs', graph);
    body.innerHTML = head + '<p class="library-empty">Loading run…</p>';
    let stamp = null;
    /* The run view fetches the stamp itself, then last.txt, then the trace. */
    try {
      const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}/${encodeURIComponent(String(name))}`,
        { cache: 'no-store' });
      if (res.status === 404) {
        if (!live(t)) return;
        body.innerHTML = head + `<p class="library-empty">No run file named "${esc(String(name))}" in ${esc(graph)} — run links reference a stamp file name (…Z.json).</p>`;
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const parsed = await res.json();
      if (parsed && typeof parsed === 'object') stamp = parsed;
    } catch (err) {
      if (!live(t)) return;
      body.innerHTML = head + `<p class="library-empty">Could not load the run (${esc(err.message)}).</p>`;
      return;
    }
    let lastLine = '';
    try {
      const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}/last.txt`, { cache: 'no-store' });
      if (res.ok) lastLine = (await res.text() || '').split(/\r?\n/)[0].trim();
    } catch { /* last.txt stays unknown; the card omits the divergence check */ }
    /* The trace is named for the run's start, the stamp for its end, so trust
       the stamp's own trace field and only fall back to the name mapping. */
    const traceName = (typeof stamp.trace === 'string' && stamp.trace)
      ? stamp.trace
      : String(name).replace(/\.json$/, '.trace.jsonl');
    let traceText = null;
    try {
      const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}/${encodeURIComponent(traceName)}`,
        { cache: 'no-store' });
      if (res.status !== 404 && res.ok) traceText = await res.text();
    } catch { /* pre-trace runs carry a stamp only */ }
    if (!live(t)) return;
    body.innerHTML = head + runCards(graph, name, stamp, traceName, traceText, lastLine);
  }

  function runCards(graph, name, stamp, traceName, traceText, lastLine) {
    const status = statusWord(stamp);
    const parsed = parseLastLine(stamp.stamp_line);
    const fields = parsed.fields || {};
    const facts = [
      fact('run_id', stamp.run_id),
      fact('wall', stamp.wall_ms !== undefined && stamp.wall_ms !== null ? `${stamp.wall_ms} ms` : null),
      fact('trace calls', stamp.trace_calls),
      typeof stamp.started === 'string' && stamp.started ? fact('started', stamp.started) : '',
      fact('trace file', traceName),
    ].join('');
    const visited = Array.isArray(stamp.visited) ? stamp.visited : [];
    const branches = Array.isArray(stamp.branches) ? stamp.branches : [];
    const templates = Array.isArray(stamp.files) ? stamp.files : [];
    const chips = [
      `<div class="trail-detail"><span class="trail-detail-label">Visited</span><span class="trail-chips">${visited.map((n) => `<span class="trail-chip">${esc(word(n))}</span>`).join('') || '<span class="trail-detail-value">none recorded</span>'}</span></div>`,
      branches.length ? `<div class="trail-detail"><span class="trail-detail-label">Branches</span><span class="trail-chips">${branches.map((b) => `<span class="trail-chip">${esc(word(b && b.router))} &rarr; ${esc(word(b && b.label))}</span>`).join('')}</span></div>` : '',
      templates.length ? `<div class="trail-detail"><span class="trail-detail-label">Templates</span><span class="trail-chips">${templates.map((t) => `<span class="trail-chip">${esc(word(t && t.template_id))}</span>`).join('')}</span></div>` : '',
      Array.isArray(stamp.receipts) && stamp.receipts.length
        ? `<div class="trail-detail"><span class="trail-detail-label">Receipts</span><span class="trail-chips">${stamp.receipts.map(receiptChip).join('')}</span></div>` : '',
    ].filter(Boolean).join('');
    const trace = traceText === null
      ? `<div class="trail-detail"><span class="trail-detail-label">Trace</span><span class="trail-detail-value">No trace file for this run — pre-trace runs carry a stamp only.</span></div>`
      : traceCards(traceText);
    return `
      <div class="library-row trails-row">
        <div class="library-info">
          <div class="trails-row-head"><b>${esc(word(name))}</b>${badge(status)}</div>
          <div class="trail-facts">${facts}</div>
        </div>
      </div>
      ${runOutcomeCards(status, fields, stamp, lastLine, graph)}
      <div class="trails-list">${chips}</div>
      ${stamp.awaiting_review ? answerCards(stamp) : ''}
      ${trace}`;
  }

  function answerCards(stamp) {
    const rows = Object.entries(stamp.answers || {}).map((kv) => answerRow(...kv)).join('')
      || '<div class="trail-detail-value">No answer snapshot on this stamp - it was written before 2026-12-30, when gate-waiting runs persisted only the status line.</div>';
    return `<div class="trail-detail trail-answers"><span class="trail-detail-label">${stamp.awaiting_review ? 'Drafts waiting at the review gate' : 'Answers'}</span>${rows}</div>`;
  }
  /* Long JSON answers fold behind a receipts-style chip; category/confidence stay plain. The proposal — the thing a reviewer reads to decide — is open on arrival, collapsible by click. */
  const FOLD_KEYS = ['task', 'guards', 'briefs', 'proposal'], FOLD_MIN_CHARS = 140;
  function answerRow(k, v) {
    const s = String(v);
    if (FOLD_KEYS.includes(k) && s.length > FOLD_MIN_CHARS) {
      const sum = foldSummary(k, s);
      if (sum) return `<details class="trail-detail-value trail-fold"${k === 'proposal' ? ' open' : ''}><summary><b>${esc(word(k))}</b><span class="trail-chip">${esc(sum)}</span></summary><pre class="trail-answer">${esc(s)}</pre></details>`;
    }
    return `<div class="trail-detail-value"><b>${esc(word(k))}</b><pre class="trail-answer">${esc(s)}</pre></div>`;
  }
  function foldSummary(k, s) {
    let j;
    try { j = JSON.parse(s); } catch {
      const m = /"call":\s*"([^"]+)"/.exec(s) || []; return `${m[1] ? `${word(m[1])} · ` : ''}${s.length} chars · JSON incomplete (capped while capturing)`;
    }
    if (!j || typeof j !== 'object') return null;
    if (k === 'briefs' && Array.isArray(j)) return `${j.length} briefs · ${s.length} chars`;
    if (k === 'guards') {
      const artifact = String(j.artifact || '').split('/').pop() || 'unknown';
      return `artifact ${artifact} · band ${word(j.band_pp)}pp · ${j.breached ? `breached: ${(j.breaches || []).join(', ') || 'true'}` : 'not breached'}`;
    }
    if (k === 'task' && j.cycle != null) return `cycle ${word(j.cycle)} · ${s.length} chars`;
    const calls = (j.basis && j.basis.calls) || [];
    return (calls[0] && calls[0].call)
      ? `${word(calls[0].call)} +${calls.length} call${calls.length === 1 ? '' : 's'} · ${s.length} chars`
      : `${s.length} chars`;
  }

  function receiptChip(r) {
    if (!r || typeof r !== 'object') return '';
    const tool = word(r.tool);
    if (tool === 'unknown') return '';
    const label = `${tool} +${word(r.added)} · ${word(r.lines)} lines`;
    /* A receipt for a store collection links to the Outputs view; other tools render as plain evidence text. */
    return ['briefs', 'verdicts', 'parked'].includes(tool)
      ? `<button class="btn tiny ghost" data-monitor-store="${esc(tool)}">${esc(label)}</button>`
      : `<span class="trail-chip">${esc(label)}</span>`;
  }

  function runOutcomeCards(status, fields, stamp, lastLine, graph) {
    const cards = [];
    const verbatim = (stamp && typeof stamp.stamp_line === 'string' && stamp.stamp_line)
      ? `<div class="trail-verbatim">${esc(stamp.stamp_line)}</div>` : '';
    /* An honest stop renders neutral even under a FAILED-prefixed stamp line. */
    if (status === 'NOPROPOSAL') cards.push(`<div class="trail-card tone-noop"><div class="monitor-banner-kind tone-noop">Honest stop — no proposal</div><div class="trail-body">${esc(fields.reason || 'Identical inputs re-judged; the honest arm did not change the queue this tick.')}</div>${verbatim}</div>`);
    else if (fields.error || status === 'FAILED' || status === 'ERROR') cards.push(`<div class="trail-card tone-err"><div class="monitor-banner-kind tone-err">Run failed</div><div class="trail-body">${esc(fields.error || 'The run stamped FAILED without an error field; read the trace below for the last model call.')}</div>${verbatim}</div>`);
    else if (fields.needs || fields.node || status === 'WAITING') cards.push(`<div class="trail-card tone-warn"><div class="monitor-banner-kind tone-warn">Paused at a review gate</div><div class="trail-body">This run is waiting at${fields.node ? ` ${esc(fields.node)}` : ' a review gate'} for${fields.needs ? ` ${esc(fields.needs)}` : ' a decision'}. The pause queue is the production harness's own — this studio view is read-only, so approve or answer there.</div>${verbatim}</div>`);
    const lastWord = String(lastLine || '').trim().split(/\s+/)[0];
    if (lastWord && lastWord !== 'unknown' && lastWord !== status) {
      cards.push(`
        <div class="library-row trails-row">
          <div class="library-info">
            <div class="trails-row-head"><b>Last status</b>${badge(lastWord)}</div>
            <div class="trail-body">The run's stamp word is ${esc(status)}, but last.txt now reads ${esc(lastWord)} — a newer tick may have changed the run queue.</div>
            <div class="trail-verbatim">${esc(String(lastLine))}</div>
            <div class="trail-detail"><button class="btn tiny ghost" data-trails-last="1" data-trails-graph="${esc(graph)}">Open last status &rarr;</button></div>
          </div>
        </div>`);
    }
    return cards.join('');
  }

  function traceCards(text) {
    const lines = [];
    for (const line of String(text).split(/\r?\n/)) {
      if (!line.trim()) continue;
      let rec = null;
      try {
        rec = JSON.parse(line);
        if (!rec || typeof rec !== 'object' || Array.isArray(rec)) rec = null;
      } catch { /* an unparsed line renders as raw evidence */ }
      lines.push(rec ? { rec } : { raw: line });
    }
    if (!lines.length) {
      return '<div class="trail-detail"><span class="trail-detail-label">Trace</span><span class="trail-detail-value">The trace file exists but holds no records.</span></div>';
    }
    const hidden = Math.max(0, lines.length - TRACES_MAX);
    const cards = lines.slice(-TRACES_MAX).map((entry) => entry.rec ? `
      <div class="library-row trails-row">
        <div class="library-info">
          <div class="trails-row-head"><b>#${esc(word(entry.rec.seq))} ${esc(word(entry.rec.kind))}</b>${badge(entry.rec.outcome)}</div>
          <div class="trail-facts">${fact('model', entry.rec.model)}${fact('wall', entry.rec.wall_ms !== undefined && entry.rec.wall_ms !== null ? `${entry.rec.wall_ms} ms` : null)}</div>
          <div class="trail-detail"><span class="trail-detail-label">Detail</span><span class="trail-detail-value">${esc(word(entry.rec.detail))}</span></div>
        </div>
      </div>` : `
      <div class="library-row trails-row">
        <div class="library-info">
          <div class="trails-row-head"><b>unparsed line</b></div>
          <div class="trail-detail"><span class="trail-detail-label">Raw</span><span class="trail-detail-value trail-mono">${esc(entry.raw)}</span></div>
        </div>
      </div>`).join('');
    const caption = hidden
      ? `<p class="muted small monitor-cap">showing the last ${TRACES_MAX} of ${lines.length} records — the full trace stays in the file</p>`
      : '';
    return `<div class="trails-list">${cards}</div>${caption}`;
  }

  async function showTrace(graph, name) {
    const t = token();
    const body = bodyEl();
    if (!body) return;
    const head = backBar(`data-trails-back-to="${esc(graph)}"`, 'Back to runs', graph) + `
      <div class="library-row trails-row">
        <div class="library-info">
          <div class="trails-row-head"><b>${esc(word(name))}</b>${badge('trace')}</div>
          <div class="trail-detail"><span class="trail-detail-value">Per-call trace &mdash; one record per model call</span></div>
        </div>
      </div>`;
    body.innerHTML = head + '<p class="library-empty">Loading trace…</p>';
    let out;
    try {
      const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}/${encodeURIComponent(String(name))}`,
        { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      out = traceCards(await res.text());
    } catch (err) {
      out = `<p class="library-empty">Could not load the trace (${esc(err.message)}).</p>`;
    }
    if (!live(t)) return;
    body.innerHTML = head + out;
  }

  async function showAborted(graph, name) {
    const t = token();
    const body = bodyEl();
    if (!body) return;
    const head = backBar(`data-trails-back-to="${esc(graph)}"`, 'Back to runs', graph) + `
      <div class="library-row trails-row">
        <div class="library-info">
          <div class="trails-row-head"><b>${esc(word(name))}</b>${badge('aborted')}</div>
          <div class="trail-detail"><span class="trail-detail-value">Aborted record &mdash; one line per kill</span></div>
        </div>
      </div>`;
    body.innerHTML = head + '<p class="library-empty">Loading…</p>';
    let out;
    try {
      const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}/${encodeURIComponent(String(name))}`,
        { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const lines = (await res.text()).split(/\r?\n/).filter((l) => l.trim());
      out = lines.length
        ? `<div class="trails-list">${lines.map((l) => `
            <div class="library-row trails-row"><div class="library-info">
              <div class="trail-detail"><span class="trail-detail-label">Record</span><span class="trail-detail-value trail-mono">${esc(l)}</span></div>
            </div></div>`).join('')}</div>`
        : '<p class="library-empty">The aborted record is empty.</p>';
    } catch (err) {
      out = `<p class="library-empty">Could not load the aborted record (${esc(err.message)}).</p>`;
    }
    if (!live(t)) return;
    body.innerHTML = head + out;
  }

  async function showLast(graph) {
    const t = token();
    const body = bodyEl();
    if (!body) return;
    const head = backBar(`data-trails-back-to="${esc(graph)}"`, 'Back to runs', graph);
    body.innerHTML = head + '<p class="library-empty">Loading last status…</p>';
    let line = '';
    try {
      const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}/last.txt`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      line = (await res.text() || '').split(/\r?\n/)[0].trim();
    } catch (err) {
      if (!live(t)) return;
      body.innerHTML = head + `<p class="library-empty">Could not load last.txt (${esc(err.message)}).</p>`;
      return;
    }
    if (!live(t)) return;
    if (!line) {
      body.innerHTML = head + '<p class="library-empty">last.txt is empty — no completed tick has rewritten this graph yet.</p>';
      return;
    }
    const parsed = parseLastLine(line);
    const fields = parsed.fields || {};
    let files = [];
    try {
      const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}`, { cache: 'no-store' });
      files = res.ok ? (await res.json()).files || [] : [];
    } catch { /* the newest-stamp shortcut degrades to the listing */ }
    files = Array.isArray(files) ? files : [];
    const newest = files.find((f) => f && f.kind === 'stamp');
    const next = [
      newest ? `<button class="btn tiny ghost" data-trails-run="${esc(word(newest.name))}" data-trails-graph="${esc(graph)}">Open newest run &rarr;</button>` : '',
      '<button class="btn tiny ghost" data-monitor-store="briefs">Briefs</button>',
      '<button class="btn tiny ghost" data-monitor-store="verdicts">Verdicts</button>',
      '<button class="btn tiny ghost" data-monitor-store="parked">Parked</button>',
    ].filter(Boolean).join('');
    if (!live(t)) return;
    body.innerHTML = head + `
      <div class="library-row trails-row">
        <div class="library-info">
          <div class="trails-row-head"><b>last.txt</b>${badge(parsed.status)}</div>
          <div class="trail-verbatim">${esc(line)}</div>
          <div class="trail-body">This file is rewritten by every completed tick — an honest NOPROPOSAL stop included — so its age is the cadence's own heartbeat.</div>
          <div class="trail-detail"><span class="trail-detail-label">Next</span><span class="trail-chips">${next}</span></div>
        </div>
      </div>`;
  }

  /* The stamp locator maps a run_id or trace stem to the stamp file name the
     run view needs (one listing plus stamp reads — deep links only). Refs
     come from notifications and claim ids, so both spellings resolve. */
  async function locateStamp(graph, ref) {
    const want = String(ref || '');
    try {
      const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}`, { cache: 'no-store' });
      if (!res.ok) return null;
      const data = await res.json();
      const stamps = (Array.isArray(data.files) ? data.files : []).filter((f) => f && f.kind === 'stamp');
      for (const f of stamps) {
        try {
          const sres = await fetch(`/agents/runs/${encodeURIComponent(graph)}/${encodeURIComponent(String(f.name))}`,
            { cache: 'no-store' });
          if (!sres.ok) continue;
          const stamp = await sres.json();
          if (stamp && typeof stamp === 'object') {
            if (stamp.run_id === want) return f.name;
            if (typeof stamp.trace === 'string' && stamp.trace
              && stamp.trace.replace(/\.trace\.jsonl$/, '') === want) return f.name;
          }
        } catch { /* keep looking through the graph's stamps */ }
      }
      const byStem = stamps.find((f) => String(f.name).replace(/\.json$/, '') === want);
      return byStem ? byStem.name : null;
    } catch {
      return null;
    }
  }

  AGS.features.runviews = {
    backBar, showRun, showTrace, showAborted, showLast,
    traceCards, parseLastLine, statusWord, locateStamp,
  };
})(globalThis.AGS = globalThis.AGS || {});
