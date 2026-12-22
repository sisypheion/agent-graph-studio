/* Shell chrome: toolbar controls, graph rename, UI module binds, and shortcuts. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { state, STORAGE_KEY, saveStateSoon } = AGS.core.store;
  const { seedGraph, normalizeGraph, graphJson } = AGS.domain.graph;
  const { validateGraph } = AGS.domain.validate;
  const { tidy, undoTidy, canUndo } = AGS.domain.layout;
  const { deleteSelection, duplicateNode } = AGS.domain.mutations;
  const { runGraph } = AGS.engine.run;
  const { setSelection } = AGS.ui.inspector;
  const { zoomAt, zoomCenter, fitView } = AGS.ui.view;
  const consoleUi = AGS.ui.console;
  const modalUi = AGS.ui.modal;
  const overlayUi = AGS.ui.overlay;
  const exportUi = AGS.ui.exportModal;
  const dom = AGS.core.dom;

  let fx = {
    applyGraph() {},
    openCopilot() {},
  };
  function configure(effects = {}) { fx = { ...fx, ...effects }; }

  const nodeById = (id) => state.nodes.find((n) => n.id === id);

  let bound = false;
  function bind() {
    if (bound) return;
    bound = true;

    document.getElementById('btn-state').addEventListener('click', () => setSelection('state', null));
    document.getElementById('btn-validate').addEventListener('click', validateGraph);
    const refreshUndo = () => {
      const btn = document.getElementById('btn-undo-layout');
      if (btn) btn.hidden = !canUndo();
    };
    document.getElementById('btn-tidy').addEventListener('click', () => { tidy(); refreshUndo(); });
    document.getElementById('btn-undo-layout').addEventListener('click', () => { undoTidy(); refreshUndo(); });
    document.getElementById('btn-run').addEventListener('click', runGraph);
    document.getElementById('btn-reset').addEventListener('click', () => {
      if (!confirm('Reset to the demo graph? This clears your local autosave.')) return;
      try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
      fx.applyGraph(seedGraph());
      dom.consoleBodyEl.innerHTML = '';
      consoleUi.log('Demo graph restored', 'ok');
    });

    document.getElementById('btn-import').addEventListener('click', () => document.getElementById('file-import').click());
    document.getElementById('file-import').addEventListener('change', async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (!file) return;
      try {
        const graph = normalizeGraph(JSON.parse(await file.text()));
        if (!graph) throw new Error('Not a graph file');
        fx.applyGraph(graph);
        consoleUi.log(`Uploaded ${graph.name}: ${graph.nodes.length} nodes`, 'ok');
        consoleUi.toast('Graph uploaded');
      } catch (err) {
        consoleUi.toast(`Upload failed: ${err.message}`, true);
      }
    });

    document.getElementById('zoom-in').addEventListener('click', () => zoomCenter(1.2));
    document.getElementById('zoom-out').addEventListener('click', () => zoomCenter(1 / 1.2));
    document.getElementById('zoom-fit').addEventListener('click', fitView);
    document.getElementById('zoom-label').addEventListener('click', () => {
      const rect = dom.canvasEl.getBoundingClientRect();
      zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 1 / state.view.zoom);
    });

    consoleUi.bind();

    dom.graphNameEl.addEventListener('input', () => { state.name = dom.graphNameEl.value; saveStateSoon(); });
    dom.graphNameEl.addEventListener('change', () => { consoleUi.log(`Renamed graph to "${state.name || 'Untitled'}"`); });

    AGS.ui.chat.bind();
    AGS.ui.review.bind();

    exportUi.bind();
    overlayUi.register({ isOpen: () => modalUi.isOpen(dom.modalEl), close: exportUi.closeModal });

    document.addEventListener('keydown', (ev) => {
      const t = ev.target;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (ev.key === 'Escape') {
        if (overlayUi.closeTop()) return;
        if (!typing) setSelection(null, null);
        return;
      }
      if (typing) return;
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'z') {
        if (canUndo()) { ev.preventDefault(); undoTidy(); refreshUndo(); }
        return;
      }
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        fx.openCopilot();
        return;
      }
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'd') {
        ev.preventDefault();
        if (state.selection.kind === 'node') {
          const node = nodeById(state.selection.id);
          if (node) duplicateNode(node);
        }
        return;
      }
      if (ev.key === 'Delete' || ev.key === 'Backspace') {
        ev.preventDefault();
        deleteSelection();
      }
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'e') {
        ev.preventDefault();
        exportUi.openExport();
      }
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') {
        ev.preventDefault();
        exportUi.download(`${state.name || 'graph'}.json`, graphJson(), 'application/json');
        consoleUi.log('Downloaded graph as JSON');
      }
    });
  }

  AGS.ui.chrome = { configure, bind };
})(globalThis.AGS = globalThis.AGS || {});
