/* Node vocabulary: tool/action lists, node type definitions, port rules. */
(function (AGS) {
  'use strict';

  const TOOLS = ['web_search', 'http_request', 'python', 'file_io', 'sql_query'];
  const ACTIONS = ['approve', 'edit', 'reject'];

  const NODE_TYPES = {
    start: {
      label: 'Start', color: '#34d399', desc: 'Graph entry point',
      purpose: "Graph entry point (LangGraph START). Wire it to the node that runs first; nothing connects into it.",
      defaults: { title: 'Start', inputs: 'messages, user_id', writes: [] },
    },
    llm: {
      label: 'LLM', color: '#8b9dff', desc: 'Model call, with optional tools',
      purpose: "One model call that moves the flow on. The system prompt is static; the input comes from the chat, a file, or the previous node. Attach tools (built-in, canvas Tool nodes, or MCP services) and skills and it loops over them up to the iteration cap; with none attached it is a single pass. Drag an agent definition (Agents palette) onto the canvas to seed one of these from a designed agent instead of rebuilding it.",
      defaults: {
        title: 'LLM call', model: 'qwen3.5:9b-mlx',
        system: 'You are a helpful assistant.', systemSource: 'inline', systemFile: '',
        inputSource: 'state', inputFile: '',
        tools: [], skills: [], mcp: [], maxIterations: 1,
        temperature: 0.3, maxTokens: 1024, writes: ['messages'],
      },
    },
    decider: {
      label: 'Decider', color: '#84cc16', desc: 'System-One decision model',
      purpose: "A small decision model answers one typed question with per-label probabilities and confidence in a single fast request (no prose, no prompt tuning). Feed its written label to a Router: the router then branches on the decision instead of on an LLM's wording.",
      defaults: {
        title: 'Decision model', model: 'nimble:latest', question: 'Which label fits this input?',
        labels: ['billing', 'technical', 'other'], minConfidence: 0, writes: ['category'],
      },
    },
    tool: {
      label: 'Tool', color: '#fbbf24', desc: 'Deterministic tool',
      purpose: "A deterministic operation (search, a query) that an LLM node invokes. It never sits on the flow path: bind it to the LLM as a resource (shift-drag a binding, or let the copilot wire it) and it shows under the LLM's Tools attachment.",
      defaults: { title: 'Web search', tool: 'web_search', timeout: 30, writes: ['tool_result'] },
    },
    router: {
      label: 'Router', color: '#f472b6', desc: 'Conditional branch',
      purpose: "Branches the run with conditional edges: each route tests an expression against the state and the first true one takes the flow. Put any fact the routing depends on into the state first.",
      defaults: {
        title: 'Router',
        routes: [
          { label: 'path_a', expr: "state['key'] == 'a'" },
          { label: 'else', expr: 'True' },
        ],
        writes: [],
      },
    },
    human: {
      label: 'Human', color: '#fb923c', desc: 'Pause for approval',
      purpose: "Pauses the run for a person's decision, like a LangGraph interrupt: the graph waits until they act, then continues with the chosen action, and reject ends the run.",
      defaults: { title: 'Human review', prompt: 'Approve the output before it continues.', actions: ['approve', 'edit', 'reject'], writes: [] },
    },
    recall: {
      label: 'Recall memory', color: '#38bdf8', desc: 'Read local user memory',
      purpose: "Reads matching items from the local memory vault into state. Only opaque item ids are kept in run snapshots; values stay local and deleted items are not revived.",
      defaults: { title: 'Recall memory', keys: [], keywords: [], writes: ['user_memory', 'memory_used'] },
    },
    gap: {
      label: 'Gap check', color: '#e879f9', desc: 'Find missing information',
      purpose: "Checks declared field questions against collected answers and asked fields. Returns needs_more with 1-3 questions, sufficient when nothing is missing, or insufficient at the round cap or after a critical field is unknown.",
      defaults: {
        title: 'Gap check',
        fields: [],
        criticalFields: [],
        maxQuestions: 3,
        maxRounds: 2,
        writes: ['info_status', 'missing_info', 'questions'],
      },
    },
    ask: {
      label: 'Ask user', color: '#c084fc', desc: 'Pause for clarification',
      purpose: "Pauses the run and asks the user the current gap-check questions. Answers, Unknown and Skip are stored for this run only; durable answers are saved to the local vault only when the user confirms.",
      defaults: { title: 'Ask user', questions: [], writes: ['answers', 'asked_fields', 'clarify_round'] },
    },
    memory: {
      label: 'Checkpointer', color: '#22d3ee', desc: 'State persistence',
      purpose: "A checkpointer (MemorySaver in LangGraph): it names the thread key that persists state between steps. Attach it as a resource; it cannot sit on the flow path.",
      defaults: { title: 'Memory saver', backend: 'memory', threadId: 'thread_id', writes: [] },
    },
    end: {
      label: 'End', color: '#94a3b8', desc: 'Terminal node',
      purpose: "Stops the run (LangGraph END): the branch that reaches it finishes, and it has no outgoing flow. Wire it where the work is done.",
      defaults: { title: 'End', output: 'messages[-1]', writes: [] },
    },
    file: {
      label: 'File', color: '#6ee7b7', desc: 'File component on disk',
      purpose: "A file the run reads and writes: the node carries a free-form path, and an output template bound to it (drag the template card onto this node) shapes what is written. It sits on the flow path like any other step.",
      defaults: { title: 'File', path: 'data/agents/research/notes/<name>.md', writes: [] },
    },
  };

  /* Built agents appear as Agent cards in a department overview. The card is
     still an LLM node underneath (same ports, execution and config); this is
     presentation only, not a palette node type. */
  const AGENT_CARD = { label: 'Agent', color: '#a78bfa' };
  function isAgentCard(node) {
    return !!(node && node.type === 'llm' && node.config && node.config.agentCard === true && node.config.agentId);
  }

  const hasInput = (t) => t !== 'start';
  const hasOutput = (t) => t !== 'end' && t !== 'memory';

  /* Short reviewer brief used when a human node has no prompt of its own. */
  function humanPrompt(anchorTitle, relation = 'after') {
    const anchor = String(anchorTitle || '').trim();
    if (anchor && relation !== 'before') return `Review the output from ${anchor} before continuing.`;
    return 'Review the incoming output before continuing.';
  }

  AGS.domain = AGS.domain || {};
  AGS.domain.vocabulary = { TOOLS, ACTIONS, NODE_TYPES, AGENT_CARD, isAgentCard, hasInput, hasOutput, humanPrompt };
})(globalThis.AGS = globalThis.AGS || {});
