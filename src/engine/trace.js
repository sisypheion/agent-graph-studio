/* Client-side run trace record builder and fire-and-forget POST to serve.py. */
(function (AGS) {
  'use strict';
  AGS.engine = AGS.engine || {};

  const { ident } = AGS.domain.exporter;
  const RUNS_OK = typeof location !== 'undefined'
    && !!location
    && typeof location.protocol === 'string'
    && location.protocol.startsWith('http');

  function truncPair(s, n = 200) {
    const text = String(s == null ? '' : s);
    return [text.slice(0, n), text.length > n];
  }

  function makeRunId(label, tag = '') {
    const slug = ident(String(label || 'graph'), 'graph');
    const middle = tag ? `${ident(tag, 'test')}-` : '';
    return `r-${Date.now()}-${middle}${slug}`.slice(0, 80);
  }

  function jsonPreview(out) {
    let text;
    try {
      text = JSON.stringify(out);
    } catch {
      text = String(out == null ? '' : out);
    }
    const [preview, trunc] = truncPair(text == null ? '' : text, 200);
    return { preview, trunc };
  }

  function buildRecord(fields = {}) {
    const [preview, previewTrunc] = truncPair(fields.preview, 200);
    const stateKeys = Array.isArray(fields.state_keys) ? fields.state_keys.slice() : [];
    return {
      ts: fields.ts || new Date().toISOString(),
      run_id: fields.run_id,
      seq: fields.seq,
      node_id: fields.node_id,
      node_type: fields.node_type,
      title: fields.title,
      wall_ms: Number.isFinite(fields.wall_ms) ? fields.wall_ms : 0,
      engine: fields.engine,
      status: fields.status,
      state_keys: stateKeys,
      branch: fields.branch ?? null,
      llm_meta: fields.llm_meta ?? null,
      tokens: fields.tokens ?? null,
      preview,
      trunc: !!fields.trunc || previewTrunc,
    };
  }

  function llmMetaOf(node, out) {
    if (!out || typeof out !== 'object') return null;
    const fields = ['source', 'elapsed_ms', 'confidence', 'overridden'];
    if (!fields.some((key) => Object.prototype.hasOwnProperty.call(out, key))) return null;
    return {
      model: node && node.config ? (node.config.model ?? null) : null,
      source: out.source ?? null,
      confidence: out.confidence ?? null,
      decider_ms: Number.isFinite(out.elapsed_ms) ? out.elapsed_ms : null,
      overridden: !!out.overridden,
    };
  }

  function engineOf(node, out) {
    if (out && out.source === 'systemone') return 'systemone';
    if (node && node.type === 'human') return 'review';
    if (out && typeof out === 'object') {
      if (node && node.type === 'llm' && typeof out.content === 'string') return 'executor';
      if (node && node.type === 'agent' && typeof out.content === 'string') return 'executor';
      if (node && node.type === 'decider' && out.ok === true && !out.source) return 'executor';
      if (node && node.type === 'router' && Array.isArray(out.routes)) return 'executor';
      if (node && node.type === 'end' && typeof out.output === 'string') return 'executor';
    }
    return 'mock';
  }

  function tokensOf(out) {
    if (!out || !out.usage || out.usage.mock) return null;
    return { input: out.usage.input_tokens, output: out.usage.output_tokens };
  }

  function branchOf(step) {
    if (!step || !step.route) return null;
    return { label: step.route.label, by: step.routeBy || null };
  }

  function headerRecord(fields = {}) {
    const [preview, trunc] = truncPair(fields.input || '', 200);
    const base = buildRecord({
      run_id: fields.run_id,
      seq: 0,
      node_id: 'run_header',
      node_type: 'run_header',
      title: fields.title,
      wall_ms: 0,
      engine: 'run_header',
      status: fields.status || 'done',
      state_keys: [],
      branch: null,
      llm_meta: null,
      tokens: null,
      preview,
      trunc,
    });
    return {
      ...base,
      graph: fields.graph ?? fields.title ?? null,
      schema_len: Number.isFinite(fields.schema_len) ? fields.schema_len : 0,
      steps: Number.isFinite(fields.steps) ? fields.steps : 0,
    };
  }

  function nodeRecord(fields = {}) {
    const out = fields.out;
    const pv = jsonPreview(out);
    return buildRecord({
      run_id: fields.run_id,
      seq: fields.seq,
      node_id: fields.node.id,
      node_type: fields.node.type,
      title: fields.node.config.title,
      wall_ms: fields.wall_ms,
      engine: engineOf(fields.node, out),
      status: fields.status || 'done',
      state_keys: Object.keys(out || {}).sort(),
      branch: branchOf(fields.step),
      llm_meta: llmMetaOf(fields.node, out),
      tokens: tokensOf(out),
      preview: pv.preview,
      trunc: pv.trunc,
    });
  }

  function footerRecord(fields = {}) {
    return buildRecord({
      run_id: fields.run_id,
      seq: fields.seq,
      node_id: 'run_footer',
      node_type: 'run_footer',
      title: fields.title || 'Run complete',
      wall_ms: fields.wall_ms,
      engine: 'run_footer',
      status: fields.status || 'done',
      state_keys: [],
      branch: null,
      llm_meta: null,
      tokens: null,
      preview: fields.preview || '',
      trunc: !!fields.trunc,
    });
  }

  async function tracePost(rec) {
    if (!RUNS_OK) return;
    try {
      await fetch('/runs/records', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rec),
        keepalive: true,
      });
    } catch {
      /* tracing must never break a run */
    }
  }

  AGS.engine.trace = {
    RUNS_OK,
    truncPair,
    makeRunId,
    jsonPreview,
    buildRecord,
    engineOf,
    llmMetaOf,
    tokensOf,
    branchOf,
    headerRecord,
    nodeRecord,
    footerRecord,
    tracePost,
  };
})(globalThis.AGS = globalThis.AGS || {});
