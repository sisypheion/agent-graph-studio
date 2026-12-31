/* Production monitor frontend: badge tones, the production line parser,
   status words, the graphs level render, the store views, deep links and
   the click router. Backend route behavior is tests/test_production_monitor.py. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

const AGS = loadStudio([...sourceFilesForLayers(['core', 'domain', 'engine', 'ui']),
  'src/features/monitor.js', 'src/features/runviews.js', 'src/features/trails.js']);
const { monitor, runviews, trails } = AGS.features;

function makeDoc() {
  const body = { innerHTML: '', listeners: [] };
  body.addEventListener = (ev, fn) => body.listeners.push(fn);
  const tab = { textContent: '' };
  const nav = { innerHTML: '' };
  const ids = new Map([['trails-console-body', body], ['chat-nav', nav]]);
  globalThis.document = {
    getElementById: (id) => ids.get(id) || null,
    querySelector: (sel) => (sel === '.console-tab[data-ctab="trails"]' ? tab : null),
  };
  return { body, tab, nav };
}
function makeLocation(search = '', protocol = 'http:') {
  globalThis.location = { protocol, search };
  globalThis.history = { replaceState: (_a, _b, url) => { globalThis.history.last = url; }, last: '' };
}
const GRAPH_OK = (graph, extra = {}) => ({
  graph, status: 'OK', runs: 3, last_line: `OK graph=${graph} wall_ms=10`,
  last_stamp_mtime: '2026-12-29T08:00:00Z', last_stamp: '20261229T075950Z.json',
  run_ids: ['20261229T075950Z'],
  stamp: { run_id: '20261229T075950Z', stamp_line: `OK graph=${graph} wall_ms=10`, trace_calls: 5, trace: '20261229T075950Z.trace.jsonl' },
  ...extra,
});

test('badge tones every escalation class and greys everything else', () => {
  assert.match(monitor.badge('OK'), /trail-badge ok/);
  assert.match(monitor.badge('SUCCESS'), /trail-badge ok/);
  assert.match(monitor.badge('PASS'), /trail-badge ok/);
  assert.match(monitor.badge('FAILED'), /trail-badge err/);
  assert.match(monitor.badge('ERROR'), /trail-badge err/);
  assert.match(monitor.badge('FAIL'), /trail-badge err/);
  assert.match(monitor.badge('CRASHED'), /trail-badge err/);
  assert.match(monitor.badge('WAITING'), /trail-badge warn/);
  assert.match(monitor.badge('TIMEOUT'), /trail-badge warn/);
  assert.match(monitor.badge('SKIPPED'), /trail-badge warn/);
  assert.match(monitor.badge('NOPROPOSAL'), /trail-badge noop/);
  assert.match(monitor.badge('undetermined'), /trail-badge unknown/);
  assert.equal(monitor.badge(undefined), '<span class="trail-badge unknown">unknown</span>');
});

test('parser reads the production line shapes the cadence writes', () => {
  const waiting = runviews.parseLastLine(
    "WAITING graph=trade-proposal-v1 node=decider_8nt46 needs=['review decision' (+ amend legs for edit)]");
  assert.equal(waiting.status, 'WAITING');
  assert.equal(waiting.fields.node, 'decider_8nt46');
  assert.equal(waiting.fields.needs, "'review decision' (+ amend legs for edit)");
  const failed = runviews.parseLastLine(
    'FAILED graph=trade-proposal-v1 error=regather budget exhausted after 1 round wall_ms=12034');
  assert.equal(failed.fields.error, 'regather budget exhausted after 1 round');
  assert.equal(failed.wallMs, '12034');
  const quoted = runviews.parseLastLine('FAILED graph=a reason="bad thing, more"');
  assert.equal(quoted.fields.reason, 'bad thing, more');
  const ok = runviews.parseLastLine('OK graph=quant-v1 wall_ms=8012');
  assert.equal(ok.status, 'OK');
  assert.equal(ok.wallMs, '8012');
  assert.deepEqual(runviews.parseLastLine('').fields, {});
  assert.equal(runviews.parseLastLine('').status, 'unknown');
});

test('status word: honest stop always reads NOPROPOSAL, stamp line wins over flags', () => {
  assert.equal(runviews.statusWord({ honest_stop: true, stamp_line: 'FAILED graph=g error=x', finished: false }), 'NOPROPOSAL');
  assert.equal(runviews.statusWord({ stamp_line: 'NOPROPOSAL graph=g reason=Identical inputs re-judged', finished: false }), 'NOPROPOSAL');
  assert.equal(runviews.statusWord({ stamp_line: 'WAITING graph=g needs=[review]' }), 'WAITING');
  assert.equal(runviews.statusWord({ awaiting_review: true }), 'WAITING');
  assert.equal(runviews.statusWord({ finished: true }), 'OK');
  assert.equal(runviews.statusWord({ finished: false }), 'FAILED');
  assert.equal(runviews.statusWord({}), 'unknown');
  assert.equal(runviews.statusWord(null), 'unknown');
});

const STORE_PAYLOAD = (truncated) => ({
  collection: 'parked',
  file: 'research/parked.jsonl',
  truncated: Boolean(truncated),
  items: truncated ? [
    { parsed: false, raw: '{oops' },
    { claim_id: 'c-run-20261228T080000Z-3', claim: 'claim text', created: '2026-12-28T08:10:00+00:00', topic: 'spread' },
  ] : [
    { claim_id: 'c-1', claim: 'first claim', created: '2026-12-28T08:10:00+00:00' },
  ],
});

test('store views render claim rows, verdict badges, open-run chips and the cap line', async () => {
  const { body } = makeDoc();
  makeLocation();
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => STORE_PAYLOAD(true) });
  await monitor.showStore('parked');
  const html = body.innerHTML;
  assert.match(html, /c-run-20261228T080000Z-3/);
  assert.match(html, /unparsed line/);
  assert.match(html, /\{oops/); // raw evidence, never dropped
  assert.match(html, /data-monitor-open-run="20261228T080000Z"/);
  assert.match(html, /showing the newest 2 of a longer file/);
  assert.match(html, /data-monitor-store="briefs"/);
  // A briefs note is an absolute path and renders as text, never a link.
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({
    collection: 'briefs', file: 'briefs.jsonl', truncated: false,
    items: [{ claim_id: 'brief-1', claim: 'c', created: 'now', note: '/Users/demo/market.md', topic: 't' }] }) });
  await monitor.showStore('briefs');
  const briefHtml = body.innerHTML;
  assert.match(briefHtml, /\/Users\/demo\/market\.md/);
  assert.equal(/<a\b/.test(briefHtml), false);
  // A store 404 reads as an error line, not data.
  globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({ error: 'store not found' }) });
  await monitor.showStore('verdicts');
  assert.match(body.innerHTML, /store not found/);
});

test('graphs level renders banner escalations, parsed error prose and store footer', async () => {
  const { body, tab } = makeDoc();
  makeLocation();
  const payload = {
    graphs: [
      { graph: 'fail-graph', status: 'FAILED', runs: 9, last_line: 'FAILED graph=fail-graph error=boom', last_stamp_mtime: '2026-12-29T07:00:00Z',
        run_ids: [], stamp: { run_id: '20261229T065010Z', stamp_line: 'FAILED graph=fail-graph error=boom', trace_calls: 2 } },
      { graph: 'wait-graph', status: 'WAITING', runs: 4, last_line: 'WAITING graph=wait-graph needs=[review]', last_stamp_mtime: '2026-12-27T08:00:00Z',
        run_ids: [], stamp: { run_id: '20261227T075050Z', stamp_line: 'WAITING graph=wait-graph needs=[review]' } },
      GRAPH_OK('ok-graph'),
      { graph: 'never-graph', status: 'unknown', runs: 0, last_line: null, last_stamp_mtime: null, run_ids: [], stamp: null },
    ],
    escalations: [
      { kind: 'failed', graph: 'fail-graph', age_days: 0, stamp: '20261229T070000Z.json', last_line: 'FAILED graph=fail-graph error=boom', detail: 'FAILED graph=fail-graph error=boom', announced: '2026-12-29T07:05:00Z' },
      { kind: 'waiting', graph: 'wait-graph', age_days: 20, stamp: '20261227T080000Z.json', last_line: 'WAITING graph=wait-graph needs=[review]', detail: 'WAITING graph=wait-graph needs=[review]', announced: null },
    ],
    alerts_ledger: { 'fail-graph:failed': '2026-12-29T07:05:00Z' },
  };
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => payload });
  await monitor.showGraphs(true);
  const html = body.innerHTML;
  assert.match(html, /monitor-banner-kind tone-err/);
  assert.match(html, /monitor-banner-kind tone-warn/);
  assert.match(html, /fail-graph failed/);
  assert.match(html, /wait-graph waiting/);
  assert.match(html, /not yet announced/);
  // the graph rows are real buttons: keyboard-focusable and named for what they open
  assert.match(html, /<button type="button" class="library-row trails-row" data-trails-graph="fail-graph" aria-label="Open graph fail-graph">/);
  assert.match(html, /data-monitor-open="20261229T070000Z\.json"/);
  assert.match(html, /Open run/);
  assert.match(html, /monitor-banner-detail/);
  // Attention-first ordering: both escalated graphs before the healthy one.
  assert.ok(html.indexOf('fail-graph') < html.indexOf('ok-graph'));
  assert.ok(html.indexOf('wait-graph') < html.indexOf('ok-graph'));
  // A never-run graph reads honest, not failed.
  assert.match(html, /No run yet/);
  // Parsed ERROR prose on the failing row; footer and as-of are present.
  assert.match(html, />boom</);
  assert.match(html, /data-monitor-store="parked"/);
  assert.match(html, /monitor-asof/);
  assert.equal(monitor.escalationCount(), 2);
  // The tab badge is cleared at graphs level (the banner is on screen).
  assert.equal(tab.textContent, 'Production');
  // The probe-style announce fires while the reader is away from the graphs
  // level (a store view first, like the chat surfaces), and stays until
  // opening the level clears it.
  await monitor.showStore('briefs');
  await monitor.fetchMonitor(true);
  monitor.announceAttention();
  assert.equal(tab.textContent, 'Production ⚠2');
  await monitor.showGraphs(true);
  assert.equal(tab.textContent, 'Production');
});

test('showConsoleTrails delegates to the graphs level and the refresh refetches', async () => {
  const { body } = makeDoc();
  makeLocation();
  let fetches = 0;
  globalThis.fetch = async () => { fetches += 1; return { ok: true, status: 200, json: async () => ({
    graphs: [GRAPH_OK('a-graph')], escalations: [], alerts_ledger: {} }) }; };
  // The graphs level may render from the warm cache; the Refresh click is the
  // guaranteed refetch, so it is the fetch-counted move here.
  trails.bind();
  trails.showConsoleTrails();
  await new Promise((r) => setTimeout(r, 0));
  assert.match(body.innerHTML, /monitor-footer/);
  fetches = 0;
  const ev = { target: { closest: (sel) => (sel === '[data-monitor-refresh]' ? { dataset: {} } : null) } };
  body.listeners[0](ev);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(fetches, 1, 'Refresh refetches the monitor payload');
  assert.match(body.innerHTML, /a-graph/);
});

test('deep links: parse, recordLink parity and the four openRef resolutions', async () => {
  const { body } = makeDoc();
  // tab=production is the primary param name; tab=trails is the accepted legacy alias.
  makeLocation('?tab=production&graph=fail-graph&run=20261229T070000Z.json');
  assert.deepEqual(monitor.parseDeepLink(),
    { graph: 'fail-graph', run: '20261229T070000Z.json' });
  makeLocation('?tab=trails&graph=fail-graph&run=20261229T070000Z.json');
  assert.deepEqual(monitor.parseDeepLink(),
    { graph: 'fail-graph', run: '20261229T070000Z.json' });
  makeLocation('?tab=production');
  assert.equal(monitor.parseDeepLink(), null);
  makeLocation('?tab=chat&graph=x');
  assert.equal(monitor.parseDeepLink(), null);
  makeLocation('?tab=trails&graph=fail-graph&run=20261229T065010Z');
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({
    graphs: [GRAPH_OK('fail-graph', {
      status: 'FAILED', runs: 2, last_stamp_mtime: '1988-01-01T00:00:00Z',
      last_stamp: '20261229T065010Z.json',
      run_ids: ['20260601T010101Z', '20260602T020202Z'],
      stamp: { run_id: '20261229T065010Z', stamp_line: 'FAILED graph=fail-graph error=boom' },
    })],
    escalations: [], alerts_ledger: {} }) });
  await monitor.fetchMonitor(true);
  const calls = [];
  const realRunShow = runviews.showRun;
  const realRunTrace = runviews.showTrace;
  const realLocate = runviews.locateStamp;
  runviews.showRun = async (g, r) => calls.push(['run', g, r]);
  runviews.showTrace = async (g, r) => calls.push(['trace', g, r]);
  runviews.locateStamp = async (g, ref) => { calls.push(['locate', g, ref]); return '20260601T010105Z.json'; };
  // 1: literal stamp name.
  await monitor.openRef('fail-graph', '20261229T065010Z.json');
  assert.deepEqual(calls.at(-1), ['run', 'fail-graph', '20261229T065010Z.json']);
  // 2: the newest stamp's run_id (no second read).
  await monitor.openRef('fail-graph', '20261229T065010Z');
  assert.deepEqual(calls.at(-1), ['run', 'fail-graph', '20261229T065010Z.json']);
  // 3: an older run id resolves through the graph's stamps.
  await monitor.openRef('fail-graph', '20260601T010101Z');
  assert.deepEqual(calls.at(-1), ['run', 'fail-graph', '20260601T010105Z.json']);
  assert.deepEqual(calls.at(-2), ['locate', 'fail-graph', '20260601T010101Z']);
  // 4: a bare start-ts with no stamp lands on the trace row.
  await monitor.openRef('fail-graph', '20260303T030303Z');
  assert.deepEqual(calls.at(-1), ['trace', 'fail-graph', '20260303T030303Z.trace.jsonl']);
  // Unknown ref: honesty notice, back to graphs.
  await monitor.openRef('fail-graph', 'bogus-ref');
  assert.match(body.innerHTML, /matched no run in fail-graph/);
  // URL parity: every landing rewrote ?tab=production&graph=..&run=..
  assert.equal(globalThis.history.last, '?tab=production&graph=fail-graph&run=20260303T030303Z');
  // openRunTs lands a parked claim's run ts.
  calls.length = 0;
  await monitor.openRunTs('20260601T010101Z');
  assert.deepEqual(calls.at(-1), ['run', 'fail-graph', '20260601T010105Z.json']);
  await monitor.openRunTs('20261111T111111Z');
  assert.match(body.innerHTML, /matched no recorded run/);
  // Later tests use the real views again.
  runviews.showRun = realRunShow;
  runviews.showTrace = realRunTrace;
  runviews.locateStamp = realLocate;
});

test('trace cards carry the last 200 records plus a cap line and raw evidence', () => {
  const lines = [];
  for (let i = 1; i <= 205; i += 1) lines.push(JSON.stringify({ seq: i, kind: 'call', outcome: i % 3 ? 'success' : 'fail', model: 'm', wall_ms: i, detail: 'd' }));
  lines.push('not json at all');
  const html = runviews.traceCards(lines.join('\n'));
  assert.match(html, /showing the last 200 of 206 records/);
  assert.ok(html.indexOf('#7 ') !== -1 && html.indexOf('#6 ') === -1); // cap counts lines: the raw line shares the 200
  assert.match(html, /unparsed line/);
  assert.match(html, /not json at all/);
  assert.match(html, /trail-badge err/);
  const empty = runviews.traceCards('');
  assert.match(empty, /holds no records/);
});

test('run view cards: failed run card with verbatim stamp line and stop-honest card', async () => {
  const { body } = makeDoc();
  makeLocation();
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/last.txt')) {
      return { ok: true, text: async () => 'OK graph=fail-graph wall_ms=10\n' };
    }
    if (String(url).endsWith('.trace.jsonl')) {
      return { ok: true, text: async () => JSON.stringify({ seq: 1, kind: 'call', outcome: 'success', model: 'm', wall_ms: 5, detail: 'd' }) + '\n' };
    }
    return { ok: true, status: 200, json: async () => ({
      run_id: '20261229T065010Z', stamp_line: 'FAILED graph=fail-graph error=boom wall_ms=9', finished: false,
      visited: ['a', 'b'], wall_ms: 9, trace_calls: 2, started: '2026-12-29T06:50:10+00:00',
      files: [{ template_id: 't1' }], receipts: [{ tool: 'briefs', added: 2, lines: 3 }] }) };
  };
  await runviews.showRun('fail-graph', '20261229T070000Z.json');
  const html = body.innerHTML;
  assert.match(html, /trail-card tone-err/);
  assert.match(html, /Run failed/);
  assert.match(html, /boom/);
  assert.match(html, /FAILED graph=fail-graph error=boom wall_ms=9/); // verbatim, mono
  assert.match(html, /#1 call/);
  assert.match(html, /data-monitor-store="briefs"/); // the receipt chip links to the store
  assert.match(html, /Visited/);
  // A WAITING stamp renders the pause card naming the gate; an honest stop
  // renders neutral even with a FAILED-looking stamp line behind it.
  globalThis.fetch = async (url) => (String(url).endsWith('/last.txt') || String(url).endsWith('.trace.jsonl')
    ? { ok: true, text: async () => String(url).endsWith('/last.txt') ? 'OK graph=g wall_ms=10\n' : '' }
    : { ok: true, status: 200, json: async () => ({ honest_stop: true, stamp_line: 'FAILED graph=g error=nothing actionable', finished: false }) });
  await runviews.showRun('g', '20261229T070000Z.json');
  assert.match(body.innerHTML, /Honest stop — no proposal/);
  assert.match(body.innerHTML, /trail-card tone-noop/);
  globalThis.fetch = async (url) => (String(url).endsWith('/last.txt') || String(url).endsWith('.trace.jsonl')
    ? { ok: true, text: async () => String(url).endsWith('/last.txt') ? 'WAITING graph=g needs=[review]\n' : '' }
    : { ok: true, status: 200, json: async () => ({ stamp_line: 'WAITING graph=g node=decider_8nt46 needs=[review]',
        awaiting_review: true,
        answers: { proposal: 'Buy 2 QQQ on the drift thesis', category: 'supports' } }) });
  await runviews.showRun('g', '20261229T070000Z.json');
  assert.match(body.innerHTML, /Paused at a review gate/);
  assert.match(body.innerHTML, /decider_8nt46/);
  // the gate-waiting draft itself is evidence in the view, not only the status
  assert.match(body.innerHTML, /Drafts waiting at the review gate/);
  assert.match(body.innerHTML, /Buy 2 QQQ on the drift thesis/);
  assert.doesNotMatch(body.innerHTML, /trail-answer">\s*unknown/);
  // Long JSON answers (guards, proposal) fold behind receipts-style chips; short values stay plain.
  globalThis.fetch = async (url) => (String(url).endsWith('/last.txt') || String(url).endsWith('.trace.jsonl')
    ? { ok: true, text: async () => String(url).endsWith('/last.txt') ? 'WAITING graph=g needs=[review]\n' : '' }
    : { ok: true, status: 200, json: async () => ({ stamp_line: 'WAITING graph=g node=decider_8nt46 needs=[review]',
        awaiting_review: true,
        answers: { category: 'supports', confidence: 0.95,
          task: JSON.stringify({ cycle: 1, digest: 'x'.repeat(300) }),
          guards: JSON.stringify({ artifact: '/Users/x/Library/Evidence/finance-cadence/weekly/drift_20261227T160045Z.json', band_pp: 5.0, breached: true, breaches: ['QQQ', 'VTV'] }),
          briefs: JSON.stringify([{ claim: 'y'.repeat(202) }, { claim: 'z'.repeat(202) }]),
          proposal: JSON.stringify({ basis: { calls: [{ call: 'macro_stress.rebalancer.risk_budget_check', inputs: { risk_budget_pct: 0.15 } }] },
            plan: { legs: [{ action: 'sell', symbol: 'QQQ', qty: 25 }, { action: 'buy', symbol: 'BIL', qty: 20000 }] } }) } }) });
  await runviews.showRun('g', '20261229T070000Z.json');
  assert.match(body.innerHTML, /<details class="trail-detail-value trail-fold"><summary><b>guards<\/b>/);
  assert.match(body.innerHTML, /artifact drift_20261227T160045Z\.json · band 5pp · breached: QQQ, VTV/);
  assert.match(body.innerHTML, /macro_stress\.rebalancer\.risk_budget_check \+1 call · \d+ chars/);
  assert.match(body.innerHTML, /trail-chip">cycle 1 · \d+ chars/);
  assert.match(body.innerHTML, /trail-chip">2 briefs · \d+ chars/); // receipts-vocabulary chip
  assert.equal((body.innerHTML.match(/trail-fold" open>/g) || []).length, 1); // proposal reads on arrival
  assert.match(body.innerHTML, /<details class="trail-detail-value trail-fold" open><summary><b>proposal<\/b>/);
  // every long JSON answer folds; only the short scalars stay plain <pre> rows
  assert.equal((body.innerHTML.match(/<details /g) || []).length, 4);
  // A capture-capped value is truncated JSON: it still folds, and the chip says why.
  globalThis.fetch = async (url) => (String(url).endsWith('/last.txt') || String(url).endsWith('.trace.jsonl')
    ? { ok: true, text: async () => String(url).endsWith('/last.txt') ? 'WAITING graph=g needs=[review]\n' : '' }
    : { ok: true, status: 200, json: async () => ({ stamp_line: 'WAITING graph=g node=decider_8nt46 needs=[review]',
        awaiting_review: true,
        answers: { category: 'supports',
          proposal: JSON.stringify({ basis: { calls: [{ call: 'macro_stress.rebalancer.risk_budget_check', inputs: { config: 'x'.repeat(400) } }] } }).slice(0, 180) } }) });
  await runviews.showRun('g', '20261229T070000Z.json');
  assert.match(body.innerHTML, /<details class="trail-detail-value trail-fold" open><summary><b>proposal<\/b><span class="trail-chip">macro_stress\.rebalancer\.risk_budget_check · 180 chars · JSON incomplete/);
  assert.equal((body.innerHTML.match(/<details /g) || []).length, 1); // the truncated round folds only proposal
  // A pre-snapshot gate-waiting stamp (2026-12-28 era: status only) names why
  // the draft is absent instead of rendering an empty block.
  globalThis.fetch = async (url) => (String(url).endsWith('/last.txt') || String(url).endsWith('.trace.jsonl')
    ? { ok: true, text: async () => String(url).endsWith('/last.txt') ? 'WAITING graph=g needs=[review]\n' : '' }
    : { ok: true, status: 200, json: async () => ({ stamp_line: 'WAITING graph=g node=decider_8nt46 needs=[review]',
        awaiting_review: true }) });
  await runviews.showRun('g', '20261229T070000Z.json');
  assert.match(body.innerHTML, /Drafts waiting at the review gate/);
  assert.match(body.innerHTML, /No answer snapshot on this stamp/);
  assert.match(body.innerHTML, /written before 2026-12-30/);
  assert.doesNotMatch(body.innerHTML, /class="trail-answer"/); // no plain value rows slipped in
  // The open run is in the URL (browser-Back/refresh retrace which run is open).
  assert.equal(globalThis.history.last, '?tab=production&graph=g&run=20261229T070000Z.json');
});

test('last view reads last.txt and a run view flags a divergent newer queue', async () => {
  const { body } = makeDoc();
  makeLocation();
  let stampLine = 'WAITING graph=g node=decider needs=[review]';
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/last.txt')) return { ok: true, text: async () => 'FAILED graph=g error=boom\n' };
    if (String(url).endsWith('/g')) return { ok: true, text: '', json: async () => ({ files: [{ kind: 'stamp', name: '20261229T070000Z.json' }] }) };
    return { ok: true, status: 200, json: async () => ({ stamp_line: stampLine }) };
  };
  await runviews.showLast('g');
  assert.match(body.innerHTML, /last.txt/);
  assert.match(body.innerHTML, /trail-badge err/);
  assert.match(body.innerHTML, /Open newest run/);
  // The run view reads the same last.txt and surfaces the divergence card.
  body.innerHTML = '';
  await runviews.showRun('g', '20261229T070000Z.json');
  assert.match(body.innerHTML, /Last status/);
  assert.match(body.innerHTML, /WAITING/, 'stamp word');
  assert.match(body.innerHTML, /FAILED/, 'last.txt word');
  assert.match(body.innerHTML, /Open last status/);
});

test('runviews locate stamp by run_id, trace stem or stamp stem and degrade to null', async () => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/run-graph')) {
      return { ok: true, status: 200, json: async () => ({ files: [
        { kind: 'stamp', name: '20260101T010101Z.json' },
        { kind: 'stamp', name: '20260101T020202Z.json' },
      ] }) };
    }
    if (u.includes('20260101T010101Z.json')) {
      return { ok: true, status: 200, json: async () => ({ run_id: '20260101T010105Z', trace: '20260101T010105Z.trace.jsonl' }) };
    }
    return { ok: true, status: 200, json: async () => ({ run_id: 'zzz', trace: '20260101T020205Z.trace.jsonl' }) };
  };
  assert.equal(await runviews.locateStamp('run-graph', '20260101T010105Z'), '20260101T010101Z.json'); // run_id
  assert.equal(await runviews.locateStamp('run-graph', '20260101T020205Z'), '20260101T020202Z.json'); // trace stem
  assert.equal(await runviews.locateStamp('run-graph', '20260101T020202Z'), '20260101T020202Z.json'); // stamp stem
  assert.equal(await runviews.locateStamp('run-graph', 'nobody'), null);
  assert.equal(await runviews.locateStamp('run-graph', ''), null);
});

test('trails file listing: stamp rows badge their status, special rows stay clickable', async () => {
  const { body } = makeDoc();
  makeLocation();
  trails.bind();
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/g')) {
      return { ok: true, status: 200, json: async () => ({ files: [
        { kind: 'stamp', name: '20261229T070000Z.json', mtime: '2026-12-29T07:00:00Z' },
        { kind: 'trace', name: '20261229T065010Z.trace.jsonl', size: 123, mtime: '2026-12-29T07:00:05Z' },
        { kind: 'aborted', name: 'aborted_20261228.txt', size: 45, mtime: '2026-12-28T06:00:00Z' },
        { kind: 'last', name: 'last.txt', size: 88, mtime: '2026-12-29T07:59:59Z' },
      ] }) };
    }
    return { ok: true, status: 200, json: async () => ({ honest_stop: true, stamp_line: 'NOPROPOSAL graph=g reason=Identical inputs re-judged', finished: false }) };
  };
  await trails.showGraph('g');
  const html = body.innerHTML;
  assert.match(html, /data-trails-run="20261229T070000Z\.json"/);
  assert.match(html, /data-trails-trace="20261229T065010Z\.trace\.jsonl"/);
  assert.match(html, /data-trails-aborted="aborted_20261228\.txt"/);
  assert.match(html, /data-trails-last="1"/);
  // every row kind is a named button (a first-time user can see what is openable)
  assert.match(html, /<button type="button" class="library-row trails-row"/);
  assert.match(html, /aria-label="Open run 20261229T070000Z\.json"/);
  assert.match(html, /aria-label="Open aborted record aborted_20261228\.txt"/);
  assert.match(html, /aria-label="Open the graph's current status"/);
  assert.match(html, /<\/button>/);
  assert.match(html, /trail-badge noop/);
  // The listing clears the run from the URL (showRun had recorded it).
  assert.equal(globalThis.history.last, '?tab=production&graph=g');
  // Click routing: last row opens the last view, trace row the trace view,
  // aborted row its record, stamp row the run view.
  const calls = [];
  const realRunviewsShowRun = runviews.showRun;
  const realRunviewsShowTrace = runviews.showTrace;
  const realRunviewsShowAborted = runviews.showAborted;
  const realRunviewsShowLast = runviews.showLast;
  const realMonitorShowGraphs = monitor.showGraphs;
  const realMonitorShowStore = monitor.showStore;
  runviews.showLast = async (g) => calls.push(['last', g]);
  runviews.showTrace = async (g, n) => calls.push(['trace', g, n]);
  runviews.showAborted = async (g, n) => calls.push(['aborted', g, n]);
  runviews.showRun = async (g, n) => calls.push(['run', g, n]);
  monitor.showGraphs = async () => calls.push(['graphs']);
  monitor.showStore = async (c) => calls.push(['store', c]);
  /* A real click resolves several ancestors: the action attribute on the
     inner button, the graph on its row. The stub must do the same. */
  const row = (sels, data) => ({ dataset: data, closest: (s) => (sels.includes(s) ? { dataset: data } : null) });
  body.listeners[0]({ target: row(['[data-trails-last]', '[data-trails-graph]'], { trailsLast: '1', trailsGraph: 'g' }) });
  body.listeners[0]({ target: row(['[data-trails-aborted]', '[data-trails-graph]'], { trailsAborted: 'aborted_20261228.txt', trailsGraph: 'g' }) });
  body.listeners[0]({ target: row(['[data-trails-run]', '[data-trails-graph]'], { trailsRun: '20261229T070000Z.json', trailsGraph: 'g' }) });
  body.listeners[0]({ target: row(['[data-monitor-store]'], { monitorStore: 'parked' }) });
  body.listeners[0]({ target: row(['[data-trails-back-graphs]'], {}) });
  body.listeners[0]({ target: row(['[data-trails-graph]'], { trailsGraph: 'g' }) });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls, [
    ['last', 'g'], ['aborted', 'g', 'aborted_20261228.txt'],
    ['run', 'g', '20261229T070000Z.json'], ['store', 'parked'], ['graphs'],
  ]);
  /* The listing fallthrough routes to the module-internal showGraph, so it is
     verified by its render: the graph's file listing came back on screen. */
  assert.match(body.innerHTML, /data-trails-run="20261229T070000Z\.json"/);
  // Later tests use the real views again.
  runviews.showLast = realRunviewsShowLast;
  runviews.showTrace = realRunviewsShowTrace;
  runviews.showAborted = realRunviewsShowAborted;
  runviews.showRun = realRunviewsShowRun;
  monitor.showGraphs = realMonitorShowGraphs;
  monitor.showStore = realMonitorShowStore;
});

