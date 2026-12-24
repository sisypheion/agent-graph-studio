/* Copilot graph tools, node-reference resolution and snapshots. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};
  AGS.features.copilot = AGS.features.copilot || {};

  const { clone, uid } = AGS.core.util;
  const { state } = AGS.core.store;
  const { graphJson, mkNode } = AGS.domain.graph;
  const { NODE_TYPES, hasInput, hasOutput, humanPrompt } = AGS.domain.vocabulary;
  const { SCHEMA_TYPES } = AGS.domain.schema;
  const { freeSpot, tidy } = AGS.domain.layout;
  const { addEdge, deleteNode } = AGS.domain.mutations;
  const { ident } = AGS.domain.exporter;
  const { validateGraph } = AGS.domain.validate;

  const nodeById = (id) => state.nodes.find((n) => n.id === id);

  let copilotLastNew = null;

  let fx = {
    renderAll() { AGS.ui.render.renderAll(); },
    saveState() { AGS.core.store.saveState(); },
    saveStateSoon() { AGS.core.store.saveStateSoon(); },
    log(...args) { AGS.ui.console.log(...args); },
    toast(...args) { AGS.ui.console.toast(...args); },
    setGraphName(name) {
      const el = AGS.core.dom.graphNameEl;
      if (el) el.value = name;
    },
    templateList() {
      if (!AGS.features.templates) return [];
      return AGS.features.templates.templateList();
    },
    loadTemplate(id) {
      if (AGS.features.templates) AGS.features.templates.loadTemplate(id);
    },
  };

  function configure(effects = {}) {
    fx = { ...fx, ...effects };
  }

  function resetLastNew() {
    copilotLastNew = null;
  }

  function snapshotGraph() {
    const g = JSON.parse(graphJson());
    delete g.meta;
    return g;
  }

  function restoreSnapshot(snap) {
    state.name = snap.name;
    state.nodes = clone(snap.nodes);
    state.edges = clone(snap.edges);
    state.schema = clone(snap.schema);
    state.breakpoints = new Set(snap.breakpoints || []);
    state.selection = { kind: null, id: null };
    state.nodeStatus = {};
    state.edgeStatus = {};
    state.nodeOutput = {};
    fx.setGraphName(state.name);
    fx.renderAll();
    fx.saveState();
  }

  function resolveNodeRef(ref) {
    const q = String(ref || '').trim().replace(/^["']|["']$/g, '');
    if (!q) return { error: 'empty node reference' };
    if (q === '@new') {
      const node = copilotLastNew ? nodeById(copilotLastNew) : null;
      return node ? { node } : { error: 'no node was added by the previous call' };
    }
    const direct = nodeById(q);
    if (direct) return { node: direct };
    const low = q.toLowerCase().replace(/^the\s+/, '');
    let hits = state.nodes.filter((n) => n.config.title.toLowerCase() === low);
    if (!hits.length) hits = state.nodes.filter((n) => n.config.title.toLowerCase().startsWith(low));
    if (!hits.length) hits = state.nodes.filter((n) => n.config.title.toLowerCase().includes(low));
    if (hits.length === 1) return { node: hits[0] };
    if (hits.length > 1) return { error: `"${q}" is ambiguous: ${hits.map((n) => n.config.title).join(', ')}` };
    return { error: `no node matches "${q}"` };
  }

  const COPILOT_TOOLS = {
    add_node(args) {
      const type = String(args.type || '').toLowerCase();
      if (!NODE_TYPES[type]) throw new Error(`unknown node type "${args.type}"`);
      let anchor = null;
      if (args.after) {
        const hit = resolveNodeRef(args.after);
        if (hit.error) throw new Error(hit.error);
        anchor = hit.node;
      }
      const pos = freeSpot(anchor);
      const overrides = args.title ? { title: String(args.title) } : {};
      if (type === 'human') {
        const given = typeof args.prompt === 'string' ? args.prompt.trim().slice(0, 240) : '';
        overrides.prompt = given || humanPrompt(anchor ? anchor.config.title : '');
      }
      const node = mkNode(type, pos.x, pos.y, uid(type), overrides);
      state.nodes.push(node);
      copilotLastNew = node.id;
      state.selection = { kind: 'node', id: node.id };
      fx.renderAll();
      fx.saveStateSoon();
      fx.log(`Copilot added "${node.config.title}" (${type})`, 'ok');
      return `added "${node.config.title}" (${type}) at ${pos.x},${pos.y}`;
    },

    connect(args) {
      const a = resolveNodeRef(args.from);
      const b = resolveNodeRef(args.to);
      if (a.error) throw new Error(a.error);
      if (b.error) throw new Error(b.error);
      const from = a.node;
      const to = b.node;
      if (from.id === to.id) throw new Error('a node cannot connect to itself');
      if (!hasOutput(from.type)) throw new Error(`"${from.config.title}" has no output port`);
      if (!hasInput(to.type)) throw new Error(`"${to.config.title}" has no input port`);
      let port = null;
      let portLabel = '';
      if (from.type === 'router') {
        const routes = from.config.routes || [];
        if (args.port) {
          const route = routes.find((r) => r.id === args.port || r.label.toLowerCase() === String(args.port).toLowerCase());
          if (!route) throw new Error(`router "${from.config.title}" has no branch "${args.port}"`);
          port = route.id;
          portLabel = route.label;
        } else if (routes.length) {
          port = routes[0].id;
          portLabel = routes[0].label;
        } else {
          throw new Error(`router "${from.config.title}" has no branches`);
        }
      }
      const exists = state.edges.some((e) => e.from === from.id && e.to === to.id && (e.fromPort || null) === (port || null));
      if (exists) throw new Error(`"${from.config.title}" -> "${to.config.title}" already exists`);
      const kind = args.kind === 'resource' || to.type === 'memory' || from.type === 'tool' ? 'resource' : 'flow';
      addEdge(from.id, port, to.id, kind);
      return `connected "${from.config.title}" -> "${to.config.title}"${portLabel ? ` on branch "${portLabel}"` : ''}`;
    },

    rename_node(args) {
      const hit = resolveNodeRef(args.node);
      if (hit.error) throw new Error(hit.error);
      const node = hit.node;
      const old = node.config.title;
      const name = String(args.name || '').trim();
      if (!name) throw new Error('a new name is required');
      node.config.title = name;
      fx.renderAll();
      fx.saveStateSoon();
      fx.log(`Copilot renamed "${old}" to "${name}"`, 'ok');
      return `renamed "${old}" to "${name}"`;
    },

    rename_graph(args) {
      const name = String(args.name || '').trim();
      if (!name) throw new Error('a new graph name is required');
      state.name = name;
      fx.setGraphName(name);
      fx.saveStateSoon();
      fx.log(`Copilot renamed the graph to "${name}"`, 'ok');
      return `graph renamed to "${name}"`;
    },

    delete_node(args) {
      const hit = resolveNodeRef(args.node);
      if (hit.error) throw new Error(hit.error);
      const title = hit.node.config.title;
      deleteNode(hit.node.id);
      return `deleted "${title}" and its connections`;
    },

    add_channel(args) {
      const key = ident(args.key, 'field');
      if (state.schema.some((c) => c.key === key)) throw new Error(`state channel "${key}" already exists`);
      const type = SCHEMA_TYPES.includes(args.type) ? args.type : 'str';
      const reducer = ['add', 'add_messages'].includes(args.reducer) ? args.reducer : null;
      state.schema.push({ key, type, reducer });
      fx.renderAll();
      fx.saveStateSoon();
      fx.log(`Copilot added state channel "${key}" (${type}${reducer ? `, ${reducer}` : ''})`, 'ok');
      return `added state channel "${key}" (${type}${reducer ? `, ${reducer}` : ''})`;
    },

    set_breakpoint(args) {
      const hit = resolveNodeRef(args.node);
      if (hit.error) throw new Error(hit.error);
      const on = args.on !== false;
      if (on) state.breakpoints.add(hit.node.id);
      else state.breakpoints.delete(hit.node.id);
      fx.renderAll();
      fx.saveStateSoon();
      fx.log(`Copilot ${on ? 'set' : 'removed'} breakpoint ${on ? 'before' : 'on'} "${hit.node.config.title}"`, 'ok');
      return `${on ? 'set breakpoint before' : 'removed breakpoint from'} "${hit.node.config.title}"`;
    },

    load_template(args) {
      const list = typeof fx.templateList === 'function' ? fx.templateList() : [];
      const tpl = list.find((t) => t.id === args.id);
      if (!tpl) throw new Error(`unknown template "${args.id}"`);
      fx.loadTemplate(args.id);
      copilotLastNew = null;
      return `loaded "${tpl.title}"`;
    },

    tidy() {
      tidy();
      fx.saveStateSoon();
      return 're-arranged the nodes and fitted the view';
    },

    validate() {
      const issues = validateGraph();
      const errors = issues.filter((i) => i.level === 'error').length;
      return `${issues.length} finding${issues.length === 1 ? '' : 's'}, ${errors} error${errors === 1 ? '' : 's'}`;
    },
  };

  function runCopilotTool(name, args) {
    const tool = COPILOT_TOOLS[name];
    if (!tool) return { ok: false, message: `unknown tool "${name}"` };
    try {
      return { ok: true, message: tool(args || {}) };
    } catch (err) {
      return { ok: false, message: err.message || String(err) };
    }
  }

  AGS.features.copilot.tools = {
    configure,
    COPILOT_TOOLS,
    resolveNodeRef,
    runCopilotTool,
    snapshotGraph,
    restoreSnapshot,
    resetLastNew,
  };
})(globalThis.AGS = globalThis.AGS || {});
