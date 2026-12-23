(function (AGS) {
  'use strict';

  /* ============================================================
     Agent Graph Studio - composition root
     Wires layers, injects effects, exposes window.GraphCopilot and boots.
     ============================================================ */

/* ---------------- utilities ---------------- */
const { clone } = AGS.core.util;

/* ---------------- node model catalog ---------------- */
const { refreshLocalModels } = AGS.domain.models;
const localModels = () => AGS.domain.models.localModels();

/* ---------------- state ---------------- */
const { DEFAULT_SCHEMA } = AGS.domain.schema;
const { state, saveState, saveStateSoon, loadSaved } = AGS.core.store;
state.schema = clone(DEFAULT_SCHEMA);
const { seedGraph, normalizeGraph } = AGS.domain.graph;

/* ---------------- ui modules ---------------- */
const { renderEdges } = AGS.ui.canvas;
const { renderAll, updateEmpty } = AGS.ui.render;
const { applyView, fitView } = AGS.ui.view;
const { setSelection, renderInspector } = AGS.ui.inspector;
const { renderPalette } = AGS.ui.palette;
const { openConsole, log, toast } = AGS.ui.console;
const { pushChat, renderChat, switchConsoleTab } = AGS.ui.chat;
const {
  toggleReview, reviewInputs, renderHumanReview, renderDeciderReview, hidePause,
} = AGS.ui.review;

/* ---------------- feature modules ---------------- */
const resourcesFeat = AGS.features.resources;
const servedGraphFeat = AGS.features.servedGraph;
const departmentsFeat = AGS.features.departments;
const templatesFeat = AGS.features.templates;
const libraryFeat = AGS.features.library;
const trailsFeat = AGS.features.trails;
const copilotTools = AGS.features.copilot.tools;
const copilotRules = AGS.features.copilot.rules;
const copilotPlanner = AGS.features.copilot.plannerModel;
const copilotDrawer = AGS.features.copilot.drawer;

/* ---------------- engine modules ---------------- */
const { deciderFeedOf } = AGS.engine.decider;
const {
  planRun, chatReply, executePlan, runNodeTest,
  finishRun, cancelRun, chooseDeciderOverride, chooseReview, continueRun,
} = AGS.engine.run;

AGS.domain.graph.configure({ getState: () => state });
AGS.domain.exporter.configure({ getState: () => state });
AGS.domain.validate.configure({
  getState: () => state,
  deciderFeedOf,
  fx: { openConsole, log, toast },
});
/* Glide node positions from `from` to `to` (a Map id -> {x, y}) over
   ~240ms, tweening the underlying state and the card transforms, then
   hand off to the caller's finish. Reduced motion lands in one frame.
   Edges are re-measured from the DOM each frame, so they track. */
function animateLayout(from, to, done) {
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reduced) { done(); return; }
  const start = performance.now();
  const DUR = 240;
  const step = (now) => {
    const t = Math.min(1, (now - start) / DUR);
    const ease = 1 - Math.pow(1 - t, 3);
    for (const n of state.nodes) {
      const a = from.find((s) => s.id === n.id);
      const b = to.get(n.id);
      if (!a || !b) continue;
      n.x = Math.round(a.x + (b.x - a.x) * ease);
      n.y = Math.round(a.y + (b.y - a.y) * ease);
      const el = document.querySelector(`.node[data-id="${n.id}"]`);
      if (el) el.style.transform = `translate(${n.x}px, ${n.y}px)`;
    }
    AGS.ui.canvas.scheduleEdges();
    if (t < 1) requestAnimationFrame(step);
    else done();
  };
  requestAnimationFrame(step);
}

AGS.domain.layout.configure({
  getState: () => state,
  fx: {
    renderAll,
    animate: animateLayout,
    scheduleFitView: () => requestAnimationFrame(fitView),
    saveStateSoon,
    log,
    toast,
  },
});
AGS.domain.mutations.configure({
  renderAll,
  renderEdges,
  renderInspector,
  setSelection,
  saveStateSoon,
  saveState,
  log,
  toast,
  agentComponentById: resourcesFeat.agentComponentById,
  outputTemplateById: resourcesFeat.outputTemplateById,
});

AGS.ui.inspector.configure({
  log,
  toast,
  agentComponentById: resourcesFeat.agentComponentById,
  templateBindRowsHtml: resourcesFeat.templateBindRowsHtml,
});
AGS.ui.drag.configure({
  runNodeTest,
  addAgentNode: resourcesFeat.addAgentNode,
  expandAgentIntoNode: resourcesFeat.expandAgentIntoNode,
  toast,
});
AGS.ui.review.configure({ chooseReview, chooseDeciderOverride, continueRun, cancelRun });
AGS.ui.chat.configure({
  planRun, executePlan, finishRun, chatReply, runGraph: AGS.engine.run.runGraph,
});
AGS.engine.run.configure({
  setNodeStatus,
  setRunButton,
  setConsoleLive,
  showPause,
  hidePause,
  toggleReview,
  renderHumanReview,
  renderDeciderReview,
  reviewInputs,
  openConsole,
  log,
  toast,
  pushChat,
  renderAll,
  renderEdges,
  renderInspector,
  setSelection,
});

resourcesFeat.configure({
  libraryAll: libraryFeat.libraryAll,
  openLibraryGraph: libraryFeat.openLibraryGraph,
  applyGraph,
});
servedGraphFeat.configure({ refreshDesigns: resourcesFeat.loadDesignComponents });
libraryFeat.configure({ applyGraph, refreshDesigns: resourcesFeat.refreshDesignSection });
templatesFeat.configure({ applyGraph });
AGS.ui.chrome.configure({ applyGraph, openCopilot: copilotDrawer.openCopilot });

/* ---------------- element handles ---------------- */
const { nodesEl, consoleDotEl, graphNameEl } = AGS.core.dom;
copilotTools.configure({
  renderAll,
  saveState,
  saveStateSoon,
  log,
  toast,
  templateList: () => templatesFeat.templateList(),
  loadTemplate: (id) => templatesFeat.loadTemplate(id),
  setGraphName: (name) => { graphNameEl.value = name; },
});
window.GraphCopilot = {
  tools: copilotTools.COPILOT_TOOLS,
  plan: copilotRules.planCopilot,
  run: copilotTools.runCopilotTool,
  modelPlan: copilotPlanner.requestModelPlan,
  model: () => copilotDrawer.modelName(),
};
AGS.ui.drag.bind();

const nodeById = (id) => state.nodes.find((n) => n.id === id);

/* ---------------- run hooks (DOM adapters) ---------------- */
function setNodeStatus(id, status) {
  state.nodeStatus[id] = status;
  const el = nodesEl.querySelector(`.node[data-id="${id}"]`);
  if (el) el.dataset.status = status;
}

function setRunButton(running) {
  const btn = document.getElementById('btn-run');
  btn.classList.toggle('running', running);
  btn.innerHTML = running
    ? `<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5"></rect></svg><span>Stop</span>`
    : `<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l10-6.5-10-6.5z"></path></svg><span>Run</span>`;
}

function showPause(text) {
  const bar = document.getElementById('pause-bar');
  const txt = document.getElementById('pause-text');
  if (txt) txt.textContent = text;
  if (bar) bar.hidden = false;
}

function setConsoleLive(live) {
  consoleDotEl.classList.toggle('live', !!live);
}

/* ============================================================
   export / import / persistence
   ============================================================ */
function applyGraph(graph, doFit = true) {
  if (state.running) cancelRun(true);
  servedGraphFeat.clearTarget();
  state.name = graph.name;
  state.nodes = graph.nodes;
  state.edges = graph.edges;
  state.schema = graph.schema && graph.schema.length ? graph.schema : clone(DEFAULT_SCHEMA);
  state.breakpoints = new Set(graph.breakpoints || []);
  state.selection = { kind: null, id: null };
  state.nodeStatus = {};
  state.edgeStatus = {};
  state.nodeOutput = {};
  state.chat = [];
  graphNameEl.value = state.name;
  renderAll();
  renderChat();
  if (doFit) requestAnimationFrame(fitView);
}

/* ============================================================
   boot
   ============================================================ */
async function init() {
  resourcesFeat.bind();
  servedGraphFeat.bind();
  renderPalette();
  resourcesFeat.loadOutputTemplates();
  resourcesFeat.loadAgentComponents();
  resourcesFeat.loadDesignComponents();
  copilotDrawer.bind();
  trailsFeat.bind();
  libraryFeat.bind();
  templatesFeat.bind();
  departmentsFeat.applyGraph = applyGraph;
  departmentsFeat.bind();
  AGS.ui.chrome.bind();
  const catalog = await refreshLocalModels();
  const saved = loadSaved();
  const graph = (saved && normalizeGraph(saved)) || seedGraph();
  applyGraph(graph);
  if (Array.isArray(graph.remaps) && graph.remaps.length) {
    const grouped = new Map();
    graph.remaps.forEach((r) => {
      const key = `"${r.from}" -> "${r.to}"`;
      grouped.set(key, (grouped.get(key) || 0) + 1);
    });
    grouped.forEach((count, key) => log(`Model remap: ${key} (${count} node${count === 1 ? '' : 's'})`, 'warn'));
    /* "Remap once" includes the store: persist the migrated graph so the
       receipt is not replayed on every reload. */
    saveState();
  }
  if (catalog.error) log(`Model catalog: ${catalog.error}`, 'warn');
  else if (!localModels().length) log('Model catalog: no installed local model declares chat; node model lists are empty.', 'warn');
  else log(`Model catalog: ${localModels().length} installed local model${localModels().length === 1 ? '' : 's'}${catalog.cached ? ' (cached from the last served session)' : ''}.`, 'ok');
  switchConsoleTab('log');
  applyView();
  updateEmpty();
  log('Agent Graph Studio ready: local studio, nothing leaves this machine.', 'head');
  log('Drag from the palette, drag a port to connect (shift for a binding), or press Run to walk the graph.', 'info');
  log('Templates loads a pre-wired pattern; Download emits JSON, a LangGraph skeleton, and run steps.', 'info');
}

  init();
})(globalThis.AGS = globalThis.AGS || {});
