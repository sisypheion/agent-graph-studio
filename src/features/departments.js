/* Agent departments: the agent library grouped by declared department.
   Departments are a roster, not a parts bin — clicking one jumps to a
   generated overview layout of its agents on the canvas. Adding an agent
   to a graph happens from the Agents palette, not here. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};

  const { esc } = AGS.core.util;
  const { isAgentCard } = AGS.domain.vocabulary;
  const { groupAgentsByDepartment, departmentOverviewGraph, agentGraphFromDef } = AGS.domain.departments;

  let loadedOnce = false;
  /* Views pushed when jumping away: the working graph, then any generated
     view (department overview, agent graph). Back pops one level, so a
     click into an agent from an overview returns to the overview first. */
  let viewStack = [];
  let currentViewKind = 'working'; // 'working' | 'overview' | 'agent'
  let currentViewLabel = '';
  let currentViewDepartment = '';

  function overviewBanner() {
    return document.getElementById('overview-banner');
  }

  function agentMetaHtml(a, nameOf) {
    const d = AGS.domain.graph.normalizeAgentDef(a);
    const fields = [];
    const chip = (label, value) => `<span class="meta-chip"><span class="meta-chip-label">${esc(label)}</span>${esc(value)}</span>`;
    fields.push(chip('ID', d.id || 'unknown'));
    if (d.model) fields.push(chip('Model', d.model));
    if (d.tools.length) fields.push(chip('Tools', d.tools.join(', ')));
    if (d.skills.length) fields.push(chip('Skills', d.skills.join(', ')));
    if (d.mcp.length) fields.push(chip('MCP', d.mcp.join(', ')));
    if (d.memory) fields.push(chip('Memory', `${d.memory.backend}:${d.memory.threadId}`));
    if (d.files.length) fields.push(chip('Files', String(d.files.length)));
    if (Number.isFinite(d.maxIterations) && d.maxIterations >= 1) {
      fields.push(chip('Max iterations', String(d.maxIterations)));
    }
    const coord = [];
    if (d.coordination.dispatchesTo.length) coord.push(`Dispatches to ${d.coordination.dispatchesTo.map(nameOf).join(', ')}`);
    if (d.coordination.reportsTo) coord.push(`Reports to ${nameOf(d.coordination.reportsTo)}`);
    if (coord.length) fields.push(chip('Coordinates', coord.join(' · ')));
    if (d.template) {
      fields.push(chip('Template', d.template));
      for (const [key, value] of Object.entries(d.params)) fields.push(chip(key, value));
    }
    return `<div class="dept-agent-meta">${fields.join('')}</div>`;
  }

  function agentRowHtml(a, nameOf) {
    const broken = a.parsed === false;
    const id = String(a.id || 'unknown');
    const name = broken ? id : String(a.name || id);
    const role = broken ? '' : String(a.role || a.description || '').replace(/\s+/g, ' ').trim();
    const meta = broken
      ? `<span class="dept-agent-error">${esc(a.error
        ? `Unreadable agent definition \u2014 ${String(a.error)}`
        : 'Unreadable agent definition \u2014 treated as unknown')}</span>`
      : agentMetaHtml(a, nameOf);
    return `<div class="library-row dept-agent" data-dept-agent="${esc(id)}">
      <div class="library-info">
        <b class="dept-agent-name">${esc(name)}</b>
        ${role ? `<span class="dept-agent-role">${esc(role)}</span>` : ''}
        ${meta}
      </div>
      ${broken ? '' : `<button type="button" class="btn tiny ghost" data-agent-graph="${esc(id)}">View graph</button>`}
    </div>`;
  }

  /* Renders the department roster into a container. The Library's
     Departments tab passes its list div; the same data + hint copy serves
     both that tab and this module's chat entries. */
  function renderDepartments(target) {
    const body = target;
    if (!body) return;
    if (location.protocol === 'file:') {
      body.innerHTML = '<p class="library-empty">Agent components are served next to serve.py \u2014 open the studio from http://127.0.0.1:8770/ to browse departments.</p>';
      return;
    }
    const agents = AGS.features.resources.agentComponents();
    if (agents === null) {
      body.innerHTML = loadedOnce
        ? '<p class="library-empty">Agent components unavailable (serve the studio from python3 serve.py so it can read components/agents).</p>'
        : '<p class="library-empty">Loading agent components\u2026</p>';
      return;
    }
    const groups = groupAgentsByDepartment(agents);
    if (!groups.length) {
      body.innerHTML = '<p class="library-empty">No agent components found in components/agents.</p>';
      return;
    }
    body.innerHTML = groups.map((group) => `
      <section class="dept-group" data-department="${esc(group.id)}">
        <div class="dept-head">
          <span class="dept-name">${esc(group.label)}</span>
          <span class="dept-count">${group.agents.length} agent${group.agents.length === 1 ? '' : 's'}</span>
          ${group.unassigned ? '<span class="dept-note">no department declared</span>' : ''}
          <button type="button" class="btn tiny ghost dept-view" data-dept-overview="${esc(group.id)}">View overview</button>
        </div>
        <div class="dept-list">${group.agents.map((a) => agentRowHtml(a, (id) => { const peer = agents.find((p) => p && p.id === id); return peer && peer.name ? peer.name : id; })).join('')}</div>
      </section>`).join('');
  }

  /* Library-tab entry: same refresh flow as the departments modal, rendering
     into the container the Library panel provides. */
  async function renderLibraryTab(target) {
    await Promise.all([AGS.features.resources.loadAgentComponents(), AGS.features.resources.loadAgentTemplates()]);
    loadedOnce = true;
    renderDepartments(target);
  }
  /* Jump to a generated layout (department overview or one agent's graph),
     pushing the current view onto the stack. Autosave is paused while any
     generated view is shown, so "Back" restores each view exactly. */
  function applyViewGraph(graph, preserveChat) {
    const sharing = !!(AGS.ui.chat && AGS.ui.chat.isSharedChatEnabled && AGS.ui.chat.isSharedChatEnabled());
    const keep = preserveChat && sharing;
    AGS.features.departments.applyGraph(graph, true, { preserveChat: keep });
    const scope = chatScope();
    if (scope && sharing && !keep) {
      AGS.ui.chat.restoreTranscript(scope);
    }
  }

  function jumpToGraph(graph, label, kind, departmentId = '') {
    if (!graph) return false;
    const previousKind = currentViewKind;
    const previousGenerated = previousKind === 'overview' || previousKind === 'agent';
    const nextGenerated = kind === 'overview' || kind === 'agent';
    viewStack.push({
      graph: AGS.domain.graph.currentSnapshot(),
      kind: previousKind,
      label: currentViewLabel,
      department: currentViewDepartment,
    });
    currentViewKind = kind;
    currentViewLabel = label;
    currentViewDepartment = departmentId || '';
    /* Flush any debounced edit first, so pausing cannot drop it. */
    AGS.core.store.saveState();
    AGS.core.store.setAutosavePaused(true);
    applyViewGraph(graph, previousGenerated && nextGenerated);
    showOverviewBanner();
    return true;
  }

  function openDepartmentOverview(departmentId) {
    const { state } = AGS.core.store;
    if (state.running) {
      AGS.ui.console.toast('Stop the running graph first', true);
      return;
    }
    const agents = AGS.features.resources.agentComponents();
    const group = (agents && groupAgentsByDepartment(agents).find((g) => g.id === departmentId)) || null;
    const overview = group && departmentOverviewGraph(group, AGS.features.resources.agentTemplates());
    if (!jumpToGraph(overview, group ? group.label : departmentId, 'overview', group ? group.id : departmentId)) {
      AGS.ui.console.toast(`No readable agents for "${departmentId}" to lay out`, true);
    }
  }

  function openAgentGraph(agentId) {
    const { state } = AGS.core.store;
    if (state.running) {
      AGS.ui.console.toast('Stop the running graph first', true);
      return;
    }
    const agents = AGS.features.resources.agentComponents() || [];
    const def = agents.find((a) => a && a.parsed !== false && a.id === agentId);
    const graph = def && agentGraphFromDef(def, AGS.features.resources.agentTemplates());
    const department = def ? (groupAgentsByDepartment([def])[0].id || '') : '';
    if (!jumpToGraph(graph, def ? (def.name || def.id) : agentId, 'agent', department)) {
      AGS.ui.console.toast(`No readable definition for agent "${agentId}"`, true);
    }
  }

  function showOverviewBanner() {
    const banner = overviewBanner();
    if (!banner) return;
    banner.querySelector('.overview-label').textContent = currentViewLabel;
    banner.querySelector('.overview-lead').textContent =
      currentViewKind === 'agent'
        ? 'Viewing agent graph:'
        : 'Viewing department overview — double-click an agent card to open its graph:';
    const back = banner.querySelector('#overview-back');
    if (back) back.textContent = viewStack.length > 1 ? 'Back' : 'Back to my graph';
    banner.hidden = false;
  }

  function hideOverviewBanner() {
    const banner = overviewBanner();
    if (banner) banner.hidden = true;
  }

  function isOverview() {
    return currentViewKind === 'overview';
  }

  function chatScope() {
    return currentViewKind === 'overview' || currentViewKind === 'agent' ? currentViewKind : null;
  }

  function chatView() {
    return {
      kind: currentViewKind,
      label: currentViewLabel,
      department: currentViewDepartment,
    };
  }

  function backToWorkingGraph() {
    const prev = viewStack.pop();
    if (!prev) return;
    currentViewKind = prev.kind;
    currentViewLabel = prev.label;
    currentViewDepartment = prev.department || '';
    if (!viewStack.length) {
      AGS.core.store.setAutosavePaused(false);
      hideOverviewBanner();
    }
    applyViewGraph(prev.graph, false);
    if (viewStack.length) showOverviewBanner();
  }

  let bound = false;
  function bind() {
    if (bound) return;
    bound = true;
    const back = document.getElementById('overview-back');
    if (back) back.addEventListener('click', backToWorkingGraph);
    /* Double-clicking an agent card in a department overview drills into
       that agent's own graph. A single click only selects, and dragging does
       not produce a dblclick. Working graphs are unaffected: only overview
       views drill down. */
    const nodesEl = AGS.core.dom.nodesEl;
    nodesEl.addEventListener('dblclick', (ev) => {
      if (currentViewKind !== 'overview') return;
      if (ev.target.closest('.node-run') || ev.target.closest('.port')) return;
      const nodeEl = ev.target.closest('.node');
      if (!nodeEl) return;
      const node = AGS.core.store.state.nodes.find((n) => n.id === nodeEl.dataset.id);
      if (isAgentCard(node)) openAgentGraph(node.config.agentId);
    });
  }

  AGS.features.departments = {
    bind,
    renderDepartments,
    renderLibraryTab,
    /* Shared with the Library Departments tab: the row click delegation
       (View graph on an agent row, View overview on a department head). */
    bindRows(container, closeAfterJump = () => {}) {
      container.addEventListener('click', (ev) => {
        const graphBtn = ev.target.closest('[data-agent-graph]');
        if (graphBtn) {
          closeAfterJump();
          openAgentGraph(graphBtn.dataset.agentGraph);
          return;
        }
        const btn = ev.target.closest('[data-dept-overview]');
        if (!btn) return;
        closeAfterJump();
        openDepartmentOverview(btn.dataset.deptOverview);
      });
    },
    openDepartmentOverview,
    backToWorkingGraph,
    isOverview,
    chatScope,
    chatView,
    applyGraph() {},
  };
})(globalThis.AGS = globalThis.AGS || {});
