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
    const params = d.params && typeof d.params === 'object' && !Array.isArray(d.params)
      ? Object.fromEntries(Object.entries(d.params).filter(([, v]) => typeof v === 'string' && v.trim()).map(([k, v]) => [k, v.trim()]))
      : {};
    return {
      id: typeof d.id === 'string' && d.id ? d.id : '',
      name: typeof d.name === 'string' ? d.name : '',
      department: typeof d.department === 'string' ? d.department : '',
      description: typeof d.description === 'string' ? d.description : '',
      role: typeof d.role === 'string' ? d.role : '',
      system: typeof d.system === 'string' ? d.system : '',
      /* overviewSystem replaces the collapsed single-node view's prompt only
         (department overview / agent cards); the full agent subgraph keeps
         the template's per-step systems. Instance fields override template
         ones is the rule this field lets a def follow without rewriting the
         template's steps. */
      overviewSystem: typeof d.overviewSystem === 'string' ? d.overviewSystem : '',
      model: typeof d.model === 'string' ? d.model : '',
      tools: stringList(d.tools),
      skills: stringList(d.skills),
      mcp: stringList(d.mcp),
      maxIterations: Number.isFinite(d.maxIterations) && d.maxIterations >= 1 ? Math.round(d.maxIterations) : 1,
      maxTokens: Number.isFinite(d.maxTokens) && d.maxTokens >= 64 ? Math.round(d.maxTokens) : 0,
      writes: stringList(d.writes),
      contextKeys: stringList(d.contextKeys),
      supervises: stringList(d.supervises),
      dispatchesTo: stringList(d.dispatchesTo),
      maxDispatches: Number.isFinite(d.maxDispatches) && d.maxDispatches > 0
        ? Math.round(d.maxDispatches)
        : 0,
      memory,
      files,
      template: typeof d.template === 'string' && d.template.trim() ? d.template.trim() : null,
      params,
      coordination: {
        dispatchesTo: stringList(coord.dispatchesTo),
        reportsTo: typeof coord.reportsTo === 'string' && coord.reportsTo.trim() ? coord.reportsTo.trim() : null,
        advises: stringList(coord.advises),
      },
    };
  }

  /* Agent templates: parameterized skeletons (a generic researcher, a generic
     critic). A template declares `params` and a `steps` array whose system
     prompts, skills, memory thread and file paths may carry {{param}} or
     {{param:slug}} placeholders. An instance binds a template and its param
     values; resolveAgentDef expands it into `steps` — the LLM seeds that
     make up the agent's own graph. Instance fields override template ones.
     A flat definition (no template, or an unknown one) resolves to a single
     step, so definitions written before templates keep working unchanged. */
  function paramSlug(value) {
    return String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }
  function substituteParams(value, params) {
    if (typeof value !== 'string') return value;
    return value.replace(/\{\{([A-Za-z0-9_-]+)(:slug)?\}\}/g, (match, name, slug) => {
      const v = params ? params[name] : undefined;
      if (typeof v !== 'string' || !v) return match;
      return slug ? paramSlug(v) : v;
    });
  }
  function substituteList(list, params) {
    return Array.isArray(list) ? list.filter((v) => typeof v === 'string' && v.trim()).map((v) => substituteParams(v.trim(), params)) : [];
  }
  function substituteFiles(files, params) {
    return Array.isArray(files) ? files.filter((f) => f && typeof f === 'object' && typeof f.path === 'string' && f.path.trim() && FILE_PURPOSES.includes(f.purpose)).map((f) => ({ path: substituteParams(f.path.trim(), params), purpose: f.purpose })) : [];
  }
  function substituteMemory(memory, params) {
    if (!memory || typeof memory !== 'object' || typeof memory.threadId !== 'string' || !memory.threadId.trim()) return null;
    return { backend: MEMORY_BACKENDS.includes(memory.backend) ? memory.backend : 'memory', threadId: substituteParams(memory.threadId.trim(), params) };
  }
  function resolveAgentDef(def, templates) {
    const d = normalizeAgentDef(def);
    const tpl = d.template && Array.isArray(templates)
      ? templates.find((t) => t && t.parsed !== false && t.id === d.template && Array.isArray(t.steps) && t.steps.length) || null
      : null;
    if (!tpl) {
      return { ...d, steps: [llmSeedFromDef(d)] };
    }
    const steps = tpl.steps.map((raw) => {
      const s = raw && typeof raw === 'object' ? raw : {};
      const tools = stringList(s.tools).length ? stringList(s.tools) : stringList(tpl.tools).length ? stringList(tpl.tools) : d.tools;
      const skills = substituteList(s.skills, d.params).length ? substituteList(s.skills, d.params) : substituteList(tpl.skills, d.params);
      const seed = {
        title: substituteParams(typeof s.title === 'string' && s.title.trim() ? s.title.trim() : d.name || d.id, d.params),
        systemSource: 'inline',
      };
      const system = substituteParams(typeof s.system === 'string' ? s.system : (typeof tpl.system === 'string' ? tpl.system : ''), d.params);
      if (system) seed.system = system;
      const model = typeof s.model === 'string' && s.model ? s.model : (d.model || (typeof tpl.model === 'string' ? tpl.model : ''));
      if (model) seed.model = model;
      if (tools.length) seed.tools = tools;
      if (skills.length) seed.skills = skills;
      if (d.skills.length) seed.skills = [...new Set([...(seed.skills || []), ...d.skills])];
      if (stringList(s.mcp).length) seed.mcp = stringList(s.mcp);
      else if (stringList(tpl.mcp).length) seed.mcp = stringList(tpl.mcp);
      if (d.mcp.length) seed.mcp = [...new Set([...(seed.mcp || []), ...d.mcp])];
      const mi = Number.isFinite(s.maxIterations) && s.maxIterations >= 1 ? Math.round(s.maxIterations) : Number.isFinite(tpl.maxIterations) && tpl.maxIterations >= 1 ? Math.round(tpl.maxIterations) : d.maxIterations;
      if (mi > 1) seed.maxIterations = mi;
      const mt = Number.isFinite(s.maxTokens) && s.maxTokens >= 64 ? Math.round(s.maxTokens) : d.maxTokens;
      if (mt >= 64) seed.maxTokens = mt;
      return seed;
    });
    return {
      ...d,
      steps,
      memory: d.memory || substituteMemory(tpl.memory, d.params),
      files: d.files.length ? d.files : substituteFiles(tpl.files, d.params),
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
    if (d.maxTokens >= 64) seed.maxTokens = d.maxTokens;
    if (d.writes.length) seed.writes = d.writes;
    if (d.contextKeys.length) seed.contextKeys = d.contextKeys;
    if (d.dispatchesTo.length) seed.dispatchesTo = d.dispatchesTo;
    if (d.maxDispatches) seed.maxDispatches = d.maxDispatches;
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
    resolveAgentDef,
    substituteParams,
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
