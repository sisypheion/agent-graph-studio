/* Deterministic rules-based copilot planner (no model call). */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};
  AGS.features.copilot = AGS.features.copilot || {};

  const { NODE_TYPES, humanPrompt } = AGS.domain.vocabulary;

  const COPILOT_CAPS = 'I can add, rename or delete nodes, wire ports, add state channels, set breakpoints, load a template, tidy the layout and validate. Try: "Add a human review after Draft reply" or "Add state channel plan as list".';

  const NODE_WORDS = '(llm|decider|router|human|memory|tool|start|end|file)';
  const ACTION_WORDS = 'add|create|insert|connect|wire|link|rename|delete|remove|set|pause|tidy|arrange|validate|check';

  function normalizeTypeWord(word) {
    const w = String(word || '').toLowerCase();
    if (w === 'string') return 'str';
    if (w === 'integer') return 'int';
    if (w === 'boolean') return 'bool';
    return w;
  }

  function titleCaseName(name) {
    return /[A-Z]/.test(name) ? name : name.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  }

  function planCopilot(raw) {
    let text = String(raw || '').replace(/^(?:please|can you|could you|i want to|i'd like to)\s+/i, '').trim();
    const calls = [];
    const missed = [];
    let note = '';

    const tpl = (() => {
      const t = text.toLowerCase();
      if (!/\b(template|pipeline|graph|flow)\b/.test(t)) return null;
      if (!/\b(build|create|make|load|use|start)\b/.test(t)) return null;
      if (/\bapproval|approve\b/.test(t)) return 'approval-pipeline';
      if (/\bresearch|brief\b/.test(t)) return 'research-brief';
      if (/\bsupport|triage|refund|billing\b/.test(t)) return 'support-triage';
      return null;
    })();
    if (tpl) {
      return {
        calls: [{ tool: 'load_template', args: { id: tpl } }],
        note: 'Loading a template replaces the current graph; Undo restores the previous one.',
        missed: [],
      };
    }

    const parts = text
      .split(/\n+|;\s*|\s+then\s+|\s+and\s+(?=(?:add|create|insert|connect|wire|link|rename|delete|remove|set|pause|tidy|arrange|validate|check)\b)/i)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const part of parts) {
      let m;

      if ((m = part.match(new RegExp(`^(?:add|create|insert)\\s+(?:(?:a|an|the)\\s+)?${NODE_WORDS}\\b(?:\\s+node)?\\s*(.*)$`, 'i')))) {
        const type = m[1].toLowerCase();
        let rest = m[2].trim().replace(/^[\s"']+|[\s"']+$/g, '');
        let relation = null;
        let anchor = '';
        const rel = rest.match(/\b(after|before)\s+(.+)$/i);
        if (rel) {
          relation = rel[1].toLowerCase();
          anchor = rel[2].trim().replace(/^[\s"']+|[\s"']+$/g, '');
          rest = rest.slice(0, rel.index).trim();
        }
        rest = rest.replace(/^(?:called|named|titled)\s+/i, '').trim();
        const title = rest ? titleCaseName(rest) : NODE_TYPES[type].defaults.title;
        const args = { type, title, after: anchor || undefined };
        if (type === 'human') args.prompt = humanPrompt(anchor, relation || 'after');
        calls.push({ tool: 'add_node', args });
        if (anchor) {
          calls.push({
            tool: 'connect',
            args: relation === 'before' ? { from: '@new', to: anchor } : { from: anchor, to: '@new' },
          });
        }
        continue;
      }

      if ((m = part.match(/^(?:connect|wire|link)\s+(.+?)\s+(?:to|->|=>|into)\s+(.+)$/i) || part.match(/^(.+?)\s*->\s*(.+)$/))) {
        const kind = /\b(bind|binding|resource|as a tool|checkpoint)\b/i.test(part) ? 'resource' : undefined;
        calls.push({ tool: 'connect', args: { from: m[1].trim(), to: m[2].trim(), kind } });
        continue;
      }

      if ((m = part.match(/^rename\s+(?:the\s+)?(?:node\s+)?(.+?)\s+to\s+(.+)$/i))) {
        const target = m[1].trim().replace(/^["']|["']$/g, '');
        const name = m[2].trim().replace(/^["']|["']$/g, '');
        if (/^(?:the\s+)?(?:graph|project|flow)$/i.test(target)) calls.push({ tool: 'rename_graph', args: { name } });
        else calls.push({ tool: 'rename_node', args: { node: target, name } });
        continue;
      }

      if ((m = part.match(/^(?:remove|clear|delete)\s+(?:the\s+)?breakpoint\s+(?:before\s+)?(.+)$/i))) {
        calls.push({ tool: 'set_breakpoint', args: { node: m[1].trim(), on: false } });
        continue;
      }
      if ((m = part.match(/^(?:add|set|put)\s+(?:a\s+)?breakpoint\s+(?:before\s+)?(.+)$/i)) || (m = part.match(/^pause\s+(?:the\s+graph\s+)?(?:before|at)\s+(.+)$/i))) {
        calls.push({ tool: 'set_breakpoint', args: { node: m[1].trim(), on: true } });
        continue;
      }

      if ((m = part.match(/^(?:add|create)\s+(?:a\s+|an\s+)?(?:state\s+)?(?:channel|field|key)\s+(?:called\s+|named\s+)?([A-Za-z_]\w*)(.*)$/i))) {
        const tail = m[2] || '';
        const typeM = tail.match(/\b(?:as|of type|type)\s+(str|string|int|integer|float|bool|boolean|list|dict|any|messages)\b/i);
        const redM = tail.match(/\b(?:with|using|reducer)\s+(add_messages|add|none)\b/i);
        calls.push({
          tool: 'add_channel',
          args: {
            key: m[1],
            type: typeM ? normalizeTypeWord(typeM[1]) : 'str',
            reducer: redM && redM[1] !== 'none' ? redM[1] : undefined,
          },
        });
        continue;
      }

      if ((m = part.match(/^(?:delete|remove)\s+(?:the\s+)?(?:node\s+)?(.+)$/i))) {
        const target = m[1].trim().replace(/^["']|["']$/g, '');
        calls.push({ tool: 'delete_node', args: { node: target } });
        continue;
      }

      if (/\b(tidy|arrange|auto.?arrange|layout)\b/i.test(part)) {
        calls.push({ tool: 'tidy', args: {} });
        continue;
      }

      if (/\b(validate|check)\b/i.test(part)) {
        calls.push({ tool: 'validate', args: {} });
        continue;
      }

      missed.push(part);
    }

    if (!calls.length) {
      note = `${COPILOT_CAPS}${missed.length ? `\n\nI could not parse: ${missed.join(' / ')}` : ''}`;
    } else if (missed.length) {
      note = `Not parsed: ${missed.join(' / ')}`;
    }
    return { calls, note, missed };
  }

  AGS.features.copilot.rules = {
    COPILOT_CAPS,
    NODE_WORDS,
    ACTION_WORDS,
    normalizeTypeWord,
    titleCaseName,
    planCopilot,
  };
})(globalThis.AGS = globalThis.AGS || {});
