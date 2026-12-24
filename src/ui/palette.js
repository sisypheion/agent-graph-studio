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

  /* Features register extra palette groups as { html: () => string, bind?: () => void }. */
  function registerGroup(group) {
    if (!group || typeof group.html !== 'function') return;
    extraGroups.push(group);
  }

  function renderPalette() {
    const paletteEl = dom.paletteEl;
    const extraHtml = extraGroups.map((group) => group.html()).join('');
    paletteEl.innerHTML = PALETTE_GROUPS.map((g) => `
    <div class="palette-group">
      <div class="palette-group-title">${esc(g.title)}</div>
      ${g.types.map((type) => {
        const def = NODE_TYPES[type];
        if (!def || ICONS[type] == null) return ''; // stale script: never render "undefined"
        return `<div class="palette-card" draggable="true" data-type="${type}" title="Drag onto the canvas">
          <span class="palette-icon" style="--c:${def.color}">${ICONS[type]}</span>
          <span class="palette-text"><span class="palette-name">${esc(def.label)}</span><span class="palette-desc">${esc(def.desc)}</span></span>
        </div>`;
      }).join('')}
    </div>`).join('') + extraHtml;

    paletteEl.querySelectorAll('.palette-card[data-type]').forEach((card) => {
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

  AGS.ui.palette = { PALETTE_GROUPS, registerGroup, renderPalette };
})(globalThis.AGS = globalThis.AGS || {});
