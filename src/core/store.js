/* Shared graph state and best-effort localStorage persistence. */
(function (AGS) {
  'use strict';
  AGS.core = AGS.core || {};

  const STORAGE_KEY = 'agent-graph-studio:v2';

  const state = {
    name: 'support-triage',
    nodes: [],
    edges: [],
    schema: [],
    selection: { kind: null, id: null },
    view: { x: 0, y: 0, zoom: 1 },
    nodeStatus: {},
    edgeStatus: {},
    nodeOutput: {},
    breakpoints: new Set(),
    running: false,
    runId: 0,
    resume: null,
    lastMessage: 'Where is my refund?',
    chat: [],
    queuedChat: [],
    documents: [],
    consoleTab: 'log',
  };

  let saveTimer = 0;
  /* While a department overview is on the canvas, autosave is paused so the
     generated roster layout never overwrites the working graph's autosave. */
  let autosavePaused = false;

  function snapshotState() {
    return {
      name: state.name,
      schema: state.schema,
      breakpoints: [...state.breakpoints],
      nodes: state.nodes,
      edges: state.edges,
    };
  }

  let dirtyHook = null;
  function setDirtyHook(fn) {
    dirtyHook = fn || null;
  }

  let consoleTabHook = null;
  function setConsoleTabHook(fn) {
    consoleTabHook = fn || null;
  }
  function notifyConsoleTab(tab) {
    if (consoleTabHook) consoleTabHook(tab);
  }

  let replaceSnapshotHook = null;
  function setReplaceSnapshotHook(fn) {
    replaceSnapshotHook = fn || null;
  }
  function notifyReplaceSnapshot() {
    if (replaceSnapshotHook) replaceSnapshotHook();
  }

  function saveStateSoon() {
    if (dirtyHook) dirtyHook();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveState, 350);
  }

  function saveState() {
    if (autosavePaused) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshotState()));
    } catch { /* file:// or private mode: autosave is best-effort */ }
  }

  function setAutosavePaused(paused) {
    autosavePaused = !!paused;
  }

  function loadSaved() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  AGS.core.store = { STORAGE_KEY, state, snapshotState, saveState, saveStateSoon, setAutosavePaused, setDirtyHook, setConsoleTabHook, notifyConsoleTab, setReplaceSnapshotHook, notifyReplaceSnapshot, loadSaved };
})(globalThis.AGS = globalThis.AGS || {});
