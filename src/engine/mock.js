/* Deterministic node outputs for simulated runs and isolated node tests. */
(function (AGS) {
  'use strict';
  AGS.engine = AGS.engine || {};

  const { state } = AGS.core.store;
  const { templateBindingsFor } = AGS.domain.graph;
  const { routeByDecider, routeFor, deciderFeedOf, deciderStepOutput } = AGS.engine.decider;

  let fx = {};

  function configure(effects = {}) {
    fx = { ...fx, ...effects };
  }

  function chatReply(input) {
    const fn = fx.chatReply || (AGS.engine.run && AGS.engine.run.chatReply);
    return fn ? fn(input) : String(input || '');
  }

  function mockOutputBase(node, ctx = {}) {
    const input = ctx.input || state.lastMessage || '';
    switch (node.type) {
      case 'start':
        return { messages: [{ role: 'user', content: input }], user_id: 'u_1042' };
      case 'llm': {
        const title = node.config.title.toLowerCase();
        if (/classif|intent|route/.test(title)) {
          const category = /bill|invoice|charge|refund|payment/i.test(input) ? 'billing'
            : /error|bug|crash|api|technical/i.test(input) ? 'technical' : 'other';
          return { category, text: `category=${category}`, usage: { input_tokens: 48, output_tokens: 3, mock: true } };
        }
        if (/intake/.test(title)) {
          const text = `intake: ${input.slice(0, 120)}`;
          return { intake: `Customer asks: ${input.slice(0, 120)}`, text, usage: { input_tokens: 132, output_tokens: 28, mock: true } };
        }
        if (/draft|reply|write|synth|revise/.test(title)) {
          const text = /revise|rewrite/i.test(input) ? chatReply('revise') : chatReply(input);
          return { messages: [{ role: 'assistant', content: text }], text, usage: { input_tokens: 214, output_tokens: 64, mock: true } };
        }
        const attached = AGS.domain.graph.llmHasAttachments(node);
        const text = attached ? chatReply(input) : `Model output for: ${input.slice(0, 80)}`;
        const out = { messages: [{ role: 'assistant', content: text }], text, usage: { input_tokens: 96, output_tokens: 24, mock: true } };
        if (attached) {
          const tool = (node.config.tools || [])[0] || 'web_search';
          out.tool_calls = [{ name: tool, args: { query: input.slice(0, 60) } }];
          out.steps = Math.min(2, Math.max(1, node.config.maxIterations || 1));
        }
        if (node.config.agentId) out.agent_definition = node.config.agentId;
        return out;
      }
      case 'file':
        return {
          file: node.config.path,
          templates: templateBindingsFor(node.id).map((e) => e.from),
          status: 'ok',
        };
      case 'tool':
        return { tool: node.config.tool, result: [{ title: 'Refund policy', snippet: 'Refunds post in 5-7 business days.' }], ms: 412 };
      case 'router': {
        /* routeByDecider answers only when a decider feeds this router; without
           one the keyword router keeps its old job. The door that decided the
           branch travels with the output. */
        const got = routeByDecider(node, ctx.decisions || {});
        const route = got ? got.route : routeFor(node, input);
        const out = { route: route ? route.label : 'END', expr: route ? route.expr : '' };
        if (route) {
          const decided = (ctx.decisions || {})[deciderFeedOf(node)?.id || ''];
          if (decided) {
            out.decided_by = decided.source === 'systemone' ? `systemone${Number.isFinite(decided.ms) ? ` (${decided.ms} ms)` : ''}` : `keyword table${decided.reason ? ` (${decided.reason})` : ''}`;
          } else if (got) {
            out.decided_by = 'no recorded decision';
          }
          const notes = {
            gate: () => {
              const fed = deciderFeedOf(node);
              const d = fed && (ctx.decisions || {})[fed.id] ? (ctx.decisions || {})[fed.id].d : null;
              return `gate redirects: decided "${d && d.label}" at ${(d && typeof d.confidence === 'number' ? d.confidence.toFixed(2) : '?')} below gate ${fed ? fed.config.minConfidence : '?'}`;
            },
            unparsable: () => 'decision missing or unparsable - else branch',
            unmatched: () => `decided label has no matching route - else branch`,
          };
          if (got && notes[got.by]) out.routing_note = notes[got.by]();
          if (decided && decided.d && decided.d.overridden) out.review_override = 'reviewer overrode the model\'s label';
        }
        return out;
      }
      case 'decider':
        return deciderStepOutput(node, ctx.decisions ? ctx.decisions[node.id] : null);
      case 'human': {
        /* The recorded reviewer decision, if this run already asked */
        const review = (state.reviewDecisions || {})[node.id];
        return { decision: review ? review.action : 'approve', feedback: review && review.note ? review.note : null };
      }
      case 'recall':
        return { recalled: 0, memory_used: [] };
      case 'gap': {
        const fields = Array.isArray(node.config.fields) ? node.config.fields : [];
        const questions = fields.slice(0, Math.max(1, node.config.maxQuestions || 3)).map((f) => (typeof f === 'string'
          ? { id: f, field: f, text: f, why: '', durable: false, kind: 'note', key: f }
          : { id: f.field, field: f.field, text: f.text || f.field, why: f.why || '', durable: !!f.durable, kind: f.kind || 'note', key: f.key || f.field }));
        return { info_status: questions.length ? 'needs_more' : 'sufficient', missing_info: questions.map((q) => q.field), questions, clarify_round: 0 };
      }
      case 'ask': {
        const questions = ctx.questions || node.config.questions || [];
        const decisions = (state.askDecisions || {})[node.id] || { answers: {} };
        return { action: 'answer', answered: Object.keys(decisions.answers || {}), answered_count: Object.keys(decisions.answers || {}).length, clarify_round: 1, questions: questions.length };
      }
      case 'memory':
        return { checkpoint: `thread=${node.config.threadId}`, step: 3 };
      case 'end':
        return { final: 'delivered', output: node.config.output };
      default:
        return {};
    }
  }

  const MOCK_WRITE_VALUES = {
    plan: { depth: 'deep', queries: ['refund policy', 'refund timeline'] },
    research: [{ title: 'Refund policy', url: 'https://example.com/refunds', snippet: 'Refunds post in 5-7 business days.' }],
    review_notes: 'Approved with minor edits.',
    tool_result: [{ title: 'Refund policy', snippet: 'Refunds post in 5-7 business days.' }],
  };

  function mockOutput(node, ctx = {}) {
    const out = mockOutputBase(node, ctx);
    const review = node.type === 'human' ? (state.reviewDecisions || {})[node.id] : null;
    for (const key of node.config.writes || []) {
      if (key in out) continue;
      out[key] = review
        ? `${review.action}${review.note ? `: ${review.note}` : ''}`
        : (MOCK_WRITE_VALUES[key] ?? `mock_${key}`);
    }
    return out;
  }

  function outputLine(out) {
    const s = JSON.stringify(out);
    return s.length > 190 ? `${s.slice(0, 187)}...` : s;
  }

  AGS.engine.mock = { configure, mockOutputBase, mockOutput, outputLine };
})(globalThis.AGS = globalThis.AGS || {});
