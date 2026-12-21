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
      label: 'LLM', color: '#8b9dff', desc: 'Single model call',
      purpose: "One model call, then the flow moves on. Pick this when a single pass is enough (classify, draft, summarize); it cannot call tools or loop. If the model needs tools or several steps, use an Agent.",
      defaults: { title: 'LLM call', model: 'qwen3.5:9b-mlx', system: 'You are a helpful assistant.', temperature: 0.3, maxTokens: 1024, writes: ['messages'] },
    },
    decider: {
      label: 'Decider', color: '#84cc16', desc: 'System-One decision model',
      purpose: "A small decision model answers one typed question with per-label probabilities and confidence in a single fast request (no prose, no prompt tuning). Feed its written label to a Router: the router then branches on the decision instead of on an LLM's wording.",
      defaults: {
        title: 'Decision model', model: 'nimble:latest', question: 'Which label fits this input?',
        labels: ['billing', 'technical', 'other'], minConfidence: 0, writes: ['category'],
      },
    },
    agent: {
      label: 'Agent', color: '#a78bfa', desc: 'Tool-using agent loop',
      purpose: "A model that can call its tools and keep working in a loop until it answers or hits the iteration cap. Pick it when the number of steps depends on what the model finds; a single pass needs only an LLM node.",
      defaults: { title: 'Agent', model: 'qwen3.5:9b-mlx', tools: ['web_search'], maxIterations: 8, writes: ['messages'] },
    },
    tool: {
      label: 'Tool', color: '#fbbf24', desc: 'Deterministic tool',
      purpose: "A deterministic operation (search, a query) that an Agent invokes. It never sits on the flow path: bind it to the agent as a resource (shift-drag a binding, or let the copilot wire it).",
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
    subgraph: {
      label: 'Subgraph', color: '#60a5fa', desc: 'Nested compiled graph',
      purpose: "A compiled graph that runs inside this one: state flows in and out through the keys you configure here. The mockup does not inline its contents; the real runtime wires it as a nested node.",
      defaults: { title: 'Subgraph', graph: 'research', inputKey: 'messages', outputKey: 'messages', writes: ['messages'] },
    },
    file: {
      label: 'File', color: '#6ee7b7', desc: 'File component on disk',
      purpose: "A file the run reads and writes: the node carries a free-form path, and an output template bound to it (drag the template card onto this node) shapes what is written. It sits on the flow path like any other step.",
      defaults: { title: 'File', path: 'data/agents/research/notes/<name>.md', writes: [] },
    },
  };

  const hasInput = (t) => t !== 'start';
  const hasOutput = (t) => t !== 'end' && t !== 'memory';

  AGS.domain = AGS.domain || {};
  AGS.domain.vocabulary = { TOOLS, ACTIONS, NODE_TYPES, hasInput, hasOutput };
})(globalThis.AGS = globalThis.AGS || {});