test('activePanelBody returns the Production console body', () => {
  const seen = [];
  makeDoc();
  globalThis.document.getElementById = (id) => { seen.push(id); return (id === 'trails-console-body') ? {} : null; };
  const state = AGS.core.store.state;
  state.consoleTab = 'trails';
  assert.deepEqual(seen, []);
  assert.equal(AGS.ui.console.activePanelBody() !== undefined, true);
  assert.equal(seen[0], 'trails-console-body');
  state.consoleTab = 'log';
  seen.length = 0;
  AGS.ui.console.activePanelBody();
  assert.equal(seen[0], 'console-body');
});

test('chat nav renders the Production label once', () => {
  const { nav } = makeDoc();
  makeLocation(null, 'http:');
  const store = AGS.core.store.state;
  store.consoleTab = 'chat';
  AGS.ui.chatNav.render();
  assert.match(nav.innerHTML, />Production</);
  assert.equal(nav.innerHTML.includes('>Trails<'), false);
  assert.match(nav.innerHTML, /data-goto-tab="trails"/);
});

test('slow graphs fetch cannot overwrite a newer run view, and vice versa', async () => {
  const { body } = makeDoc();
  makeLocation();
  let resolveA = null;
  let resolveB = null;
  let call = 0;
  const payloadA = { graphs: [GRAPH_OK('a-graph')], escalations: [], alerts_ledger: {} };
  globalThis.fetch = async () => {
    call += 1;
    if (call === 1) return new Promise((res) => { resolveA = () => res({ ok: true, status: 200, json: async () => payloadA }); });
    return new Promise((res) => { resolveB = () => res({ ok: true, status: 200, json: async () => payloadA }); });
  };
  const p1 = monitor.showGraphs(true); // token 1, fetch A hangs
  await new Promise((r) => setTimeout(r, 0));
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ stamp_line: 'OK graph=later wall_ms=3' }) });
  runviews.showRun('g', 'later.json'); // token 2 wins; its render is async
  await new Promise((r) => setTimeout(r, 0));
  resolveA(); // the graphs fetch now lands — must be dropped
  await p1;
  assert.match(body.innerHTML, /later\.json/);
});

