/* Graph mutations; DOM, rendering, lookups, and persistence are injected. */
(function (AGS) {
  'use strict';
  AGS.domain = AGS.domain || {};
  const { clone, uid } = AGS.core.util;
  const { state } = AGS.core.store;
  const { mkNode } = AGS.domain.graph;
  const { NODE_TYPES, hasInput, hasOutput } = AGS.domain.vocabulary;

  let fx = {
    renderAll() {},
    renderEdges() {},
    renderInspector() {},
    setSelection() {},
    saveStateSoon() {},
    saveState() {},
    log() {},
    toast() {},
    agentComponentById() { return null; },
    outputTemplateById() { return null; },
  };

  function configure(effects = {}) {
    fx = { ...fx, ...effects };
  }

  const nodeById = (id) => state.nodes.find((n) => n.id === id);

  function addNodeWith(type, x, y, overrides = {}) {
    const node = mkNode(type, Math.round(x), Math.round(y), uid(type), overrides);
    state.nodes.push(node);
    state.selection = { kind: 'node', id: node.id };
    fx.log(`Added node "${node.config.title}"`, 'ok');
    fx.renderAll();
    fx.saveStateSoon();
    return node;
  }

  function addNode(type, x, y) {
    return addNodeWith(type, x, y);
  }

  /* Drop an agent definition onto an existing LLM node: the definition's
     values are copied in (system prompt, model, tools, skills, iteration
     cap), so the node keeps its id, title, position and edges. */
  function applyAgentDef(nodeId, agentId) {
    const def = fx.agentComponentById(agentId);
    if (!def) return fx.toast(`Agent component "${agentId}" is not loaded`, true);
    if (def.parsed === false) return fx.toast('That agent definition could not be parsed', true);
    const node = state.nodes.find(n => n.id === nodeId);
    if (!node || node.type !== 'llm') return fx.toast('Drop the agent definition on an LLM node', true);
    const prior = node.config.agentId;
    node.config.agentId = def.id;
    if (def.system) {
      node.config.system = def.system;
      node.config.systemSource = 'inline';
    }
    if (def.model) node.config.model = def.model;
    if (Array.isArray(def.tools)) node.config.tools = def.tools.slice();
    if (Array.isArray(def.skills)) node.config.skills = def.skills.slice();
    if (def.maxIterations != null) node.config.maxIterations = def.maxIterations;
    if (prior && prior !== def.id) {
      fx.log(`Replaced definition "${prior}" with "${def.id}" on "${node.config.title}"`, 'ok');
    } else {
      fx.log(`Applied agent definition "${def.id}" to "${node.config.title}"`, 'ok');
    }
    fx.toast(`Seeded from ${def.name || def.id}`);
    fx.saveState();
    fx.renderAll();
    return node;
  }

  function addEdge(fromId, fromPort, toId, kind = 'flow') {
    if (fromId === toId) return fx.toast('A node cannot connect to itself', true);
    const from = nodeById(fromId);
    const to = nodeById(toId);
    if (!from || !to) return;
    /* A binding does not flow: a resource node (Checkpointer, Tool) attaches
       to a target with an input port, even when the resource itself has no
       output port (Memory) — only flow edges need both ends. */
    if (kind === 'resource' ? !hasInput(to.type) : !hasOutput(from.type) || !hasInput(to.type)) return fx.toast('Invalid port direction', true);
    const exists = state.edges.some((e) => e.from === fromId && e.to === toId && (e.fromPort || null) === (fromPort || null));
    if (exists) return fx.toast('That connection already exists', true);
    const isResource = kind === 'resource';
    state.edges.push({
      id: uid('e'), from: fromId, to: toId, fromPort: fromPort || null, kind: isResource ? 'resource' : 'flow',
      label: isResource ? (from.type === 'memory' ? 'checkpoint' : from.type === 'tool' && to.type === 'llm' ? 'tools' : 'binding') : undefined,
    });
    fx.renderEdges();
    fx.saveStateSoon();
    fx.log(`Connected ${from.config.title} \u2192 ${to.config.title}${isResource ? ' (binding)' : ''}`, 'ok');
  }

  function bindTemplate(toId, templateId) {
    const to = nodeById(toId);
    if (!to) return fx.toast('Drop the template on a canvas node', true);
    if (to.type !== 'file') return fx.toast('Output templates bind to File components \u2014 drop the card on a File node', true);
    const tpl = fx.outputTemplateById(templateId);
    if (tpl && tpl.parsed === false) return fx.toast('That template file could not be parsed', true);
    if (state.edges.some((e) => e.kind === 'resource' && e.from === templateId && e.to === toId)) {
      return fx.toast(`"${templateId}" is already bound to this node`, true);
    }
    const edge = { id: uid('e'), from: templateId, to: toId, fromPort: null, kind: 'resource', label: 'template' };
    state.edges.push(edge);
    fx.setSelection('node', toId);
    fx.renderEdges();
    fx.saveStateSoon();
    fx.log(`Bound output template "${templateId}" to "${to.config.title}"`, 'ok');
    fx.toast(`Bound ${templateId} to ${to.config.title}`);
  }

  function unbindTemplate(edgeId) {
    const edge = state.edges.find((e) => e.id === edgeId);
    if (!edge) return;
    state.edges = state.edges.filter((e) => e.id !== edge.id);
    delete state.edgeStatus[edge.id];
    fx.setSelection('node', edge.to);
    fx.renderEdges();
    fx.saveStateSoon();
    fx.log(`Removed output template "${edge.from}" from ${nodeById(edge.to)?.config.title || edge.to}`, 'warn');
    fx.toast(`Unbound ${edge.from}`);
  }

  function deleteNode(id) {
    const node = nodeById(id);
    state.nodes = state.nodes.filter((n) => n.id !== id);
    state.edges = state.edges.filter((e) => e.from !== id && e.to !== id);
    delete state.nodeStatus[id];
    state.selection = { kind: null, id: null };
    fx.renderAll();
    fx.saveStateSoon();
    if (node) fx.log(`Deleted node "${node.config.title}"`, 'warn');
  }

  function deleteEdge(id) {
    const edge = state.edges.find((e) => e.id === id);
    state.edges = state.edges.filter((e) => e.id !== id);
    delete state.edgeStatus[id];
    state.selection = { kind: null, id: null };
    fx.renderAll();
    fx.saveStateSoon();
    if (edge) {
      const from = nodeById(edge.from);
      const to = nodeById(edge.to);
      fx.log(`Deleted edge ${from ? from.config.title : edge.from} \u2192 ${to ? to.config.title : edge.to}`, 'warn');
    }
  }

  function deleteSelection() {
    if (state.selection.kind === 'node') deleteNode(state.selection.id);
    else if (state.selection.kind === 'edge') deleteEdge(state.selection.id);
  }

  function duplicateNode(node) {
    const copy = clone(node);
    copy.id = uid(node.type);
    copy.x = node.x + 32;
    copy.y = node.y + 32;
    copy.config.title = `${node.config.title} copy`;
    if (Array.isArray(copy.config.routes)) {
      copy.config.routes = copy.config.routes.map((r) => ({ ...r, id: uid('r') }));
    }
    state.nodes.push(copy);
    state.selection = { kind: 'node', id: copy.id };
    fx.renderAll();
    fx.saveStateSoon();
    fx.toast(`Duplicated ${node.config.title}`);
    return copy;
  }

  AGS.domain.mutations = {
    configure,
    addNodeWith,
    addNode,
    applyAgentDef,
    addEdge,
    bindTemplate,
    unbindTemplate,
    deleteNode,
    deleteEdge,
    deleteSelection,
    duplicateNode,
  };
})(globalThis.AGS = globalThis.AGS || {});
