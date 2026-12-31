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
const documents = AGS.ui.documents;
const ask = AGS.ui.ask;
const {
  toggleReview, reviewInputs, renderHumanReview, renderDeciderReview, renderBreakpointPause, hidePause,
} = AGS.ui.review;

/* ---------------- feature modules ---------------- */
const resourcesFeat = AGS.features.resources;
const servedGraphFeat = AGS.features.servedGraph;
const departmentsFeat = AGS.features.departments;
const templatesFeat = AGS.features.templates;
const libraryFeat = AGS.features.library;
const trailsFeat = AGS.features.trails;
const monitorFeat = AGS.features.monitor;
const memoryFeat = AGS.features.memory;
const copilotTools = AGS.features.copilot.tools;
const copilotRules = AGS.features.copilot.rules;
const copilotPlanner = AGS.features.copilot.plannerModel;
const copilotDrawer = AGS.features.copilot.drawer;

/* ---------------- engine modules ---------------- */
const { deciderFeedOf } = AGS.engine.decider;
const {
  planRun, chatReply, executePlan, runNodeTest,
  finishRun, cancelRun, interruptRun, chooseDeciderOverride, chooseReview, continueRun, chooseAsk,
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
AGS.ui.review.configure({
  chooseReview, chooseDeciderOverride, cancelRun,
  continueRun: () => {
    const node = state.resume && state.resume.node;
    if (node && node.type === 'ask') { ask.submit(); return; }
    continueRun();
  },
});
AGS.ui.ask.configure({
  chooseAsk,
  saveMemory: (items) => memoryFeat.saveRemembered(items),
  log,
  toast,
});
AGS.features.memory.configure({ log, toast });
AGS.ui.chat.configure({
  planRun, executePlan, finishRun, chatReply, runGraph: AGS.engine.run.runGraph,
  interruptRun,
  chatScope: () => AGS.features.departments.chatScope(),
  chatView: () => AGS.features.departments.chatView(),
});
AGS.engine.run.configure({
  isStalePage: () => AGS.ui.buildGuard.isStale(),
  setNodeStatus,
  setRunButton,
  setConsoleLive,
  showPause,
  hidePause,
  toggleReview,
  renderHumanReview: (node, ctx) => { resetPauseLabel(); renderHumanReview(node, ctx); },
  renderDeciderReview: (node, ctx) => { resetPauseLabel(); renderDeciderReview(node, ctx); },
  renderBreakpointPause: (node, ctx) => { resetPauseLabel(); renderBreakpointPause(node, ctx); },
  reviewInputs,
  renderAsk: (node, ctx) => ask.render(node, ctx),
  openConsole,
  log,
  toast,
  pushChat,
  addDocument: (doc) => documents.add(doc),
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

function resetPauseLabel() {
  const btn = document.getElementById('pause-continue');
  if (btn) btn.textContent = 'Continue';
}

function setRunButton(running) {
  const btn = document.getElementById('btn-run');
  btn.classList.toggle('running', running);
  btn.innerHTML = running
    ? `<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5"></rect></svg><span>Stop</span>`
    : `<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l10-6.5-10-6.5z"></path></svg><span>Run</span>`;
  if (AGS.ui.chat && AGS.ui.chat.renderCompose) AGS.ui.chat.renderCompose();
  if (!running && AGS.ui.chat && AGS.ui.chat.onRunFinished) AGS.ui.chat.onRunFinished();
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
function applyGraph(graph, doFit = true, options = {}) {
  state.queuedChat = [];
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
  if (!(options && options.preserveChat)) state.chat = [];
  graphNameEl.value = state.name;
  documents.clear();
  renderAll();
  renderChat();
  if (doFit) requestAnimationFrame(fitView);
}

/* ============================================================
   boot
   ============================================================ */
async function init() {
  AGS.ui.buildGuard.bind();
  AGS.ui.tips.bind(); // palette data-tip singleton (bind-only; no DOM at load)
  documents.bind();
  ask.bind();
  resourcesFeat.bind();
  servedGraphFeat.bind();
  renderPalette();
  AGS.ui.palette.bindTabs();
  resourcesFeat.loadOutputTemplates();
  resourcesFeat.loadAgentComponents();
  resourcesFeat.loadDesignComponents();
  copilotDrawer.bind();
  trailsFeat.bind();
  memoryFeat.bind();
  libraryFeat.bind();
  templatesFeat.bind();
  departmentsFeat.applyGraph = applyGraph;
  departmentsFeat.bind();
  AGS.ui.chrome.bind();
  AGS.ui.palette.bindDrawer(); // after chrome.bind so modal layers sit below the drawer (Esc closes them first)
  const catalog = await refreshLocalModels();
  const saved = loadSaved();
  const graph = (saved && normalizeGraph(saved)) || seedGraph();
  const migrated = saved ? templatesFeat.migrateSavedGraph(graph) : false;
  applyGraph(graph);
  if (migrated) {
    log('Health triage Intake max tokens updated from 256 to 1024.', 'info');
    saveState();
  }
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
  else if (catalog.hosted && !localModels().length) log('Model catalog: hosted preview uses browser mock models; run serve.py locally to load installed models.', 'info');
  else if (!localModels().length) log('Model catalog: no installed local model declares chat; node model lists are empty.', 'warn');
  else log(`Model catalog: ${localModels().length} installed local model${localModels().length === 1 ? '' : 's'}${catalog.cached ? ' (cached from the last served session)' : ''}.`, 'ok');
  /* Deep link: /?tab=production&graph=<g>&run=<stamp-or-run-id> lands directly on
     the run view. Otherwise the boot-time attention probe refreshes the tab
     badge if a run escalated since the last visit — one request, no polling
     afterwards (announceAttention runs inside the fetch; a missing route
     degrades at first view instead of nagging at boot). */
  if (monitorFeat && typeof location !== 'undefined'
    && (location.protocol === 'http:' || location.protocol === 'https:')) {
    monitorFeat.fetchMonitor().catch(() => { /* degrade happens at first view */ });
  }
  const deepLink = monitorFeat ? monitorFeat.parseDeepLink() : null;
  /* Plain ?tab=production (or the legacy tab=trails) opens the Production panel
     (graphs level via switchConsoleTab's showConsoleTrails); a graph/run deep
     link then lands on its specific view on top of that boot render. */
  const wantsTrails = monitorFeat && typeof URLSearchParams !== 'undefined'
    && ['production', 'trails'].includes(new URLSearchParams(location.search).get('tab'));
  if (wantsTrails) {
    openConsole();
    switchConsoleTab('trails');
    if (deepLink) monitorFeat.enterDeep(deepLink);
  } else {
    switchConsoleTab('log');
  }
  applyView();
  updateEmpty();
  log('Agent Graph Studio ready: local studio, nothing leaves this machine.', 'head');
  log('Drag from the palette, drag a port to connect (shift for a binding), or press Run to walk the graph.', 'info');
  log('Templates loads a pre-wired pattern; Download emits JSON, a LangGraph skeleton, and run steps.', 'info');
}

  init();
})(globalThis.AGS = globalThis.AGS || {});
