/* Saved agents library (localStorage) and its modal. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};

  const { uid, esc } = AGS.core.util;
  const { state } = AGS.core.store;
  const { normalizeGraph, currentSnapshot, snapshotJson } = AGS.domain.graph;
  const consoleUi = AGS.ui.console;
  const { download } = AGS.ui.exportModal;
  const modalUi = AGS.ui.modal;
  const overlayUi = AGS.ui.overlay;

  let fx = {
    applyGraph() {},
    refreshDesigns() {},
  };
  function configure(effects = {}) { fx = { ...fx, ...effects }; }

  const LIB_KEY = 'agent-graph-studio:library:v1';

  function libraryAll() {
    try {
      const arr = JSON.parse(localStorage.getItem(LIB_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  function libraryWrite(entries) {
    try {
      localStorage.setItem(LIB_KEY, JSON.stringify(entries));
    } catch {
      consoleUi.toast('Could not write the saved-agents library (storage error)', true);
    }
  }

  function saveToLibrary() {
    const name = String(state.name || '').trim() || 'Untitled graph';
    if (state.running) {
      consoleUi.toast('Stop the running graph before saving it', true);
      return;
    }
    const entries = libraryAll();
    const idx = entries.findIndex((e) => String((e.snapshot && e.snapshot.name) || '').trim() === name);
    if (idx >= 0) {
      if (!confirm(`"${name}" is already in saved agents. Replace it?`)) return;
      entries[idx] = { id: entries[idx].id, name, savedAt: Date.now(), snapshot: currentSnapshot() };
      consoleUi.log(`Library updated: "${name}"`, 'ok');
      consoleUi.toast(`Updated "${name}" in saved agents`);
    } else {
      entries.unshift({ id: uid('lib'), name, savedAt: Date.now(), snapshot: currentSnapshot() });
      consoleUi.log(`Library saved: "${name}" (${state.nodes.length} nodes)`, 'ok');
      consoleUi.toast(`Saved "${name}" to saved agents`);
    }
    libraryWrite(entries);
    renderLibrary();
    fx.refreshDesigns();
    AGS.features.dirty && AGS.features.dirty.markClean('library snapshot');
  }

  // Safety snapshot for the open dialog's Replace path: silently upserts the
  // CURRENT graph as a same-name entry (no confirm — replacing one's own
  // latest snapshot is the point of a pre-replace snapshot).
  function snapshotCurrent() {
    const name = String(state.name || '').trim() || 'Untitled graph';
    const entries = libraryAll();
    const idx = entries.findIndex((e) => String((e.snapshot && e.snapshot.name) || '').trim() === name);
    const entry = { id: idx >= 0 ? entries[idx].id : uid('lib'), name, savedAt: Date.now(), snapshot: currentSnapshot() };
    if (idx >= 0) entries[idx] = entry; else entries.unshift(entry);
    libraryWrite(entries);
    renderLibrary();
    AGS.features.dirty && AGS.features.dirty.markClean('library snapshot');
    return entry;
  }
  function openLibraryGraph(id) {
    const entry = libraryAll().find((e) => e.id === id);
    if (!entry || !entry.snapshot) return;
    if (state.running) {
      consoleUi.toast('Stop the running graph first', true);
      return;
    }
    if (!confirm(`Open "${entry.name}" in the editor? This replaces the graph on the canvas.`)) return;
    const graph = normalizeGraph(entry.snapshot);
    if (!graph) {
      consoleUi.toast('This saved snapshot could not be normalized', true);
      return;
    }
    graph.remaps.forEach((r) => consoleUi.log(`Model remap: "${r.from}" -> "${r.to}"`, 'warn'));
    fx.applyGraph(graph);
    closeLibrary();
    consoleUi.log(`Opened "${graph.name}" from saved agents (${graph.nodes.length} nodes)`, 'ok');
    consoleUi.toast(`Opened "${graph.name}"`);
  }

  function downloadFromLibrary(id) {
    const entry = libraryAll().find((e) => e.id === id);
    if (!entry || !entry.snapshot) return;
    download(`${entry.snapshot.name || 'graph'}.json`, snapshotJson(entry.snapshot), 'application/json');
    consoleUi.log(`Downloaded "${entry.snapshot.name}" from saved agents`, 'ok');
    AGS.features.dirty && AGS.features.dirty.markClean('library download');
  }

  function deleteFromLibrary(id) {
    const entry = libraryAll().find((e) => e.id === id);
    if (!entry) return;
    if (!confirm(`Delete "${entry.name}" from saved agents? (A downloaded file of it on disk is untouched.)`)) return;
    libraryWrite(libraryAll().filter((e) => e.id !== id));
    consoleUi.log(`Library deleted: "${entry.name}"`, 'info');
    renderLibrary();
    fx.refreshDesigns();
  }

  function libraryAge(ts) {
    const mins = Math.round((Date.now() - ts) / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins} min ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `${hrs} h ago`;
    return new Date(ts).toISOString().slice(0, 10);
  }

  let libTab = 'graphs'; // 'graphs' | 'departments'
  function renderLibrary() {
    const list = document.getElementById('library-list');
    if (!list) return;
    document.querySelectorAll('.lib-tabs .tab').forEach((b) => b.classList.toggle('active', b.dataset.libtab === libTab));
    if (libTab === 'departments') {
      AGS.features.departments.renderLibraryTab(list);
      return;
    }
    const entries = libraryAll().slice().sort((a, b) => b.savedAt - a.savedAt);
    if (!entries.length) {
      list.innerHTML = `<div class="library-empty library-empty-panel">
        <div class="library-empty-title">No saved agents yet</div>
        <p>Save the current graph as a named snapshot in this browser. Each saved row's Download button also keeps a durable JSON file.</p>
        <button type="button" class="btn primary" data-lib-save-empty>Save current agent</button>
      </div>`;
      return;
    }
    list.innerHTML = entries.map((e) => {
      const snap = e.snapshot || {};
      return `
      <div class="library-row" data-lib-row="${esc(e.id)}" title="Double-click to open in the editor">
        <div class="library-info">
          <b>${esc(snap.name || e.name || 'Untitled graph')}</b>
          <span class="library-meta">${Array.isArray(snap.nodes) ? snap.nodes.length : 0} nodes &middot; ${Array.isArray(snap.edges) ? snap.edges.length : 0} edges &middot; saved ${libraryAge(e.savedAt)}</span>
        </div>
        <div class="library-actions">
          <button class="btn tiny ghost" data-lib-open="${esc(e.id)}" title="Open in the editor (replaces the graph on the canvas)">Open</button>
          <button class="btn tiny ghost" data-lib-download="${esc(e.id)}">Download</button>
          <button class="btn tiny danger" data-lib-delete="${esc(e.id)}">Delete</button>
        </div>
      </div>`;
    }).join('');
  }

  function libraryModal() {
    return document.getElementById('library-modal');
  }

  function openLibrary(tab) {
    if (tab === 'departments') libTab = 'departments';
    renderLibrary();
    modalUi.open(libraryModal());
  }
  function setLibraryTab(tab) {
    libTab = tab === 'departments' ? 'departments' : 'graphs';
    renderLibrary();
  }

  function closeLibrary() {
    modalUi.close(libraryModal());
  }

  let bound = false;
  function bind() {
    if (bound) return;
    bound = true;
    AGS.core.store.setReplaceSnapshotHook(snapshotCurrent);
    document.getElementById('btn-library').addEventListener('click', () => openLibrary());
    document.querySelectorAll('.lib-tabs .tab').forEach((b) => b.addEventListener('click', () => setLibraryTab(b.dataset.libtab)));
    /* The Departments tab rides in the Library panel: its rows open the same
       overview/agent views the departments modal did. */
    AGS.features.departments.bindRows(document.getElementById('library-list'), closeLibrary);
    document.getElementById('library-save').addEventListener('click', saveToLibrary);
    document.getElementById('library-close').addEventListener('click', closeLibrary);
    document.getElementById('library-list').addEventListener('click', (ev) => {
      if (ev.target.closest('[data-lib-save-empty]')) return saveToLibrary();
      const openBtn = ev.target.closest('[data-lib-open]');
      if (openBtn) return openLibraryGraph(openBtn.dataset.libOpen);
      const dlBtn = ev.target.closest('[data-lib-download]');
      if (dlBtn) return downloadFromLibrary(dlBtn.dataset.libDownload);
      const delBtn = ev.target.closest('[data-lib-delete]');
      if (delBtn) deleteFromLibrary(delBtn.dataset.libDelete);
    });
    document.getElementById('library-list').addEventListener('dblclick', (ev) => {
      if (ev.target.closest && ev.target.closest('button')) return;
      const row = ev.target.closest && ev.target.closest('[data-lib-row]');
      if (row) openLibraryGraph(row.dataset.libRow);
    });
    const modal = libraryModal();
    modalUi.bindDismiss(modal, closeLibrary);
    overlayUi.register({ isOpen: () => modalUi.isOpen(modal), close: closeLibrary });
  }

  AGS.features.library = {
    configure,
    bind,
    LIB_KEY,
    libraryAll,
    renderLibrary,
    openLibrary,
    setLibraryTab,
    closeLibrary,
    saveToLibrary,
    openLibraryGraph,
    snapshotCurrent,
    downloadFromLibrary,
    deleteFromLibrary,
  };
})(globalThis.AGS = globalThis.AGS || {});