test('a legacy tab=trails graph-only deep link lands on the graph run listing, with no notice', async () => {
  const { body } = makeDoc();
  makeLocation('?tab=trails&graph=trade-proposal-v1');
  monitor.reset();
  let showGraphCalls = [];
  const realShowGraph = trails.showGraph;
  trails.showGraph = (graph, reason) => { showGraphCalls.push({ graph, reason }); return realShowGraph(graph, reason); };
  /* The stub branches: /agents/monitor for the deep-link fetch, the run
     listing + stamp rows for the real showGraph render that follows it. */
  const stampName = '20261228T082105Z.json';
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u === '/agents/runs/trade-proposal-v1') return { ok: true, status: 200, json: async () => ({
      files: [{ kind: 'last', name: 'last.txt', size: 113, mtime: '2026-12-29T08:21:05Z' },
              { kind: 'stamp', name: stampName, mtime: '2026-12-29T08:21:05Z' }],
    }) };
    if (u.startsWith('/agents/runs/trade-proposal-v1/')) return { ok: true, status: 200, json: async () => ({
      stamp_line: 'WAITING graph=trade-proposal-v1', trace_calls: 3, trace: '20261228T082105Z.trace.jsonl',
    }) };
    return { ok: true, status: 200, json: async () => ({
      graphs: [GRAPH_OK('trade-proposal-v1')], escalations: [], alerts_ledger: {},
    }) };
  };
  await monitor.enterDeep(monitor.parseDeepLink());
  assert.deepEqual(showGraphCalls, [{ graph: 'trade-proposal-v1', reason: undefined }]);
  assert.equal(body.innerHTML.includes('matched no run'), false);
  assert.equal(body.innerHTML.includes('is not a production graph'), false);
  // positive half: the listing itself rendered - not a notice and not stuck
  // on "Loading runs…" (a blank/broken showGraph render must fail this)
  assert.equal(body.innerHTML.includes('Loading runs'), false);
  assert.match(body.innerHTML, new RegExp(stampName));
  assert.match(body.innerHTML, /trail-badge/);
  assert.match(body.innerHTML, /<button type="button" class="library-row trails-row"/);
  trails.showGraph = realShowGraph;
});

