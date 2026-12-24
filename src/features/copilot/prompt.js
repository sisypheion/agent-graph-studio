/* Copilot model context: tool schemas, system prompt and compact graph read-back. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};
  AGS.features.copilot = AGS.features.copilot || {};

  const { state } = AGS.core.store;
  const { NODE_TYPES } = AGS.domain.vocabulary;
  const { SCHEMA_TYPES } = AGS.domain.schema;
  const nodeById = (id) => state.nodes.find((n) => n.id === id);
  const templateList = () => AGS.features.templates.templateList();

  function copilotToolSpecs() {
    const nodeTypes = Object.keys(NODE_TYPES);
    return [
      {
        type: 'function',
        function: {
          name: 'add_node',
          description: 'Add a node to the graph. Returns the new node id as @new. If after is set, you MUST follow it with connect(from=anchor, to=@new) in the same plan.',
          parameters: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: nodeTypes },
              title: { type: 'string', description: 'New short node name; must not reuse an existing title' },
              after: { type: 'string', description: 'Existing node title to place the new node beside' },
              prompt: { type: 'string', description: 'Human nodes only: one short sentence telling the reviewer what to check, e.g. "Review the drafted reply for accuracy before sending."' },
            },
            required: ['type'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'connect',
          description: 'Connect an output to a node. A router source needs port set to one of its branch labels; if omitted the first branch is used. Use @new for the node just added.',
          parameters: {
            type: 'object',
            properties: {
              from: { type: 'string' },
              to: { type: 'string' },
              port: { type: 'string', description: 'Router branch label' },
              kind: { type: 'string', enum: ['flow', 'resource'], description: 'resource for memory/tool bindings' },
            },
            required: ['from', 'to'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'rename_node',
          description: 'Rename one existing node.',
          parameters: {
            type: 'object',
            properties: { node: { type: 'string' }, name: { type: 'string' } },
            required: ['node', 'name'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'rename_graph',
          description: 'Rename the graph/project.',
          parameters: {
            type: 'object',
            properties: { name: { type: 'string' } },
            required: ['name'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'delete_node',
          description: 'Delete a node and its connections.',
          parameters: {
            type: 'object',
            properties: { node: { type: 'string' } },
            required: ['node'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'add_channel',
          description: 'Add a state channel.',
          parameters: {
            type: 'object',
            properties: {
              key: { type: 'string' },
              type: { type: 'string', enum: SCHEMA_TYPES },
              reducer: { type: 'string', enum: ['add', 'add_messages'] },
            },
            required: ['key'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'set_breakpoint',
          description: 'Add or remove a breakpoint before a node.',
          parameters: {
            type: 'object',
            properties: { node: { type: 'string' }, on: { type: 'boolean' } },
            required: ['node', 'on'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'load_template',
          description: 'Replace the graph with a built-in template. Only use when the user asks for a template or named one of these.',
          parameters: {
            type: 'object',
            properties: { id: { type: 'string', enum: templateList().map((t) => t.id) } },
            required: ['id'],
          },
        },
      },
      {
        type: 'function',
        function: {
          name: 'tidy',
          description: 'Auto-arrange the nodes and fit the view.',
          parameters: { type: 'object', properties: {} },
        },
      },
      {
        type: 'function',
        function: {
          name: 'validate',
          description: 'Run the graph validator and report findings.',
          parameters: { type: 'object', properties: {} },
        },
      },
    ];
  }

  const COPILOT_SYSTEM_PROMPT = [
    'You are the Graph Copilot inside Agent Graph Studio, a LangGraph editor.',
    'You change the graph ONLY by calling the provided tools. Never output code, and never describe a change without calling a tool.',
    'Questions get answers, not tools: if the user asks about the graph, a run, or what you just proposed or did, reply in plain prose instead of calling tools.',
    '',
    'Rules:',
    '1. Use existing node titles exactly as given in the graph. If a name is missing or ambiguous, return no tool calls and say briefly what is ambiguous.',
    '2. Placement: when the user says after an existing node, emit TWO calls in order: add_node with after=<anchor>, then connect from=<anchor> to=@new. When the user says before an existing node, emit add_node (no after), then connect from=@new to=<target>.',
    '3. @new refers only to the node added by the preceding add_node call.',
    '4. Keep titles short: "Router", "Review", "Billing agent". Never put "after X" or "before Y" in a title.',
    '5. For a router source, set port to a branch label when the user names one. If the user does not name a branch and the router has more than one, ask which branch rather than guessing.',
    '6. Do not recreate an edge or node that already exists. If the request is already satisfied, return no tool calls with one sentence.',
    '7. Do not load a template unless the user explicitly asks for a template or names "support triage", "research brief" or "approval pipeline".',
    '8. Prefer the smallest number of calls that satisfies the request.',
    '9. Never reuse an existing node title for a new node.',
    '10. Style: conclusions only, in at most a short paragraph. Never narrate your reasoning - no "wait", "let me re-examine", "actually", no restating the graph edge by edge, no openers like "Great question". The graph read-back is already in your context; use it silently.',
    '11. When adding a human node, always pass prompt as a short summary of what the reviewer should check, naming the output or decision being reviewed. Never leave the generic default.',
    '',
    'Examples:',
    'Request: Add a router after Classifier',
    'Calls: add_node({type:"router", title:"Router", after:"Classifier"}), connect({from:"Classifier", to:"@new"})',
    'Request: Add a human review before End',
    'Calls: add_node({type:"human", title:"Review", prompt:"Review the incoming output before it reaches End."}), connect({from:"@new", to:"End"})',
    'Request: Connect Technical agent to End',
    'Calls: connect({from:"Technical agent", to:"End"})',
    'Request: Connect agent to End (graph has "Billing agent" and "Technical agent")',
    'Calls: none. Reply: "There are two agents, Billing agent and Technical agent. Which one do you mean?"',
  ].join('\n');

  function graphContextForModel() {
    const title = (id) => {
      const n = nodeById(id);
      return n ? n.config.title : id;
    };
    const nodes = state.nodes.slice(0, 120).map((n) => {
      const out = { id: n.id, type: n.type, title: n.config.title };
      if (n.type === 'router') out.branches = (n.config.routes || []).map((r) => r.label);
      if (n.type === 'llm') out.tools = (n.config.tools || []).slice(0, 12);
      if (n.type === 'memory') out.backend = n.config.backend;
      return out;
    });
    const edges = state.edges.slice(0, 240).map((e) => {
      const out = { from: title(e.from), to: title(e.to), kind: e.kind || 'flow' };
      if (e.fromPort) {
        const src = nodeById(e.from);
        const route = src && src.type === 'router' ? (src.config.routes || []).find((r) => r.id === e.fromPort) : null;
        out.branch = route ? route.label : e.fromPort;
      }
      return out;
    });
    return {
      name: state.name,
      nodes,
      edges,
      state: state.schema.map((c) => ({ key: c.key, type: c.type, reducer: c.reducer })),
      breakpoints: [...state.breakpoints].map((id) => title(id)),
      truncated: state.nodes.length > 120 || state.edges.length > 240,
    };
  }

  AGS.features.copilot.prompt = {
    copilotToolSpecs,
    COPILOT_SYSTEM_PROMPT,
    graphContextForModel,
  };
})(globalThis.AGS = globalThis.AGS || {});
