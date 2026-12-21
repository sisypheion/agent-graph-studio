/* Decider requests, response parsing, confidence gate and router routing. */
(function (AGS) {
  'use strict';
  AGS.engine = AGS.engine || {};

  const { state } = AGS.core.store;
  const { hasCap } = AGS.domain.models;
  const { simpleCond } = AGS.domain.exporter;
  const localModels = () => AGS.domain.models.localModels();
  const modelsReady = () => AGS.domain.models.modelsReady();
  const nodeById = (id) => state.nodes.find((n) => n.id === id);

  const DECIDER_HINTS = [
    ['urgent', /urgent|emergency|chest pain|can'?t breathe|bleeding|suicid|severe|escalate|asap/i],
    ['billing', /bill|invoice|charge|refund|payment/i],
    ['technical', /error|bug|crash|api|technical|broken|latency/i],
    ['deep', /deep|thorough|research/i],
    ['quick', /quick|short|summary/i],
    ['lookup', /lookup|research|source/i],
  ];

  function mockDeciderResponse(labels, input, channel = 'decision') {
    const list = (labels || []).filter(Boolean);
    const uniform = (p) => Object.fromEntries(list.map((l) => [l, p]));
    let decision, confidence, probabilities;
    if (!list.length) {
      decision = null; confidence = 0; probabilities = {};
    } else {
      const text = String(input || '');
      decision = null;
      for (const [word, re] of DECIDER_HINTS) {
        if (!re.test(text)) continue;
        const hit = list.find((l) => l.toLowerCase().includes(word));
        if (hit) {
          probabilities = { ...uniform(0.02) };
          probabilities[hit] = 0.93;
          decision = hit; confidence = 0.93;
          break;
        }
      }
      if (decision == null) {
        const generic = list.find((l) => /^(general|other|else)$/i.test(l.trim()));
        if (generic) {
          probabilities = { ...uniform(0.02) };
          probabilities[generic] = 0.62;
          decision = generic; confidence = 0.62;
        } else {
          decision = list[0]; confidence = 0.4;
          probabilities = uniform(1 / list.length);
        }
      }
    }
    /* The exact shape a real POST /v1/systemone returns (one answer object keyed
       by question name), so the mock and the live call share the one parse/
       validate door below. */
    return {
      model: 'keyword-table (mock)',
      answers: { [channel]: { type: 'choice', choice: decision, probabilities, confidence } },
      usage: { mock: true },
    };
  }

  /* The only door a decider's response may pass through to reach a router: the
     real POST /v1/systemone shape - answers[channel] = {type, choice,
     probabilities, confidence}, the choice a KNOWN label (case-insensitive,
     trimmed) and a finite confidence. Anything else is unparsable -> ok:false,
     and the node writes an error instead of a label. */
  function parseDeciderDecision(labels, data, channel) {
    const list = (labels || []).filter(Boolean);
    if (!list.length) return { ok: false, reason: 'no labels configured' };
    const answers = data && typeof data === 'object' ? data.answers : null;
    const key = channel || (answers && Object.keys(answers)[0]) || 'decision';
    const ans = answers && typeof answers[key] === 'object' && answers[key] !== null && !Array.isArray(answers[key]) ? answers[key] : null;
    if (!ans) return { ok: false, reason: `no answer for question "${key}"` };
    const raw = String(ans.choice == null ? '' : ans.choice).trim();
    const label = list.find((l) => raw.toLowerCase() === l.trim().toLowerCase());
    if (!label) return { ok: false, reason: `unknown label ${raw ? JSON.stringify(raw) : '(empty)'}` };
    const confidence = Number(ans.confidence);
    if (!Number.isFinite(confidence)) return { ok: false, reason: 'confidence is not a number' };
    const probabilities = ans.probabilities && typeof ans.probabilities === 'object' && !Array.isArray(ans.probabilities) ? ans.probabilities : {};
    return { ok: true, label, confidence, probabilities };
  }

  /* Where a decider's decision comes from: the real System-One bridge when the
     pinned model is installed, otherwise the keyword table with the reason. A
     response the bridge could not deliver (outage, timeout, non-2xx) falls back
     to the table and says so; a response the model produced but the parse
     refused stays ok:false - never a keyword guess. */
  function deciderModelAvailable(node) {
    const entry = localModels().find((m) => m.name === node.config.model);
    return modelsReady() && entry && hasCap(entry, 'decision');
  }

  function buildSystemoneRequest(node, input, channel) {
    const labels = (node.config.labels || []).filter(Boolean);
    const docs = node.config.labelDocs || {};
    /* The daemon's question grammar: choice criteria must map option keys to
       descriptions (null = label only). */
    return {
      model: node.config.model,
      state: String(input || '').slice(0, 50000),
      questions: {
        [channel]: {
          type: 'choice',
          instructions: node.config.question || 'Decide which label fits this message.',
          criteria: Object.fromEntries(labels.map((l) => [l, docs[l] || null])),
        },
      },
      keep_alive: '5m',
    };
  }

  async function decideForNode(node, input, channel = 'decision') {
    const labels = (node.config.labels || []).filter(Boolean);
    const tableD = () => parseDeciderDecision(labels, mockDeciderResponse(labels, input, channel), channel);
    if (!deciderModelAvailable(node)) {
      return { source: 'mock', reason: 'no installed decision model', channel, d: tableD() };
    }
    try {
      const t0 = performance.now();
      const res = await fetch('/systemone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildSystemoneRequest(node, input, channel)),
        signal: AbortSignal.timeout(60000),
      });
      const ms = Math.round(performance.now() - t0);
      let data = null;
      try { data = await res.json(); } catch { data = null; }
      if (res.ok && data) {
        return { source: 'systemone', ms, channel, data, d: parseDeciderDecision(labels, data, channel) };
      }
      const why = `bridge ${res.status}${data && data.error ? `: ${data.error}` : ''}`;
      return { source: 'mock', reason: why, channel, d: tableD() };
    } catch (err) {
      const why = `bridge unreachable (${err && err.name === 'TimeoutError' ? 'timed out after 60 s' : String((err && err.message) || err)})`;
      return { source: 'mock', reason: why, channel, d: tableD() };
    }
  }

  /* The number the confidence gate reads: the top of the bridge's probability
     table when it supplied one, else the self-reported confidence field (the old
     gate input, kept for responses without a table). */
  function gateConfidence(d) {
    const p = d && d.probabilities && typeof d.probabilities === 'object' ? d.probabilities : null;
    if (p) {
      const vals = Object.values(p).filter((v) => typeof v === 'number' && Number.isFinite(v));
      if (vals.length) return Math.max(...vals);
    }
    return d && typeof d.confidence === 'number' && Number.isFinite(d.confidence) ? d.confidence : null;
  }

  /* The decider step's output, real or mocked: the decided label on writes[0],
     confidence on writes[1], and which door decided it. */
  function deciderStepOutput(node, decision) {
    const wr = (node.config.writes || []).filter(Boolean);
    const d = decision && decision.d ? decision.d : { ok: false, reason: 'not decided yet' };
    const answeredReal = decision && decision.source === 'systemone';
    const real = answeredReal && d.ok;
    const out = { model: node.config.model, source: answeredReal ? 'systemone' : 'mock' };
    if (real && Number.isFinite(decision.ms)) out.elapsed_ms = decision.ms;
    if (!real && decision && !answeredReal && decision.reason) out.mocked = decision.reason;
    if (d.ok) {
      if (wr.length) out[wr[0]] = d.label;
      if (wr[1]) out[wr[1]] = d.confidence;
      out.confidence = d.confidence;
      out.probabilities = d.probabilities;
      const gate = node.config.minConfidence || 0;
      const conf = gateConfidence(d);
      if (conf !== null && gate > 0 && conf < gate && !d.overridden) {
        out.note = `LOW-CONF ${conf.toFixed(2)} below gate ${gate} - the router rides the else branch`;
      }
      /* The confidence field and the probability table are different quantities
         (measured 2026-12-14: 3.7x apart on a medical question, 1.6x on a control
         question, same model, same labels). The gate now reads the table, so say
         it out loud when the two diverge rather than letting one number hide
         the other. 0.15 is a judgment call, not a measurement. */
      if (conf !== null && typeof d.confidence === 'number' && Math.abs(conf - d.confidence) > 0.15) {
        out.note = `${out.note ? `${out.note}; ` : ''}FIELD MISMATCH: confidence field ${d.confidence.toFixed(2)} vs probability-table top ${conf.toFixed(2)}`;
      }
      if (d.overridden) {
        out.overridden = true;
        out.note = `decision overridden by reviewer${out.note ? '; ' + out.note : ''}`;
      }
    } else {
      out.confidence = 0;
      out.probabilities = {};
      out.error = `unparsable decision: ${d.reason}`;
    }
    if (out.note) {
      /* The console truncates output lines at 190 chars and note is the last key
         in the object, so a real decider response would cut the note off exactly
         where the story is; lead with it when there is one. */
      const { note, ...rest } = out;
      return { note, ...rest };
    }
    return out;
  }

  /* A router fed by a Decider node branches on that node's recorded decision; a
     decider whose decision was never taken (it is not on the walked path) leaves
     no label, and the router rides the else branch - never a keyword guess
     re-derived from the text. Keyword routing stays for non-decider routers. */
  /* The decider feeding this router (first flow edge whose source is a decider). */
  function deciderFeedOf(node) {
    for (const e of state.edges.filter((e) => e.kind !== 'resource' && e.to === node.id)) {
      const src = nodeById(e.from);
      if (src && src.type === 'decider') return src;
    }
    return null;
  }

  /* Returns { route, by } or null: by names what decided the branch so the run
     log and the router's output can say so. The min-confidence gate is a
     redirect, not a decoration: a below-gate decision may not drive a branch
     (unless a reviewer explicitly overrode it). */
  function routeByDecider(node, decisions = {}) {
    const src = deciderFeedOf(node);
    if (!src) return null;
    const decided = decisions[src.id];
    const d = decided ? decided.d : { ok: false, reason: 'no recorded decision' };
    const routes = node.config.routes || [];
    /* the export's own fallback: the else (always) route, else the last route */
    const fallback = routes.find((r) => simpleCond(r.expr) === 'always') || routes[routes.length - 1] || null;
    if (!d.ok) return fallback ? { route: fallback, by: 'unparsable' } : null;
    const gate = src.config.minConfidence || 0;
    const conf = gateConfidence(d);
    if (!d.overridden && gate > 0 && conf !== null && conf < gate) {
      /* gate redirects: information still travels on the node's low-confidence note */
      return fallback ? { route: fallback, by: 'gate' } : null;
    }
    const cond = routes.find((r) => {
      const sc = simpleCond(r.expr);
      return sc && sc !== 'always' && sc.value === d.label;
    });
    if (cond) return { route: cond, by: 'decision' };
    return fallback ? { route: fallback, by: 'unmatched' } : null;
  }

  function routeFor(node, input) {
    const routes = node.config.routes || [];
    if (!routes.length) return null;
    const text = String(input || '').toLowerCase();
    const pick = (re) => routes.find((r) => re.test(`${r.label} ${r.expr}`.toLowerCase()));
    if (/bill|invoice|charge|refund|payment/.test(text)) {
      const r = pick(/bill/) || pick(/payment/);
      if (r) return r;
    }
    if (/error|bug|crash|api|technical|broken|latency/.test(text)) {
      const r = pick(/tech/) || pick(/bug/);
      if (r) return r;
    }
    if (/revise|rewrite|change|reject/.test(text)) {
      const r = pick(/revis|reject/);
      if (r) return r;
    }
    if (/approve|ship|send|ok/.test(text)) {
      const r = pick(/approv/);
      if (r) return r;
    }
    if (/deep|thorough|research/.test(text)) {
      const r = pick(/deep/);
      if (r) return r;
    }
    if (/quick|short|summary/.test(text)) {
      const r = pick(/quick/);
      if (r) return r;
    }
    return routes.find((r) => simpleCond(r.expr) === 'always') || routes[0];
  }

  AGS.engine.decider = {
    mockDeciderResponse,
    parseDeciderDecision,
    deciderModelAvailable,
    buildSystemoneRequest,
    decideForNode,
    gateConfidence,
    deciderStepOutput,
    deciderFeedOf,
    routeByDecider,
    routeFor,
  };
})(globalThis.AGS = globalThis.AGS || {});
