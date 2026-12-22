/* Resource palette: output templates, agent components, and subgraphs. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};

  const { esc } = AGS.core.util;
  const { state } = AGS.core.store;
  const { NODE_TYPES } = AGS.domain.vocabulary;
  const { addNodeWith } = AGS.domain.mutations;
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

  /* Palette drops: an agent card seeds a new agent node on an empty canvas and
     REBINDS the node it lands on when that node is an agent (the imported-grid
     swap path); a subgraph card always seeds a fresh node. */
  function addAgentNode(agentId, x, y) {
    const def = agentComponentById(agentId);
    if (!def) return consoleUi.toast(`Agent component "${agentId}" is not loaded`, true);
    if (def.parsed === false) return consoleUi.toast('That agent definition could not be parsed', true);
    const seed = { agentId: def.id, title: String(def.name || def.id), roleOverride: '', systemOverride: '' };
    if (def.model) seed.model = def.model;
    if (Array.isArray(def.tools)) seed.tools = def.tools.filter(Boolean);
    if (Number.isFinite(def.maxIterations) && def.maxIterations >= 1) seed.maxIterations = Math.round(def.maxIterations);
    const node = addNodeWith('agent', x, y, seed);
    consoleUi.log(`Seeded agent "${seed.title}" (model ${def.model || NODE_TYPES.agent.defaults.model}, ${(seed.tools || []).join(', ') || 'no tools'})`, 'ok');
    consoleUi.toast(`Added agent node ${seed.title}`);
    return node;
  }

  function addSubgraphNode(info, x, y) {
    const graph = String((info && (info.graph || info.id || info.name)) || '').trim();
    if (!graph) return consoleUi.toast('Subgraph card carried no graph name', true);
    const node = addNodeWith('subgraph', x, y, {
      title: String((info && info.name) || graph) || NODE_TYPES.subgraph.defaults.title,
      graph,
      inputKey: 'messages',
      outputKey: 'messages',
    });
    consoleUi.toast(`Added subgraph node ${graph}`);
    return node;
  }

  async function openServedSubgraph(name) {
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

  function openSubgraphCard(card) {
    if (card.dataset.subgraphSource === 'library') {
      const id = card.dataset.subgraphId || '';
      const entry = fx.libraryAll().find((e) => e && (e.id === id || (!id && String(e.name) === card.dataset.subgraph)));
      if (!entry) return consoleUi.toast('That saved design is no longer in the library', true);
      return fx.openLibraryGraph(entry.id || id);
    }
    return openServedSubgraph(card.dataset.subgraph);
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
      return `<div class="palette-card tpl-card${broken ? ' is-off' : ''}"${broken ? '' : ` draggable="true" data-template="${esc(idName)}"`} title="${broken ? 'Template file could not be parsed' : 'Drag onto a File component to bind it'}">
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
    const group = document.getElementById('palette-templates');
    if (group) group.outerHTML = templatesGroupHtml();
    else paletteUi.renderPalette(); /* the first load: init rendered the palette before any template existed */
    bindTemplateCards();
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
     agent + subgraph components (serve.py /components/agents,
     /components/subgraphs; saved subgraphs come from the library)
     ============================================================ */
  let AGENT_COMPONENTS = null;    // null = unavailable (file:// or route missing): the palette shows the hint
  let SUBGRAPH_COMPONENTS = null; // served finance graphs; library subgraphs read straight from LIB_KEY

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
    return `<div class="palette-card tpl-card agent-card${broken ? ' is-off' : ''}"${broken ? '' : ` draggable="true" data-agent="${esc(id)}"`} title="${broken ? 'Agent file could not be parsed' : 'Drag onto the canvas to add this agent'}">
      <span class="palette-icon" style="--c:#a78bfa">${ICONS.agent}</span>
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

  function subgraphCardHtml(item) {
    const name = String(item.name || '');
    const source = String(item.source || '');
    const idAttr = source === 'library' && item.id ? ` data-subgraph-id="${esc(String(item.id))}"` : '';
    return `<div class="palette-card tpl-card subgraph-card" draggable="true" data-subgraph="${esc(name)}" data-subgraph-source="${esc(source)}"${idAttr} title="Press Open to load into the editor; drag onto the canvas to add as a subgraph (${esc(source)})">
      <span class="palette-icon" style="--c:#60a5fa">${ICONS.subgraph}</span>
      <span class="palette-text"><span class="palette-name tpl-name">${esc(name)}<i class="tpl-chip source-${esc(source)}">${esc(source)}</i></span><span class="palette-desc">${source === 'finance' ? 'Served finance graph' : 'Saved graph in this browser'}</span></span>
      <button type="button" class="btn tiny ghost palette-open" data-subgraph-open title="Open in the editor">Open</button>
    </div>`;
  }

  function subgraphsGroupHtml() {
    const cards = [
      ...fx.libraryAll().filter((e) => e && e.name).map((e) => subgraphCardHtml({ name: e.name, source: 'library', id: e.id })),
      ...(Array.isArray(SUBGRAPH_COMPONENTS) ? SUBGRAPH_COMPONENTS : [])
        .filter((s) => s && s.name).map((s) => subgraphCardHtml({ name: s.name, source: 'finance' })),
    ].join('');
    const servedHint = SUBGRAPH_COMPONENTS === null
      ? '<p class="tpl-empty">Served finance graphs unavailable (serve the studio to list them)</p>'
      : (!cards ? '<p class="tpl-empty">No designs yet \u2014 save a graph or serve finance graphs</p>' : '');
    return `<div class="palette-group tpl-group" id="palette-subgraphs">
      <div class="tpl-head">Designs</div>
      ${cards ? '<p class="tpl-hint">Open to edit in the editor. Drag onto the canvas to add as a subgraph.</p>' : ''}
      ${cards}${servedHint}
    </div>`;
  }

  function bindAgentCards() {
    dom.paletteEl.querySelectorAll('.tpl-card[data-agent]').forEach((card) => {
      card.addEventListener('dragstart', (ev) => {
        ev.dataTransfer.setData('text/x-agent', card.dataset.agent);
        ev.dataTransfer.effectAllowed = 'copy';
        card.classList.add('dragging');
      });
      card.addEventListener('dragend', () => card.classList.remove('dragging'));
    });
  }

  function bindSubgraphCards() {
    dom.paletteEl.querySelectorAll('.tpl-card[data-subgraph]').forEach((card) => {
      card.addEventListener('dragstart', (ev) => {
        if (ev.target.closest && ev.target.closest('[data-subgraph-open]')) {
          ev.preventDefault();
          return;
        }
        ev.dataTransfer.setData('text/x-subgraph', JSON.stringify({
          graph: card.dataset.subgraph,
          source: card.dataset.subgraphSource,
        }));
        ev.dataTransfer.effectAllowed = 'copy';
        card.classList.add('dragging');
      });
      card.addEventListener('dragend', () => card.classList.remove('dragging'));
      const openBtn = card.querySelector('[data-subgraph-open]');
      if (openBtn) {
        openBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          openSubgraphCard(card);
        });
      }
    });
  }

  function refreshAgentSection() {
    const group = document.getElementById('palette-agents');
    if (!group) return paletteUi.renderPalette(); /* the palette has not been built yet */
    group.outerHTML = agentsGroupHtml();
    bindAgentCards();
  }

  function refreshSubgraphSection() {
    const group = document.getElementById('palette-subgraphs');
    if (!group) return paletteUi.renderPalette();
    group.outerHTML = subgraphsGroupHtml();
    bindSubgraphCards();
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

  async function loadSubgraphComponents() {
    if (location.protocol !== 'file:') {
      try {
        const res = await fetch('/components/subgraphs', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data && Array.isArray(data.subgraphs)) {
          SUBGRAPH_COMPONENTS = data.subgraphs.filter((s) => s && typeof s === 'object' && s.name);
        }
      } catch {
        /* keep the hint; library subgraphs are unaffected */
      }
    }
    refreshSubgraphSection();
  }

  let bound = false;
  function bind() {
    if (bound) return;
    bound = true;
    paletteUi.registerGroup({ html: templatesGroupHtml, bind: bindTemplateCards });
    paletteUi.registerGroup({ html: agentsGroupHtml, bind: bindAgentCards });
    paletteUi.registerGroup({ html: subgraphsGroupHtml, bind: bindSubgraphCards });
  }

  AGS.features.resources = {
    configure,
    bind,
    loadOutputTemplates,
    loadAgentComponents,
    loadSubgraphComponents,
    addAgentNode,
    addSubgraphNode,
    agentComponentById,
    agentComponents() { return AGENT_COMPONENTS; },
    outputTemplateById,
    templateBindRowsHtml,
    refreshAgentSection,
    refreshSubgraphSection,
  };
})(globalThis.AGS = globalThis.AGS || {});
