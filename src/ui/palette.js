/* Palette rendering and extension groups. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { esc } = AGS.core.util;
  const { state } = AGS.core.store;
  const { NODE_TYPES } = AGS.domain.vocabulary;
  const ICONS = AGS.ui.icons;
  const { addNode } = AGS.domain.mutations;
  const { NODE_W } = AGS.ui.canvas;
  const { clientToWorld } = AGS.ui.drag;
  const dom = AGS.core.dom;

  const PALETTE_GROUPS = [
    { title: 'Entry & exit', types: ['start', 'end'] },
    { title: 'Models & logic', types: ['llm', 'decider', 'tool', 'router'] },
    { title: 'Clarification & memory', types: ['recall', 'gap', 'ask'] },
    { title: 'Control', types: ['human', 'memory', 'file'] },
  ];
  const extraGroups = [];

  /* Features register extra palette groups as { html: () => string, bind?: () => void, view?: 'add'|'yours' }.
     View defaults to 'add' so pre-tab registrars keep rendering. */
  function registerGroup(group) {
    if (!group || typeof group.html !== 'function') return;
    extraGroups.push(group);
  }

  /* Which tab is showing: 'add' (primitives + output templates) or 'yours' (agents + designs). */
  let view = typeof sessionStorage !== 'undefined' && sessionStorage.getItem('ags.pal.view') === 'yours' ? 'yours' : 'add';
  function setPaletteView(next) {
    view = next === 'yours' ? 'yours' : 'add';
    try { sessionStorage.setItem('ags.pal.view', view); } catch { /* private mode: view is per-session anyway */ }
    syncTabs();
    renderPalette();
  }
  function paletteView() { return view; }
  function syncTabs() {
    const add = document.getElementById('pal-tab-add');
    const yours = document.getElementById('pal-tab-yours');
    if (add) add.classList.toggle('active', view === 'add');
    if (yours) yours.classList.toggle('active', view === 'yours');
  }

  /* Shared keyboard-activate for palette cards (role=button divs): Enter/Space
     runs the same click path. One helper so Space-preventDefault can't drift. */
  function activateOnEnter(card) {
    card.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      ev.preventDefault();
      card.click();
    });
  }

  function bindTabs() {
    const add = document.getElementById('pal-tab-add');
    const yours = document.getElementById('pal-tab-yours');
    if (add) add.addEventListener('click', () => setPaletteView('add'));
    if (yours) yours.addEventListener('click', () => setPaletteView('yours'));
    syncTabs();
  }

  function renderPalette() {
    const paletteEl = dom.paletteEl;
    const extraHtml = extraGroups.filter((group) => (group.view || 'add') === view)
      .map((group) => group.html()).join('');
    const baseHtml = view === 'add' ? PALETTE_GROUPS.map((g) => `
    <div class="palette-group">
      <div class="palette-group-title">${esc(g.title)}</div>
      ${g.types.map((type) => {
        const def = NODE_TYPES[type];
        if (!def || ICONS[type] == null) return ''; // stale script: never render "undefined"
        return `<div class="palette-card" draggable="true" data-type="${type}" role="button" tabindex="0"
          aria-label="${esc(def.label)}" data-tip="${esc(def.label)} — drag onto the canvas, or press to add it">
          <span class="palette-icon" style="--c:${def.color}">${ICONS[type]}</span>
          <span class="palette-text"><span class="palette-name">${esc(def.label)}</span><span class="palette-desc">${esc(def.desc)}</span></span>
        </div>`;
      }).join('')}
    </div>`).join('') : '';
    paletteEl.innerHTML = baseHtml + extraHtml;

    paletteEl.querySelectorAll('.palette-card[data-type]').forEach((card) => {
      activateOnEnter(card);
      card.addEventListener('dragstart', (ev) => {
        ev.dataTransfer.setData('text/x-node-type', card.dataset.type);
        ev.dataTransfer.setData('text/plain', card.dataset.type);
        ev.dataTransfer.effectAllowed = 'copy';
        card.classList.add('dragging');
      });
      card.addEventListener('dragend', () => card.classList.remove('dragging'));
      card.addEventListener('click', () => {
        const rect = dom.canvasEl.getBoundingClientRect();
        const jitter = (state.nodes.length % 5) * 18;
        const world = clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
        addNode(card.dataset.type, world.x - NODE_W / 2 + jitter, world.y - 60 + jitter);
      });
    });

    for (const group of extraGroups) {
      if (typeof group.bind === 'function') group.bind();
    }
  }

  /* Drawer controller (<=619): the palette leaves the grid (base.css) and
     slides in over a scrim; one body class carries the state so scrim,
     transform and button aria all read the same fact. Esc goes through the
     overlay registry (registered after chrome.bind layers, so modals that
     open above the drawer close first). */
  function drawerIsOpen() {
    return document.body.classList.contains('palette-open');
  }
  function bindDrawer() {
    const btn = document.getElementById('btn-palette');
    const scrim = document.getElementById('palette-scrim');
    if (!btn || !scrim || btn.dataset.drawerBound) return;
    btn.dataset.drawerBound = '1';
    const open = () => {
      document.body.classList.add('palette-open');
      scrim.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
    };
    const close = (refocus = true) => {
      document.body.classList.remove('palette-open');
      scrim.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      if (refocus) btn.focus();
    };
    btn.addEventListener('click', () => (drawerIsOpen() ? close() : open()));
    scrim.addEventListener('click', () => close());
    AGS.ui.overlay.register({ isOpen: drawerIsOpen, close: () => close(true) });
  }

  AGS.ui.palette = { PALETTE_GROUPS, registerGroup, renderPalette, setPaletteView, paletteView, bindTabs, bindDrawer, activateOnEnter, drawerIsOpen };
})(globalThis.AGS = globalThis.AGS || {});
