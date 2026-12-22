/* Agent departments: a view of the agent library grouped by declared department. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};

  const { esc } = AGS.core.util;
  const modalUi = AGS.ui.modal;
  const overlayUi = AGS.ui.overlay;
  const { groupAgentsByDepartment } = AGS.domain.departments;
  const { NODE_W } = AGS.ui.canvas;

  let loadedOnce = false;

  function departmentsModal() {
    return document.getElementById('departments-modal');
  }

  function agentMetaHtml(a) {
    const fields = [];
    const chip = (label, value) => `<span class="meta-chip"><span class="meta-chip-label">${esc(label)}</span>${esc(value)}</span>`;
    fields.push(chip('ID', String(a.id || 'unknown')));
    if (a.model) fields.push(chip('Model', String(a.model)));
    const tools = Array.isArray(a.tools) ? a.tools.filter(Boolean) : [];
    if (tools.length) fields.push(chip('Tools', tools.join(', ')));
    if (Number.isFinite(a.maxIterations) && a.maxIterations >= 1) {
      fields.push(chip('Max iterations', String(a.maxIterations)));
    }
    return `<div class="dept-agent-meta">${fields.join('')}</div>`;
  }

  function agentRowHtml(a) {
    const broken = a.parsed === false;
    const id = String(a.id || 'unknown');
    const name = broken ? id : String(a.name || id);
    const role = broken ? '' : String(a.role || a.description || '').replace(/\s+/g, ' ').trim();
    const meta = broken
      ? `<span class="dept-agent-error">${esc(a.error
        ? `Unreadable agent definition \u2014 ${String(a.error)}`
        : 'Unreadable agent definition \u2014 treated as unknown')}</span>`
      : agentMetaHtml(a);
    const action = broken
      ? ''
      : `<div class="library-actions"><button type="button" class="btn tiny ghost" data-dept-add="${esc(id)}">Add to canvas</button></div>`;
    return `<div class="library-row dept-agent" data-dept-agent="${esc(id)}">
      <div class="library-info">
        <b class="dept-agent-name">${esc(name)}</b>
        ${role ? `<span class="dept-agent-role">${esc(role)}</span>` : ''}
        ${meta}
      </div>
      ${action}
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
        </div>
        <div class="dept-list">${group.agents.map(agentRowHtml).join('')}</div>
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

  /* Place an added agent at the canvas centre, stepping down past occupied
     spots so repeated adds from the view stay visible and do not stack. */
  function placementSpot() {
    const rect = AGS.core.dom.canvasEl.getBoundingClientRect();
    const { state } = AGS.core.store;
    let x = Math.round((rect.width / 2 - state.view.x) / state.view.zoom - NODE_W / 2);
    let y = Math.round((rect.height / 2 - state.view.y) / state.view.zoom - 40);
    for (let i = 0; i < 20; i += 1) {
      if (!state.nodes.some((n) => Math.abs(n.x - x) < 180 && Math.abs(n.y - y) < 70)) break;
      y += 120;
    }
    return { x, y };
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
      const btn = ev.target.closest('[data-dept-add]');
      if (!btn) return;
      const spot = placementSpot();
      const node = AGS.features.resources.addAgentNode(btn.dataset.deptAdd, spot.x, spot.y);
      if (node) closeDepartments();
    });
    overlayUi.register({ isOpen: () => modalUi.isOpen(modal), close: closeDepartments });
  }

  AGS.features.departments = { bind, openDepartments, closeDepartments, renderDepartments };
})(globalThis.AGS = globalThis.AGS || {});
