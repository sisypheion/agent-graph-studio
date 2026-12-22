/* Agent departments: the agent library grouped by declared department.
   Departments are a roster, not a parts bin — clicking one jumps to a
   generated overview layout of its agents on the canvas. Adding an agent
   to a graph happens from the Agents palette, not here. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};

  const { esc } = AGS.core.util;
  const modalUi = AGS.ui.modal;
  const overlayUi = AGS.ui.overlay;
  const { groupAgentsByDepartment, departmentOverviewGraph } = AGS.domain.departments;

  let loadedOnce = false;
  /* The working graph preserved while a department overview is shown. */
  let returnGraph = null;
  let overviewLabel = '';

  function departmentsModal() {
    return document.getElementById('departments-modal');
  }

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
    if (d.coordination.advises.length) coord.push(`Advises ${d.coordination.advises.map(nameOf).join(', ')}`);
    if (coord.length) fields.push(chip('Coordinates', coord.join(' · ')));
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
    </div>`;
  }

  function renderDepartments() {
    const body = document.getElementById('departments-body');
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

  async function openDepartments() {
    modalUi.open(departmentsModal());
    renderDepartments();
    await AGS.features.resources.loadAgentComponents();
    loadedOnce = true;
    if (modalUi.isOpen(departmentsModal())) renderDepartments();
  }

  function closeDepartments() {
    modalUi.close(departmentsModal());
  }

  /* Jump to a department's overview layout. The working graph is kept in
     memory (autosave paused) so "Back to my graph" restores it exactly;
     jumping between overviews keeps the original working graph. */
  function openDepartmentOverview(departmentId) {
    const { state } = AGS.core.store;
    if (state.running) {
      AGS.ui.console.toast('Stop the running graph first', true);
      return;
    }
    const agents = AGS.features.resources.agentComponents();
    const group = (agents && groupAgentsByDepartment(agents).find((g) => g.id === departmentId)) || null;
    const overview = group && departmentOverviewGraph(group);
    if (!overview) {
      AGS.ui.console.toast(`No readable agents for "${departmentId}" to lay out`, true);
      return;
    }
    if (!returnGraph) returnGraph = AGS.domain.graph.currentSnapshot();
    overviewLabel = group.label;
    /* Flush any debounced edit first, so pausing cannot drop it. */
    AGS.core.store.saveState();
    AGS.core.store.setAutosavePaused(true);
    AGS.features.departments.applyGraph(overview);
    showOverviewBanner();
    closeDepartments();
  }

  function showOverviewBanner() {
    const banner = overviewBanner();
    if (!banner) return;
    banner.querySelector('.overview-label').textContent = overviewLabel;
    banner.hidden = false;
  }

  function hideOverviewBanner() {
    const banner = overviewBanner();
    if (banner) banner.hidden = true;
  }

  function backToWorkingGraph() {
    if (!returnGraph) return;
    const graph = returnGraph;
    returnGraph = null;
    overviewLabel = '';
    AGS.core.store.setAutosavePaused(false);
    hideOverviewBanner();
    AGS.features.departments.applyGraph(graph);
  }

  let bound = false;
  function bind() {
    if (bound) return;
    bound = true;
    document.getElementById('btn-departments').addEventListener('click', openDepartments);
    document.getElementById('departments-close').addEventListener('click', closeDepartments);
    const modal = departmentsModal();
    modalUi.bindDismiss(modal, closeDepartments);
    document.getElementById('departments-body').addEventListener('click', (ev) => {
      const btn = ev.target.closest('[data-dept-overview]');
      if (!btn) return;
      openDepartmentOverview(btn.dataset.deptOverview);
    });
    const back = document.getElementById('overview-back');
    if (back) back.addEventListener('click', backToWorkingGraph);
    overlayUi.register({ isOpen: () => modalUi.isOpen(modal), close: closeDepartments });
  }

  /* Wired in main.js (applyGraph lives there); a no-op until then so the
     module loads before boot. */
  AGS.features.departments = {
    bind,
    openDepartments,
    closeDepartments,
    renderDepartments,
    openDepartmentOverview,
    backToWorkingGraph,
    applyGraph() {},
  };
})(globalThis.AGS = globalThis.AGS || {});
