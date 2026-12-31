/* Top-level rendering orchestration and toolbar stats. */
(function (AGS) {
  'use strict';

  AGS.ui = AGS.ui || {};

  const { state } = AGS.core.store;
  const dom = AGS.core.dom;

  function renderAll() {
    AGS.ui.canvas.renderNodes();
    AGS.ui.canvas.renderEdges();
    AGS.ui.inspector.renderInspector();
    renderStats();
    updateEmpty();
  }

  function renderStats() {
    const flow = state.edges.filter((e) => e.kind !== 'resource').length;
    const text = `${state.nodes.length} nodes \u00b7 ${flow} edges`;
    dom.statsEl.textContent = text;
    // kebab stats row mirrors the badge so both surfaces render the same string
    dom.kebabStatsEl.textContent = text;
  }

  function updateEmpty() {
    dom.emptyEl.hidden = state.nodes.length > 0;
  }

  AGS.ui.render = { renderAll, renderStats, updateEmpty };
})(globalThis.AGS = globalThis.AGS || {});
