(function (AGS) {
  'use strict';
  AGS.domain = AGS.domain || {};
  const { clone, uid } = AGS.core.util;
  const { DEFAULT_SCHEMA, SCHEMA_TYPES } = AGS.domain.schema;
  const { NODE_TYPES } = AGS.domain.vocabulary;

  let getState = () => null;

  function configure(effects = {}) {
    if (typeof effects.getState === 'function') getState = effects.getState;
  }

  function nodeById(id) {
    const state = getState();
    return state ? state.nodes.find((n) => n.id === id) : undefined;
  }

  /* ---------------- defaults & seed ---------------- */
  function defaultConfig(type) {
    const cfg = clone(NODE_TYPES[type].defaults);
    AGS.domain.models.migrateNodeModel(type, cfg, null);
    if (type === 'router') cfg.routes = cfg.routes.map((r) => ({ ...r, id: uid('r') }));
    return cfg;
  }

  function mkNode(type, x, y, id = uid(type), overrides = {}) {
    return { id, type, x, y, config: { ...defaultConfig(type), ...overrides } };
  }

  /* The agent definition shape, sanitized. Beyond the original fields
     (system, model, tools, maxIterations) a definition declares the agent's
     own working kit: skills and MCP services (LLM attachments), a memory
     (Checkpointer backend + thread key), working files (path + purpose),
     and coordination with department peers (dispatchesTo / reportsTo /
     advises, by agent id). Absent or malformed parts degrade to empty,
     never to a guess. */
  const MEMORY_BACKENDS = ['memory', 'sqlite', 'postgres'];
  const FILE_PURPOSES = ['read', 'write', 'reference'];
  function stringList(value) {
    return Array.isArray(value) ? value.filter((v) => typeof v === 'string' && v.trim()).map((v) => v.trim()) : [];
  }
  function normalizeAgentDef(def) {
    const d = def && typeof def === 'object' ? def : {};
    const memory = d.memory && typeof d.memory === 'object' && typeof d.memory.threadId === 'string' && d.memory.threadId.trim()
      ? { backend: MEMORY_BACKENDS.includes(d.memory.backend) ? d.memory.backend : 'memory', threadId: d.memory.threadId.trim() }
      : null;
    const files = Array.isArray(d.files) ? d.files.filter((f) => f && typeof f === 'object' && typeof f.path === 'string' && f.path.trim() && FILE_PURPOSES.includes(f.purpose)).map((f) => ({ path: f.path.trim(), purpose: f.purpose })) : [];
    const coord = d.coordination && typeof d.coordination === 'object' ? d.coordination : {};
    return {
      id: typeof d.id === 'string' && d.id ? d.id : '',
      name: typeof d.name === 'string' ? d.name : '',
      department: typeof d.department === 'string' ? d.department : '',
      description: typeof d.description === 'string' ? d.description : '',
      role: typeof d.role === 'string' ? d.role : '',
      system: typeof d.system === 'string' ? d.system : '',
      model: typeof d.model === 'string' ? d.model : '',
      tools: stringList(d.tools),
      skills: stringList(d.skills),
      mcp: stringList(d.mcp),
      maxIterations: Number.isFinite(d.maxIterations) && d.maxIterations >= 1 ? Math.round(d.maxIterations) : 1,
      memory,
      files,
      coordination: {
        dispatchesTo: stringList(coord.dispatchesTo),
        reportsTo: typeof coord.reportsTo === 'string' && coord.reportsTo.trim() ? coord.reportsTo.trim() : null,
        advises: stringList(coord.advises),
      },
    };
  }

  /* Config overrides seeding an LLM node from an agent definition. The node
     is self-contained afterwards; agentId stays as provenance only. Memory
     is not part of the node config: seeding binds a Checkpointer node. */
  function llmSeedFromDef(def) {
    const d = normalizeAgentDef(def);
    const seed = { agentId: d.id, title: d.name || d.id, systemSource: 'inline' };
    if (d.system) seed.system = d.system;
    if (d.model) seed.model = d.model;
    if (d.tools.length) seed.tools = d.tools;
    if (d.skills.length) seed.skills = d.skills;
    if (d.mcp.length) seed.mcp = d.mcp;
    if (d.files.length) seed.files = d.files;
    if (d.maxIterations > 1) seed.maxIterations = d.maxIterations;
    return seed;
  }

  function seedGraph() {
    const nodes = [
      mkNode('start', 40, 340, 'start', { title: 'Start', inputs: 'messages, user_id' }),
      mkNode('llm', 280, 340, 'intake', {
        title: 'Intake', inputSource: 'chat', temperature: 0.2, maxTokens: 256,
        system: 'Extract the customer\'s question and any account context from the message in plain language. Do not decide a category.',
        writes: ['messages', 'intake'],
      }),
      mkNode('decider', 540, 340, 'decide', {
        title: 'Category', model: 'nimble:latest', minConfidence: 0,
        question: 'Sort this support message by how it should be handled.',
        labels: ['billing', 'technical', 'other'],
        labelDocs: {
          billing: 'Money: charges, invoices, refunds, duplicate payments, subscription costs',
          technical: 'Errors, crashes, broken features, API failures, login problems',
          other: 'Anything else that is not clearly billing or a technical fault',
        },
        writes: ['category', 'confidence'],
      }),
      mkNode('router', 800, 300, 'router', {
        title: 'Branches',
        routes: [
          { id: 'r_billing', label: 'billing', expr: "category == 'billing'" },
          { id: 'r_technical', label: 'technical', expr: "category == 'technical'" },
          { id: 'r_other', label: 'other', expr: 'True' },
        ],
      }),
      mkNode('llm', 1080, 140, 'billing_agent', {
        title: 'Billing agent', tools: ['sql_query', 'http_request'], maxIterations: 6,
      }),
      mkNode('llm', 1080, 600, 'tech_agent', {
        title: 'Technical agent', tools: ['web_search', 'http_request'], maxIterations: 8,
      }),
      mkNode('llm', 1360, 340, 'writer', {
        title: 'Draft reply', temperature: 0.4, maxTokens: 800,
        system: 'Write a concise, friendly reply using the findings above. Do not invent account facts.',
      }),
      mkNode('human', 1610, 340, 'review', {
        title: 'Review', prompt: 'Approve, edit or reject the drafted reply before it is sent.', actions: ['approve', 'edit', 'reject'],
      }),
      mkNode('end', 1860, 340, 'end', { title: 'End', output: 'messages[-1]' }),
      mkNode('tool', 820, 640, 'search_tool', { title: 'Web search', tool: 'web_search', timeout: 30 }),
      mkNode('memory', 1610, 580, 'memory', { title: 'Memory saver', backend: 'memory', threadId: 'thread_id' }),
    ];
    const edges = [
      { id: 'e1', from: 'start', to: 'intake', fromPort: null, kind: 'flow' },
      { id: 'e2', from: 'intake', to: 'decide', fromPort: null, kind: 'flow' },
      { id: 'e3', from: 'decide', to: 'router', fromPort: null, kind: 'flow' },
      { id: 'e4', from: 'router', to: 'billing_agent', fromPort: 'r_billing', kind: 'flow' },
      { id: 'e5', from: 'router', to: 'tech_agent', fromPort: 'r_technical', kind: 'flow' },
      { id: 'e6', from: 'router', to: 'writer', fromPort: 'r_other', kind: 'flow' },
      { id: 'e7', from: 'billing_agent', to: 'writer', fromPort: null, kind: 'flow' },
      { id: 'e8', from: 'tech_agent', to: 'writer', fromPort: null, kind: 'flow' },
      { id: 'e9', from: 'writer', to: 'review', fromPort: null, kind: 'flow' },
      { id: 'e10', from: 'review', to: 'end', fromPort: null, kind: 'flow' },
      { id: 'e11', from: 'search_tool', to: 'tech_agent', fromPort: null, kind: 'resource', label: 'tools' },
      { id: 'e12', from: 'writer', to: 'memory', fromPort: null, kind: 'resource', label: 'checkpoint' },
    ];
    return { name: 'support-triage', nodes, edges, schema: clone(DEFAULT_SCHEMA) };
  }

  /* ---------------- output-template binding queries ---------------- */
  function isTemplateBinding(e) {
    /* Output-template bindings reference a template id, not a canvas node;
       the label is 'template' by construction (add on drag, kept on import). */
    return !!(e && e.kind === 'resource' && e.label === 'template' && !nodeById(e.from));
  }

  function templateBindingsFor(nodeId) {
    const state = getState();
    return state.edges.filter((e) => e.to === nodeId && isTemplateBinding(e));
  }

  /* Canvas Tool nodes bound to an LLM as resources (shift-drag). These are
     the "tools" attachment that sits beside the built-in tool chips. */
  function toolBindingsFor(nodeId) {
    const state = getState();
    if (!state) return [];
    return state.edges.filter((e) => {
      if (!e || e.kind !== 'resource' || e.to !== nodeId) return false;
      const src = state.nodes.find((n) => n.id === e.from);
      return src && src.type === 'tool';
    });
  }

  /* An LLM loops only when something is attached: built-in tools, canvas
     Tool bindings, MCP services, or skills. */
  function llmHasAttachments(node) {
    const c = node.config || {};
    return !!(c.tools && c.tools.length) || !!(c.mcp && c.mcp.length)
      || !!(c.skills && c.skills.length) || toolBindingsFor(node.id).length > 0;
  }

  /* ---------------- graph snapshot / serialization ---------------- */
  function currentSnapshot() {
    const state = getState();
    return {
      name: state.name,
      schema: state.schema,
      breakpoints: [...state.breakpoints],
      nodes: state.nodes,
      edges: state.edges,
    };
  }

  function snapshotJson(s) {
    return JSON.stringify({
      meta: { app: 'agent-graph-studio', version: 2, exported: new Date().toISOString() },
      name: s.name,
      schema: s.schema,
      breakpoints: [...(s.breakpoints || [])],
      nodes: s.nodes,
      edges: s.edges,
    }, null, 2);
  }

  function graphJson() {
    return snapshotJson(currentSnapshot());
  }

  /* ---------------- import / normalization ---------------- */
  function normalizeGraph(data) {
    if (!data || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) return null;
    const remaps = [];
    const nodes = [];
    const ids = new Set();
    for (const raw of data.nodes) {
      /* Legacy types retire into the LLM node: an `agent` keeps its model,
         tools and iteration cap (plus the definition reference, if any) and
         gains the LLM input/prompt fields; a `subgraph` has no LLM meaning
         and is dropped, taking its edges with it below. */
      let type = raw && raw.type;
      let rawConfig = raw && raw.config;
      if (type === 'subgraph') continue;
      if (type === 'agent') {
        type = 'llm';
        rawConfig = {
          ...(rawConfig || {}),
          system: String((rawConfig && rawConfig.systemOverride) || 'You are a helpful assistant.'),
        };
        delete rawConfig.systemOverride;
        delete rawConfig.roleOverride;
      }
      if (!raw || !NODE_TYPES[type] || ids.has(String(raw.id))) continue;
      const id = String(raw.id || uid(type));
      ids.add(id);
      const config = { ...defaultConfig(type), ...(rawConfig || {}) };
      if (type === 'llm') AGS.domain.models.migrateNodeModel(type, config, remaps);
      if (type === 'router') {
        config.routes = (Array.isArray(config.routes) ? config.routes : [])
          .filter((r) => r && r.id)
          .map((r) => ({ id: String(r.id), label: String(r.label ?? 'route'), expr: String(r.expr ?? 'True') }));
      }
      nodes.push({ id, type, x: Number(raw.x) || 0, y: Number(raw.y) || 0, config });
    }
    if (!nodes.length) return null;

    const edges = [];
    for (const raw of data.edges) {
      if (!raw || !ids.has(String(raw.to))) continue;
      const fromId = String(raw.from);
      if (!ids.has(fromId)) {
        // Output-template bindings reference a template id, not a canvas node;
        // any other missing endpoint is a broken reference and still drops.
        if (String(raw.kind) !== 'resource' || String(raw.label) !== 'template') continue;
        edges.push({
          id: String(raw.id || uid('e')), from: fromId, to: String(raw.to),
          fromPort: null, kind: 'resource', label: 'template',
        });
        continue;
      }
      const fromPort = raw.fromPort ? String(raw.fromPort) : null;
      if (fromPort) {
        const from = nodes.find((n) => n.id === String(raw.from));
        if (!from || from.type !== 'router' || !from.config.routes.some((r) => r.id === fromPort)) continue;
      }
      edges.push({
        id: String(raw.id || uid('e')),
        from: String(raw.from),
        to: String(raw.to),
        fromPort,
        kind: raw.kind === 'resource' ? 'resource' : 'flow',
        label: raw.label ? String(raw.label) : undefined,
      });
    }
    const schema = [];
    for (const raw of Array.isArray(data.schema) ? data.schema : []) {
      if (!raw || !raw.key) continue;
      const key = AGS.domain.exporter.ident(raw.key, 'field');
      if (schema.some((c) => c.key === key)) continue;
      schema.push({
        key,
        type: SCHEMA_TYPES.includes(raw.type) ? raw.type : 'any',
        reducer: ['add', 'add_messages'].includes(raw.reducer) ? raw.reducer : null,
      });
    }
    if (!schema.length) schema.push(...clone(DEFAULT_SCHEMA));
    if (!schema.some((c) => c.key === 'messages')) schema.unshift({ key: 'messages', type: 'messages', reducer: 'add_messages' });

    const breakpoints = (Array.isArray(data.breakpoints) ? data.breakpoints : [])
      .map(String).filter((id) => ids.has(id));

    return { name: String(data.name || 'untitled'), nodes, edges, schema, breakpoints, remaps };
  }

  AGS.domain.graph = {
    configure,
    defaultConfig,
    mkNode,
    normalizeAgentDef,
    llmSeedFromDef,
    seedGraph,
    isTemplateBinding,
    templateBindingsFor,
    toolBindingsFor,
    llmHasAttachments,
    currentSnapshot,
    snapshotJson,
    graphJson,
    normalizeGraph,
  };
})(globalThis.AGS = globalThis.AGS || {});
