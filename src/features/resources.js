/* Resource palette: output templates, agent components, and designs. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};

  const { esc } = AGS.core.util;
  const { state } = AGS.core.store;
  const { NODE_TYPES } = AGS.domain.vocabulary;
  const { addNodeWith, addEdge } = AGS.domain.mutations;
  const { templateBindingsFor, normalizeGraph } = AGS.domain.graph;
  const servedGraph = AGS.features.servedGraph;
  const ICONS = AGS.ui.icons;
  const paletteUi = AGS.ui.palette;
  const consoleUi = AGS.ui.console;
  const dom = AGS.core.dom;

  let fx = {
    libraryAll() { return []; },
    openLibraryGraph() {},
    applyGraph() {},
  };
  function configure(effects = {}) { fx = { ...fx, ...effects }; }

  /* Palette drops: an agent card constructs the agent's own graph at the
     drop point — its LLM steps in sequence, with memory, Tool and File
     nodes attached as resources — minus Start/End, which belong to the
     working graph. The user draws flow edges into and out of the chain.
     Dropped onto an LLM node it expands that node into the chain instead
     (see expandAgentIntoNode). Nodes are self-contained afterwards. */
  /* Insert a built agent graph (minus Start/End) at (x, y), first step at
     the anchor. Returns the inserted first/last step nodes, or null. */
  function insertAgentGraph(graph, x, y) {
    const steps = graph.nodes.filter((n) => n.type === 'llm');
    if (!steps.length) return null;
    const dx = Math.round(x) - steps[0].x;
    const dy = Math.round(y) - steps[0].y;
    const placed = new Map(); // template-graph id -> inserted node (ids are minted by addNodeWith)
    const insert = (n) => {
      const node = addNodeWith(n.type, n.x + dx, n.y + dy, { ...n.config });
      placed.set(n.id, node);
      return node;
    };
    /* Attachments first, steps last so the first step ends up selected. */
    for (const n of graph.nodes.filter((n) => n.type !== 'llm' && n.type !== 'start' && n.type !== 'end')) insert(n);
    for (const n of steps) insert(n);
    const terminal = new Set(graph.nodes.filter((n) => n.type === 'start' || n.type === 'end').map((n) => n.id));
    for (const e of graph.edges) {
      if (terminal.has(e.from) || terminal.has(e.to)) continue;
      const from = placed.get(e.from);
      const to = placed.get(e.to);
      if (from && to) addEdge(from.id, e.fromPort || null, to.id, e.kind);
    }
    return { first: placed.get(steps[0].id), last: placed.get(steps[steps.length - 1].id), steps: steps.length };
  }

  function addAgentNode(agentId, x, y) {
    const def = agentComponentById(agentId);
    if (!def) return consoleUi.toast(`Agent component "${agentId}" is not loaded`, true);
    if (def.parsed === false) return consoleUi.toast('That agent definition could not be parsed', true);
    const graph = AGS.domain.departments.agentGraphFromDef(def, AGENT_TEMPLATES);
    if (!graph) return consoleUi.toast(`Agent "${agentId}" has no steps to place`, true);
    const inserted = insertAgentGraph(graph, x, y);
    if (!inserted) return consoleUi.toast(`Agent "${agentId}" has no steps to place`, true);
    consoleUi.log(`Added agent graph "${def.name || def.id}" (${inserted.steps} steps, ${graph.nodes.length - inserted.steps - 2} attachments) from definition "${def.id}"`, 'ok');
    consoleUi.toast(`Added agent graph ${def.name || def.id}`);
    return inserted.first;
  }

  /* Drop an agent onto an existing LLM node. Flat definitions apply as
     config (the node stays one node); a multi-step agent expands the node
     into its step chain at the node's position, rewiring the node's flow
     edges onto the first and last steps. */
  function expandAgentIntoNode(nodeId, agentId) {
    const def = agentComponentById(agentId);
    if (!def) return consoleUi.toast(`Agent component "${agentId}" is not loaded`, true);
    if (def.parsed === false) return consoleUi.toast('That agent definition could not be parsed', true);
    const graph = AGS.domain.departments.agentGraphFromDef(def, AGENT_TEMPLATES);
    const steps = graph && graph.nodes.filter((n) => n.type === 'llm');
    if (!steps || steps.length <= 1) {
      AGS.domain.mutations.applyAgentDef(nodeId, agentId);
      return;
    }
    const target = AGS.core.store.state.nodes.find((n) => n.id === nodeId);
    if (!target || target.type !== 'llm') return consoleUi.toast('Drop the agent definition on an LLM node', true);
    const { state } = AGS.core.store;
    const incoming = state.edges.filter((e) => e.kind === 'flow' && e.to === nodeId);
    const outgoing = state.edges.filter((e) => e.kind === 'flow' && e.from === nodeId);
    const at = { x: target.x, y: target.y };
    AGS.domain.mutations.deleteNode(nodeId);
    const inserted = insertAgentGraph(graph, at.x, at.y);
    if (!inserted) return;
    for (const e of incoming) addEdge(e.from, e.fromPort || null, inserted.first.id, 'flow');
    for (const e of outgoing) addEdge(inserted.last.id, e.fromPort || null, e.to, 'flow');
    consoleUi.log(`Expanded LLM "${target.config.title}" into agent graph "${def.name || def.id}" (${inserted.steps} steps)`, 'ok');
    consoleUi.toast(`Expanded into agent graph ${def.name || def.id}`);
    return inserted.first;
  }

  async function openServedDesign(name) {
    const graphName = String(name || '').trim();
    if (!graphName) return;
    if (state.running) {
      consoleUi.toast('Stop the running graph first', true);
      return;
    }
    if (!confirm(`Open "${graphName}" in the editor? This replaces the graph on the canvas. Use Save back to write changes to the served file, or save to the library / download.`)) return;
    let payload = null;
    try {
      const res = await fetch(`/components/subgraphs/${encodeURIComponent(graphName)}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      payload = await res.json();
    } catch (err) {
      consoleUi.log(`Could not open served graph "${graphName}": ${err.message}`, 'warn');
      consoleUi.toast(`Could not open ${graphName}`, true);
      return;
    }
    const graph = normalizeGraph(payload && payload.graph);
    if (!graph) {
      consoleUi.toast(`Served graph "${graphName}" could not be normalized`, true);
      return;
    }
    graph.remaps.forEach((r) => consoleUi.log(`Model remap: "${r.from}" -> "${r.to}"`, 'warn'));
    fx.applyGraph(graph);
    servedGraph.setTarget(String((payload && payload.name) || graphName));
    consoleUi.log(`Opened "${graph.name}" from served finance graphs (${graph.nodes.length} nodes)`, 'ok');
    consoleUi.toast(`Opened ${graph.name}`);
  }

  function openDesignCard(card) {
    if (card.dataset.designSource === 'library') {
      const id = card.dataset.designId || '';
      const entry = fx.libraryAll().find((e) => e && (e.id === id || (!id && String(e.name) === card.dataset.design)));
      if (!entry) return consoleUi.toast('That saved design is no longer in the library', true);
      return fx.openLibraryGraph(entry.id || id);
    }
    return openServedDesign(card.dataset.design);
  }

  /* ============================================================
     output templates (serve.py GET /output-templates)
     ============================================================ */
  const TEMPLATE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5h8.5L19 8v12.5H6z"/><path d="M14 3.5V8h5"/><path d="M9 13h7"/><path d="M9 16.5h4.5"/></svg>';
  let OUTPUT_TEMPLATES = null; // null = not fetched yet; [] = fetched and empty

  function outputTemplateById(id) {
    return (OUTPUT_TEMPLATES || []).find((t) => t.id === id) || null;
  }

  function templateFormat(t) {
    const fmt = String(t.format || '');
    if (fmt === 'markdown' || fmt === 'json') return fmt;
    return t.markdown ? 'markdown' : t.json ? 'json' : null;
  }

  function templateCardDesc(t) {
    const text = String(t.description || '').replace(/\s+/g, ' ').trim();
    return text.length > 96 ? `${text.slice(0, 95)}\u2026` : text;
  }

  function outputTemplateDesc(t) {
    return t.parsed === false ? 'Unreadable template file — treated as unknown' : templateCardDesc(t) || 'Output template';
  }

  function templatesGroupHtml() {
    if (!OUTPUT_TEMPLATES) return '';
    const cards = OUTPUT_TEMPLATES.map((t) => {
      const broken = t.parsed === false;
      const idName = String(t.id || 'unknown');
      const fmt = broken ? null : templateFormat(t);
      return `<div class="palette-card tpl-card${broken ? ' is-off' : ''}"${broken ? '' : ` draggable="true" data-template="${esc(idName)}" role="button" tabindex="0" aria-label="${esc(idName)} output template"`} data-tip="${broken ? 'Template file could not be parsed' : esc(idName) + ' — drag onto a File component to bind it'}">
        <span class="palette-icon" style="--c:#a78bfa">${TEMPLATE_ICON}</span>
        <span class="palette-text"><span class="palette-name tpl-name">${esc(idName)}${fmt ? `<i class="tpl-chip">${esc(fmt)}</i>` : ''}</span><span class="palette-desc">${esc(outputTemplateDesc(t))}</span></span>
      </div>`;
    }).join('');
    return `<div class="palette-group tpl-group" id="palette-templates">
      <div class="tpl-head">Output templates</div>
      ${cards || '<p class="tpl-empty">Output templates unavailable</p>'}
    </div>`;
  }

  function bindTemplateCards() {
    dom.paletteEl.querySelectorAll('.tpl-card[data-template]').forEach((card) => {
      paletteUi.activateOnEnter(card);
      card.addEventListener('click', () => {
        /* Keyboard path: a template cannot be "added" from the palette — it
           binds to an existing File component via drag. Say so instead of silence. */
        consoleUi.toast('Drop the template on a File component to bind it', true);
      });
      card.addEventListener('dragstart', (ev) => {
        ev.dataTransfer.setData('text/x-template', card.dataset.template);
        ev.dataTransfer.setData('text/plain', card.dataset.template);
        ev.dataTransfer.effectAllowed = 'copyLink';
        card.classList.add('dragging');
      });
      card.addEventListener('dragend', () => card.classList.remove('dragging'));
    });
  }

  async function loadOutputTemplates() {
    if (location.protocol === 'file:') return;
    let templates = [];
    try {
      const res = await fetch('/output-templates', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data && Array.isArray(data.templates)) {
        templates = data.templates.filter((t) => t && typeof t === 'object' && (t.parsed === false || (typeof t.id === 'string' && t.id)));
      }
    } catch {
      /* no route (an old serve.py) or a bad payload: the palette group renders
         the "unavailable" hint instead — the studio keeps working. */
    }
    OUTPUT_TEMPLATES = templates;
    paletteUi.renderPalette(); /* re-renders and re-binds every registered group; covers the first load too */
  }

  function templateBindRowsHtml(node) {
    const rows = templateBindingsFor(node.id).map((e) => {
      const tpl = outputTemplateById(e.from);
      return `<div class="tpl-bind-row" data-edge="${esc(e.id)}">
        <span class="tpl-bind-id">${esc(e.from)}</span>
        ${tpl ? `<span class="tpl-bind-meta">v${esc(String(tpl.version ?? '?'))} &middot; ${esc(templateFormat(tpl) || 'unknown')}</span>` : '<span class="tpl-bind-meta">unknown template</span>'}
        <button type="button" class="tpl-unbind" data-tpl-unbind="${esc(e.id)}" title="Remove template binding" aria-label="Remove template binding">&times;</button>
      </div>`;
    }).join('');
    if (!rows) return '';
    return `<div class="insp-section-title">Output templates</div><div class="tpl-binds">${rows}</div>`;
  }

  /* ============================================================
     agent components + designs (serve.py /components/agents,
     /components/subgraphs; saved designs come from the library).
     Designs are opened in the editor, never dropped as nodes.
     ============================================================ */
  let AGENT_COMPONENTS = null; // null = unavailable (file:// or route missing): the palette shows the hint
  let AGENT_TEMPLATES = [];
  let DESIGN_COMPONENTS = null; // served finance graphs; library designs read straight from LIB_KEY

  function agentComponentById(id) {
    return (AGENT_COMPONENTS || []).find((a) => a && a.id === id) || null;
  }

  function agentCardHtml(a) {
    const broken = a.parsed === false;
    const id = String(a.id || 'unknown');
    const name = broken ? id : String(a.name || id);
    const desc = broken ? 'Unreadable agent definition \u2014 treated as unknown' : templateCardDesc(a) || 'Agent component';
    const tools = Array.isArray(a.tools) ? a.tools.filter(Boolean).length : 0;
    const toolChip = !broken && tools ? `<i class="tpl-chip agent-chip" title="Tools available to this agent">${tools} tool${tools === 1 ? '' : 's'}</i>` : '';
    return `<div class="palette-card tpl-card agent-card${broken ? ' is-off' : ''}"${broken ? '' : ` draggable="true" data-agent="${esc(id)}" role="button" tabindex="0" aria-label="${esc(name)} agent"`} data-tip="${broken ? 'Agent file could not be parsed' : esc(name) + ' — drag onto the canvas, or press to add it'}">
      <span class="palette-icon" style="--c:#a78bfa">${ICONS.llm}</span>
      <span class="palette-text"><span class="palette-name tpl-name">${esc(name)}${toolChip}</span><span class="palette-desc">${esc(desc)}</span></span>
    </div>`;
  }

  function agentsGroupHtml() {
    if (AGENT_COMPONENTS === null) {
      return `<div class="palette-group tpl-group" id="palette-agents"><div class="tpl-head">Agents</div>
        <p class="tpl-empty">Agent components unavailable (serve the studio to read components/agents)</p></div>`;
    }
    const groups = AGS.domain.departments.groupAgentsByDepartment(AGENT_COMPONENTS);
    const sections = groups.map((group) => `
      <div class="dept-sub" data-department="${esc(group.id)}">
        <div class="dept-sub-head">${esc(group.label)}<span class="dept-sub-count">${group.agents.length}</span></div>
        ${group.agents.map(agentCardHtml).join('')}
      </div>`).join('');
    return `<div class="palette-group tpl-group" id="palette-agents">
      <div class="tpl-head">Agents</div>
      ${sections || '<p class="tpl-empty">No agent components found</p>'}
    </div>`;
  }

  const DESIGN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="3.4" y="3.4" width="7.2" height="7.2" rx="1.8"/><rect x="13.4" y="13.4" width="7.2" height="7.2" rx="1.8"/><path d="M10.6 7h3.2a2.6 2.6 0 012.6 2.6v3.8"/><path d="M13.4 17h-3.2a2.6 2.6 0 01-2.6-2.6V10.6"/></svg>';

  function designCardHtml(item) {
    const name = String(item.name || '');
    const source = String(item.source || '');
    const idAttr = source === 'library' && item.id ? ` data-design-id="${esc(String(item.id))}"` : '';
    return `<div class="palette-card tpl-card design-card" data-design="${esc(name)}" data-design-source="${esc(source)}"${idAttr} role="button" tabindex="0" aria-label="${esc(name)} design" data-tip="${esc(name)} — open in the editor (${esc(source)})">
      <span class="palette-icon" style="--c:#60a5fa">${DESIGN_ICON}</span>
      <span class="palette-text"><span class="palette-name tpl-name">${esc(name)}<i class="tpl-chip source-${esc(source)}">${esc(source)}</i></span><span class="palette-desc">${source === 'finance' ? 'Served finance graph' : 'Saved graph in this browser'}</span></span>
      <button type="button" class="btn tiny ghost palette-open" data-design-open title="Open in the editor">Open</button>
    </div>`;
  }

  function designsGroupHtml() {
    const cards = [
      ...fx.libraryAll().filter((e) => e && e.name).map((e) => designCardHtml({ name: e.name, source: 'library', id: e.id })),
      ...(Array.isArray(DESIGN_COMPONENTS) ? DESIGN_COMPONENTS : [])
        .filter((s) => s && s.name).map((s) => designCardHtml({ name: s.name, source: 'finance' })),
    ].join('');
    const servedHint = DESIGN_COMPONENTS === null
      ? '<p class="tpl-empty">Served finance graphs unavailable (serve the studio to list them)</p>'
      : (!cards ? '<p class="tpl-empty">No designs yet \u2014 save a graph or serve finance graphs</p>' : '');
    return `<div class="palette-group tpl-group" id="palette-designs">
      <div class="tpl-head">Designs</div>
      ${cards ? '<p class="tpl-hint">Open to edit in the editor.</p>' : ''}
      ${cards}${servedHint}
    </div>`;
  }

  function bindAgentCards() {
    dom.paletteEl.querySelectorAll('.tpl-card[data-agent]').forEach((card) => {
      paletteUi.activateOnEnter(card);
      card.addEventListener('click', () => {
        /* Same insertion the canvas-drop path runs when the agent misses an
           LLM node: build its chain at the center of the current view. */
        const rect = dom.canvasEl.getBoundingClientRect();
        const world = AGS.ui.drag.clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
        addAgentNode(card.dataset.agent, world.x, world.y - 60);
      });
      card.addEventListener('dragstart', (ev) => {
        ev.dataTransfer.setData('text/x-agent', card.dataset.agent);
        ev.dataTransfer.effectAllowed = 'copy';
        card.classList.add('dragging');
      });
      card.addEventListener('dragend', () => card.classList.remove('dragging'));
    });
  }

  function bindDesignCards() {
    dom.paletteEl.querySelectorAll('.tpl-card[data-design]').forEach((card) => {
      card.addEventListener('click', () => openDesignCard(card));
      paletteUi.activateOnEnter(card);
      const openBtn = card.querySelector('[data-design-open]');
      if (openBtn) {
        openBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          openDesignCard(card);
        });
      }
    });
  }

  function refreshAgentSection() {
    paletteUi.renderPalette(); /* re-renders and re-binds every registered group */
  }

  function refreshDesignSection() {
    paletteUi.renderPalette(); /* re-renders and re-binds every registered group */
  }

  async function loadAgentComponents() {
    if (location.protocol !== 'file:') {
      try {
        const res = await fetch('/components/agents', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data && Array.isArray(data.agents)) {
          AGENT_COMPONENTS = data.agents.filter((a) => a && typeof a === 'object' && (a.parsed === false || (typeof a.id === 'string' && a.id)));
        }
      } catch {
        /* no route (an older serve.py) or a bad payload: the palette keeps the hint */
      }
    }
    refreshAgentSection();
  }

  async function loadAgentTemplates() {
    if (location.protocol !== 'file:') {
      try {
        const res = await fetch('/components/agent-templates', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data && Array.isArray(data.templates)) {
          AGENT_TEMPLATES = data.templates.filter((t) => t && typeof t === 'object' && (t.parsed === false || (typeof t.id === 'string' && t.id)));
        }
      } catch {
        /* Templates are an enhancement; flat definitions still seed without them. */
      }
    }
  }

  async function loadDesignComponents() {
    if (location.protocol !== 'file:') {
      try {
        const res = await fetch('/components/subgraphs', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data && Array.isArray(data.subgraphs)) {
          DESIGN_COMPONENTS = data.subgraphs.filter((s) => s && typeof s === 'object' && s.name);
        }
      } catch {
        /* keep the hint; library designs are unaffected */
      }
    }
    refreshDesignSection();
  }

  let bound = false;
  function bind() {
    if (bound) return;
    bound = true;
    paletteUi.registerGroup({ html: templatesGroupHtml, bind: bindTemplateCards, view: 'add' });
    paletteUi.registerGroup({ html: agentsGroupHtml, bind: bindAgentCards, view: 'yours' });
    paletteUi.registerGroup({ html: designsGroupHtml, bind: bindDesignCards, view: 'yours' });
  }

  AGS.features.resources = {
    configure,
    bind,
    loadOutputTemplates,
    loadAgentComponents,
    loadAgentTemplates,
    loadDesignComponents,
    addAgentNode,
    expandAgentIntoNode,
    agentComponentById,
    agentComponents() { return AGENT_COMPONENTS; },
    agentTemplates() { return AGENT_TEMPLATES; },
    outputTemplateById,
    templateBindRowsHtml,
    refreshAgentSection,
    refreshDesignSection,
  };
})(globalThis.AGS = globalThis.AGS || {});
