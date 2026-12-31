/* Cached DOM element handles. Resolved lazily so core modules still load in Node tests. */
(function (AGS) {
  'use strict';

  AGS.core = AGS.core || {};

  const IDS = {
    canvasEl: 'canvas',
    worldEl: 'world',
    edgesEl: 'edges',
    nodesEl: 'nodes',
    inspectorEl: 'inspector',
    paletteEl: 'palette-list',
    consoleEl: 'console',
    consoleBodyEl: 'console-body',
    consoleDotEl: 'console-dot',
    runsBodyEl: 'runs-body',
    reportsBodyEl: 'reports-body',
    trailsBodyEl: 'trails-console-body',
    documentsBodyEl: 'documents-body',
    graphNameEl: 'graph-name',
    statsEl: 'graph-stats',
    kebabBtnEl: 'btn-kebab',
    kebabMenuEl: 'kebab-menu',
    kebabStatsEl: 'kebab-stats',
    emptyEl: 'canvas-empty',
    zoomLabelEl: 'zoom-label',
    toastWrapEl: 'toast-wrap',
    modalEl: 'modal',
    modalCodeEl: 'modal-code',
    modalNoteEl: 'modal-note',
  };

  const cache = {};
  function byId(id) {
    if (!(id in cache)) cache[id] = document.getElementById(id);
    return cache[id];
  }

  const dom = { byId };
  for (const [key, id] of Object.entries(IDS)) {
    Object.defineProperty(dom, key, { enumerable: true, get: () => byId(id) });
  }

  AGS.core.dom = dom;
})(globalThis.AGS = globalThis.AGS || {});