test('a serve.py without the monitor routes degrades to the honest fallback listing', async () => {
  const { body, tab } = makeDoc();
  makeLocation('?tab=trails&graph=fail-graph');
  monitor.reset(); // earlier tests warmed the 30 s cache; this one needs the real 404
  let onMonitor = true;
  globalThis.fetch = async (url) => {
    if (String(url) === '/agents/monitor' && onMonitor) {
      return { ok: false, status: 404, json: async () => ({ error: 'no such route' }) };
    }
    if (String(url) === '/agents/runs') {
      return { ok: true, status: 200, json: async () => ({ graphs: [
        { graph: 'fail-graph', runs: 2, last: 'FAILED graph=fail-graph error=boom' },
        { graph: 'quiet-graph', runs: 1, last: '' },
      ] }) };
    }
    return { ok: true, status: 200, json: async () => ({ files: [] }) };
  };
  // Boot deep link on an old server: the graph opens by its stamp listing.
  await monitor.enterDeep(monitor.parseDeepLink());
  assert.match(body.innerHTML, /predates the monitor routes/);
  // A run deep link still lands on the run view: /agents/runs predates none of it.
  await monitor.enterDeep({ graph: 'fail-graph', run: '20261229T070000Z.json' });
  assert.match(body.innerHTML, /20261229T070000Z\.json/);
  tab.textContent = '';
  // Graphs level on an old server: the raw runs listing with as-is status.
  makeLocation('');
  await monitor.showGraphs(true);
  assert.match(body.innerHTML, /Raw runs listing|runs listing|raw runs listing/);
  assert.match(body.innerHTML, /FAIL/);
  assert.match(body.innerHTML, /quiet-graph/);
  assert.equal(tab.textContent, 'Production');
  // No ⚠ announce on a degraded server: nothing claimed attention.
  assert.equal(tab.textContent.includes('⚠'), false);
});
