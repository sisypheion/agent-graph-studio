/* Shell chrome: toolbar controls, graph rename, UI module binds, and shortcuts. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { state, STORAGE_KEY, saveStateSoon } = AGS.core.store;
  const { seedGraph, normalizeGraph } = AGS.domain.graph;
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
      const chip = document.getElementById('undo-tidy-chip');
      if (chip) chip.hidden = !canUndo();
    };
    /* Tidy and its undo chip live in the canvas toolbar (step 6): the chip is
       the undo affordance itself, visible only while a tidy can be undone.
       The topbar's retired buttons keep their markup until the step-7 sweep. */
    document.getElementById('canvas-tidy').addEventListener('click', () => { tidy(); refreshUndo(); });
    document.getElementById('undo-tidy-chip').addEventListener('click', () => { undoTidy(); refreshUndo(); });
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
        openOpenDialog(graph);
      } catch (err) {
        consoleUi.toast(`Upload failed: ${err.message}`, true);
      }
    });

    // Open dialog (plan §0.1): the parsed file never touches state until the
    // user picks a route. Open-as-new is the default (Enter); Replace snapshots
    // the existing graph into Library first; Cancel discards silently.
    let pendingGraph = null;
    const openModalEl = dom.byId('open-modal');
    const setOpenModal = (open) => {
      openModalEl.hidden = !open;
      if (open) document.getElementById('open-as-new').focus();
    };
    function openOpenDialog(graph) {
      pendingGraph = graph;
      document.getElementById('open-modal-note').textContent =
        `"${graph.name || 'graph'}.json" — ${graph.nodes.length} nodes, ${graph.edges.length} edges`;
      setOpenModal(true);
    }
    const finishOpen = (message, applyFn) => {
      const graph = pendingGraph;
      pendingGraph = null;
      setOpenModal(false);
      try {
        applyFn(graph);
        consoleUi.log(message(graph), 'ok');
      } catch (err) {
        consoleUi.toast(`Open failed: ${err.message}`, true);
      }
    };
    document.getElementById('open-as-new').addEventListener('click', () => finishOpen(
      (g) => `Opened ${g.name || 'graph'}: ${g.nodes.length} nodes (previous graph keeps its autosave)`,
      (g) => fx.applyGraph(g),
    ));
    document.getElementById('open-replace').addEventListener('click', () => finishOpen(
      (g) => `Replaced current with ${g.name || 'graph'}: ${g.nodes.length} nodes (prior snapshot saved)`,
      (g) => { AGS.features.library.snapshotCurrent(); fx.applyGraph(g); },
    ));
    document.getElementById('open-cancel').addEventListener('click', () => {
      pendingGraph = null;
      setOpenModal(false);
      consoleUi.log('Open cancelled — nothing changed');
    });
    document.getElementById('open-modal-close').addEventListener('click', () => {
      pendingGraph = null;
      setOpenModal(false);
      consoleUi.log('Open cancelled — nothing changed');
    });
    openModalEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); document.getElementById('open-as-new').click(); }
    });
    overlayUi.register({ isOpen: () => modalUi.isOpen(openModalEl), close: () => { pendingGraph = null; setOpenModal(false); return true; } });

    document.getElementById('zoom-in').addEventListener('click', () => zoomCenter(1.2));
    document.getElementById('zoom-out').addEventListener('click', () => zoomCenter(1 / 1.2));
    document.getElementById('zoom-fit').addEventListener('click', fitView);
    document.getElementById('zoom-label').addEventListener('click', () => {
      const rect = dom.canvasEl.getBoundingClientRect();
      zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 1 / state.view.zoom);
    });

    // Overflow kebab: rows dispatch the same handlers as the buttons they shed,
    // so every action keeps exactly one implementation. Row/menu visibility is
    // CSS (five-band ladder); these gates only mirror it inside the menu.
    const setKebab = (open) => {
      dom.kebabMenuEl.hidden = !open;
      dom.kebabBtnEl.setAttribute('aria-expanded', String(open));
      dom.kebabBtnEl.classList.toggle('is-open', open);
    };
    dom.kebabBtnEl.addEventListener('click', () => setKebab(dom.kebabMenuEl.hidden));
    document.addEventListener('click', (ev) => {
      if (dom.kebabMenuEl.hidden) return;
      const t = ev.target;
      if (t && t.closest && (t.closest('#kebab-menu') || t.closest('#btn-kebab'))) return;
      setKebab(false);
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape' || dom.kebabMenuEl.hidden) return;
      const t = ev.target;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (typing) return;
      setKebab(false);
      dom.kebabBtnEl.focus();
    });
    const kebabRows = [
      ['kr-state', 'btn-state'],
      ['kr-memory', 'btn-memory'],
      ['kr-templates', 'btn-templates'],
      ['kr-import', 'btn-import'],
      ['kr-export', 'btn-export'],
      ['kr-validate', 'btn-validate'],
    ];
    for (const [rowId, btnId] of kebabRows) {
      document.getElementById(rowId).addEventListener('click', () => {
        dom.byId(btnId).click();
        setKebab(false);
      });
    }

    consoleUi.bind();

    dom.graphNameEl.addEventListener('input', () => { state.name = dom.graphNameEl.value; saveStateSoon(); });
    dom.graphNameEl.addEventListener('change', () => {
      consoleUi.log(`Renamed graph to "${state.name || 'Untitled'}"`);
      AGS.features.dirtyRenameChip();
    });

    // Clicking anywhere in the field focuses the input (dot + padding included)
    document.querySelector('.graph-field').addEventListener('mousedown', (ev) => {
      if (ev.target !== dom.graphNameEl) {
        ev.preventDefault();
        dom.graphNameEl.focus();
      }
    });

    // Trigger pressed states: a topbar control reads .is-open while the surface
    // it opens is showing. Synced from the surfaces themselves (observers), so
    // opens and EVERY close path stay in step.
    const triggers = [
      { btn: 'btn-library', isOpen: () => { const m = dom.byId('library-modal'); return m ? !m.hidden : false; } },
      { btn: 'btn-memory', isOpen: () => { const m = dom.byId('memory-modal'); return m ? !m.hidden : false; } },
      { btn: 'btn-state', isOpen: () => state.selection.kind === 'state' },
    ];
    const syncPressed = () => {
      for (const tr of triggers) {
        const b = document.getElementById(tr.btn);
        const open = tr.isOpen();
        b.classList.toggle('is-open', open);
        b.setAttribute('aria-expanded', String(open));
      }
    };
    const pressedObs = new MutationObserver(syncPressed);
    pressedObs.observe(dom.byId('library-modal'), { attributes: true, attributeFilter: ['hidden'] });
    pressedObs.observe(dom.byId('memory-modal'), { attributes: true, attributeFilter: ['hidden'] });
    pressedObs.observe(dom.inspectorEl, { childList: true });
    syncPressed();

    AGS.features.dirty.bind();
    AGS.features.dirtyRenameChip = (() => {
      const chip = document.getElementById('rename-chip');
      if (!chip) return () => {};
      let hideTimer = null;
      return () => {
        chip.hidden = false;
        chip.classList.add('show');
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => {
          chip.classList.remove('show');
          setTimeout(() => { if (!chip.classList.contains('show')) chip.hidden = true; }, 400);
        }, 2200);
      };
    })();

    AGS.ui.chat.bind();
    AGS.ui.review.bind();

    exportUi.bind();
    overlayUi.register({ isOpen: () => modalUi.isOpen(dom.modalEl), close: exportUi.closeModal });

    document.addEventListener('keydown', (ev) => {
      const t = ev.target;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (ev.key === 'Escape') {
        if (!dom.kebabMenuEl.hidden) return; // kebab is topmost; its own handler closes it there
        const openTrigger = triggers.slice().reverse().find((tr) => tr.isOpen());
        const closed = overlayUi.closeTop();
        if (!closed && !typing) setSelection(null, null);
        syncPressed();
        if (openTrigger) document.getElementById(openTrigger.btn).focus();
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
        exportUi.openExport(); // Cmd+S opens the download modal, never a silent download
      }
    });
  }

  AGS.ui.chrome = { configure, bind };
})(globalThis.AGS = globalThis.AGS || {});
