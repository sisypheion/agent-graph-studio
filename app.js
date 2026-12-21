'use strict';

/* ============================================================
   Agent Graph Studio — a drag-and-drop DAG studio for LangGraph
   Single-page, no dependencies. State is the graph; the DOM is a view.
   ============================================================ */

/* ---------------- utilities ---------------- */
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clone = (v) => JSON.parse(JSON.stringify(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let uidSeq = 0;
const uid = (prefix = 'n') => `${prefix}_${(++uidSeq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const SVG_NS = 'http://www.w3.org/2000/svg';

/* ---------------- icons ---------------- */
const ICONS = {
  start: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.3v13.4L18.5 12 8 5.3z"/></svg>',
  decider: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="7.6"/><path d="M12 12l4.2-3.2"/><path d="M7.8 9.4h.9M15.3 9.4h.9M12 16.2h.01"/></svg>',
  llm: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M12 3.2l1.85 4.5 4.5 1.85-4.5 1.85L12 15.9l-1.85-4.5-4.5-1.85 4.5-1.85L12 3.2z"/><path d="M18.2 15.4l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z"/></svg>',
  agent: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="4.6" y="7.2" width="14.8" height="11.6" rx="3"/><circle cx="9.7" cy="13" r="1.15" fill="currentColor" stroke="none"/><circle cx="14.3" cy="13" r="1.15" fill="currentColor" stroke="none"/><path d="M12 3.6v3.6"/></svg>',
  tool: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M13.2 3.2L5.4 13.1h4.8l-1 7.7 7.9-10h-5l1.1-7.6z"/></svg>',
  router: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="5.2" cy="12" r="1.7"/><circle cx="18.8" cy="6.2" r="1.7"/><circle cx="18.8" cy="17.8" r="1.7"/><path d="M6.8 11.2l10.4-4.2M6.8 12.8l10.4 4.2"/></svg>',
  human: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="8" r="3.1"/><path d="M5.4 19.4a6.6 6.6 0 0113.2 0"/></svg>',
  memory: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><ellipse cx="12" cy="6.1" rx="6" ry="2.6"/><path d="M6 6.1v11.8c0 1.45 2.7 2.6 6 2.6s6-1.15 6-2.6V6.1"/><path d="M6 12c0 1.45 2.7 2.6 6 2.6s6-1.15 6-2.6"/></svg>',
  end: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="7.4"/><path d="M8.5 12.2l2.4 2.4 4.7-5.1"/></svg>',
  file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3.4h7.2L18.6 8v12.6H7z"/><path d="M14 3.4V8h4.6"/><path d="M9.4 12.2h6"/><path d="M9.4 15.4h6"/><path d="M9.4 18.2h3.4"/></svg>',
  subgraph: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><rect x="3.4" y="3.4" width="7.2" height="7.2" rx="1.8"/><rect x="13.4" y="13.4" width="7.2" height="7.2" rx="1.8"/><path d="M10.6 7h3.2a2.6 2.6 0 012.6 2.6v3.8"/><path d="M13.4 17h-3.2a2.6 2.6 0 01-2.6-2.6V10.6"/></svg>',
};

/* ---------------- node vocabulary ---------------- */
/* Node model names resolve to installed local Ollama tags (fetched from serve.py
   /api/models). Arbitrary cloud names are never offered; a saved or imported
   graph carrying one is remapped once, and the console names each swap. */
const PREFERRED_MODEL = 'qwen3.5:9b-mlx';
const MODEL_CACHE_KEY = 'agent-graph-studio:models';
let LOCAL_MODELS = [];
let LOCAL_MODELS_READY = false;

const hasCap = (m, cap) => Array.isArray(m.capabilities) && m.capabilities.includes(cap);

function modelNames(type) {
  if (type === 'decider') {
    return LOCAL_MODELS.filter((m) => hasCap(m, 'decision')).map((m) => m.name);
  }
  return LOCAL_MODELS
    .filter((m) => hasCap(m, 'completion') && (type !== 'agent' || hasCap(m, 'tools')))
    .map((m) => m.name);
}

function defaultLocalModel(type) {
  const wanted = modelNames(type);
  if (wanted.length) return wanted.includes(PREFERRED_MODEL) ? PREFERRED_MODEL : wanted[0];
  const anyChat = modelNames('llm');
  return anyChat[0] || PREFERRED_MODEL;
}

function localModelOk(name, type) {
  return !!name && modelNames(type).includes(name);
}

function migrateNodeModel(type, config, remaps) {
  if (type !== 'llm' && type !== 'agent') return;
  if (!LOCAL_MODELS_READY || localModelOk(config.model, type)) return;
  const next = defaultLocalModel(type);
  /* Mapping a name onto itself changes nothing; leave it and let the
     validator carry the complaint instead of replays of an empty receipt. */
  if (next === config.model) return;
  if (remaps) remaps.push({ type, title: config.title || NODE_TYPES[type].label, from: config.model, to: next });
  config.model = next;
}

/* The one model reference for the whole app: live from /api/models when the
   bridge answers, mirrored into localStorage so file:// and a bridge outage
   still resolve names and remap stale ones against the last known catalog. */
function cacheModels(list) {
  /* Only cache a populated list: an empty catalog carries no information
     about the machine and must never clobber a known-good one. */
  if (!Array.isArray(list) || !list.length) return;
  try { localStorage.setItem(MODEL_CACHE_KEY, JSON.stringify(list)); } catch { /* best effort */ }
}

function readCachedModels() {
  try {
    const arr = JSON.parse(localStorage.getItem(MODEL_CACHE_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((m) => m && typeof m.name === 'string' && Array.isArray(m.capabilities)) : [];
  } catch {
    return [];
  }
}

async function refreshLocalModels() {
  if (location.protocol === 'file:') {
    LOCAL_MODELS = readCachedModels();
    LOCAL_MODELS_READY = LOCAL_MODELS.length > 0;
    return { models: LOCAL_MODELS, cached: LOCAL_MODELS_READY, error: LOCAL_MODELS_READY ? null : 'the model catalog needs one serve.py session' };
  }
  try {
    const res = await fetch('/api/models', { cache: 'no-store' });
    const data = await res.json();
    const models = Array.isArray(data.models) ? data.models : [];
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (!models.length) {
      /* A genuinely empty machine (Ollama up, nothing chat-capable installed)
         is distinct from a bridge failure, which now 502s and falls back. */
      LOCAL_MODELS = [];
      LOCAL_MODELS_READY = true;
      return { models: [], cached: false };
    }
    LOCAL_MODELS = models;
    LOCAL_MODELS_READY = true;
    cacheModels(models);
    return { models, cached: false };
  } catch (err) {
    LOCAL_MODELS = readCachedModels();
    LOCAL_MODELS_READY = LOCAL_MODELS.length > 0;
    return {
      models: [],
      cached: LOCAL_MODELS_READY,
      error: (err && err.message ? err.message : 'model bridge unavailable') + (LOCAL_MODELS_READY ? '; using the cached model catalog' : ''),
    };
  }
}

function modelOptions(current, type) {
  const names = modelNames(type);
  if (!names.length) return [current];
  return names.includes(current) ? names : [current, ...names];
}

/* A decider wants a `decision`-capability model (System One); a chat model
   there would be a wrong neighbor, so the select warns instead of faking it. */
function decisionModelNote() {
  if (!LOCAL_MODELS_READY) return '<p class="state-note">Open the app through <code>serve.py</code> once; it reads the installed models and the page remembers them afterward.</p>';
  if (modelNames('decider').length) return '';
  return '<p class="state-note">No local decision model; <code>ollama pull nimble</code> adds the one this machine keeps (System One, sub-second).</p>';
}

function modelNote() {
  if (LOCAL_MODELS_READY && LOCAL_MODELS.length) return '';
  if (LOCAL_MODELS_READY) {
    return '<p class="state-note">No local chat models found; pull one with <code>ollama pull &lt;name&gt;</code>.</p>';
  }
  return '<p class="state-note">Open the app through <code>serve.py</code> once; it reads the installed models and the page remembers them afterward.</p>';
}
const TOOLS = ['web_search', 'http_request', 'python', 'file_io', 'sql_query'];
const ACTIONS = ['approve', 'edit', 'reject'];

const NODE_TYPES = {
  start: {
    label: 'Start', color: '#34d399', desc: 'Graph entry point',
    purpose: "Graph entry point (LangGraph START). Wire it to the node that runs first; nothing connects into it.",
    defaults: { title: 'Start', inputs: 'messages, user_id', writes: [] },
  },
  llm: {
    label: 'LLM', color: '#8b9dff', desc: 'Single model call',
    purpose: "One model call, then the flow moves on. Pick this when a single pass is enough (classify, draft, summarize); it cannot call tools or loop. If the model needs tools or several steps, use an Agent.",
    defaults: { title: 'LLM call', model: 'qwen3.5:9b-mlx', system: 'You are a helpful assistant.', temperature: 0.3, maxTokens: 1024, writes: ['messages'] },
  },
  decider: {
    label: 'Decider', color: '#84cc16', desc: 'System-One decision model',
    purpose: "A small decision model answers one typed question with per-label probabilities and confidence in a single fast request (no prose, no prompt tuning). Feed its written label to a Router: the router then branches on the decision instead of on an LLM's wording.",
    defaults: {
      title: 'Decision model', model: 'nimble:latest', question: 'Which label fits this input?',
      labels: ['billing', 'technical', 'other'], minConfidence: 0, writes: ['category'],
    },
  },
  agent: {
    label: 'Agent', color: '#a78bfa', desc: 'Tool-using agent loop',
    purpose: "A model that can call its tools and keep working in a loop until it answers or hits the iteration cap. Pick it when the number of steps depends on what the model finds; a single pass needs only an LLM node.",
    defaults: { title: 'Agent', model: 'qwen3.5:9b-mlx', tools: ['web_search'], maxIterations: 8, writes: ['messages'] },
  },
  tool: {
    label: 'Tool', color: '#fbbf24', desc: 'Deterministic tool',
    purpose: "A deterministic operation (search, a query) that an Agent invokes. It never sits on the flow path: bind it to the agent as a resource (shift-drag a binding, or let the copilot wire it).",
    defaults: { title: 'Web search', tool: 'web_search', timeout: 30, writes: ['tool_result'] },
  },
  router: {
    label: 'Router', color: '#f472b6', desc: 'Conditional branch',
    purpose: "Branches the run with conditional edges: each route tests an expression against the state and the first true one takes the flow. Put any fact the routing depends on into the state first.",
    defaults: {
      title: 'Router',
      routes: [
        { label: 'path_a', expr: "state['key'] == 'a'" },
        { label: 'else', expr: 'True' },
      ],
      writes: [],
    },
  },
  human: {
    label: 'Human', color: '#fb923c', desc: 'Pause for approval',
    purpose: "Pauses the run for a person's decision, like a LangGraph interrupt: the graph waits until they act, then continues with the chosen action, and reject ends the run.",
    defaults: { title: 'Human review', prompt: 'Approve the output before it continues.', actions: ['approve', 'edit', 'reject'], writes: [] },
  },
  memory: {
    label: 'Checkpointer', color: '#22d3ee', desc: 'State persistence',
    purpose: "A checkpointer (MemorySaver in LangGraph): it names the thread key that persists state between steps. Attach it as a resource; it cannot sit on the flow path.",
    defaults: { title: 'Memory saver', backend: 'memory', threadId: 'thread_id', writes: [] },
  },
  end: {
    label: 'End', color: '#94a3b8', desc: 'Terminal node',
    purpose: "Stops the run (LangGraph END): the branch that reaches it finishes, and it has no outgoing flow. Wire it where the work is done.",
    defaults: { title: 'End', output: 'messages[-1]', writes: [] },
  },
  subgraph: {
    label: 'Subgraph', color: '#60a5fa', desc: 'Nested compiled graph',
    purpose: "A compiled graph that runs inside this one: state flows in and out through the keys you configure here. The mockup does not inline its contents; the real runtime wires it as a nested node.",
    defaults: { title: 'Subgraph', graph: 'research', inputKey: 'messages', outputKey: 'messages', writes: ['messages'] },
  },
  file: {
    label: 'File', color: '#6ee7b7', desc: 'File component on disk',
    purpose: "A file the run reads and writes: the node carries a free-form path, and an output template bound to it (drag the template card onto this node) shapes what is written. It sits on the flow path like any other step.",
    defaults: { title: 'File', path: 'data/agents/research/notes/<name>.md', writes: [] },
  },
};

const hasInput = (t) => t !== 'start';
const hasOutput = (t) => t !== 'end' && t !== 'memory';

/* ---------------- state ---------------- */
const STORAGE_KEY = 'agent-graph-studio:v2';
const NODE_W = 212;

const DEFAULT_SCHEMA = [
  { key: 'messages', type: 'messages', reducer: 'add_messages' },
  { key: 'intake', type: 'str', reducer: null },
  { key: 'category', type: 'str', reducer: null },
  { key: 'confidence', type: 'any', reducer: null },
  { key: 'user_id', type: 'str', reducer: null },
  { key: 'tool_result', type: 'any', reducer: null },
];
const SCHEMA_TYPES = ['str', 'int', 'float', 'bool', 'list', 'dict', 'any', 'messages'];
const SCHEMA_REDUCERS = ['none', 'add', 'add_messages'];

const state = {
  name: 'support-triage',
  nodes: [],
  edges: [],
  schema: clone(DEFAULT_SCHEMA),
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
  consoleTab: 'log',
};

/* ---------------- defaults & seed ---------------- */
function defaultConfig(type) {
  const cfg = clone(NODE_TYPES[type].defaults);
  migrateNodeModel(type, cfg, null);
  if (type === 'router') cfg.routes = cfg.routes.map((r) => ({ ...r, id: uid('r') }));
  return cfg;
}

function mkNode(type, x, y, id = uid(type), overrides = {}) {
  return { id, type, x, y, config: { ...defaultConfig(type), ...overrides } };
}

function seedGraph() {
  const nodes = [
    mkNode('start', 40, 340, 'start', { title: 'Start', inputs: 'messages, user_id' }),
    mkNode('llm', 280, 340, 'intake', {
      title: 'Intake', temperature: 0.2, maxTokens: 256,
      system: 'Extract the customer\'s question and any account context from the message in plain language. Do not decide a category.',
      writes: ['messages', 'intake'],
    }),
    mkNode('decider', 540, 340, 'decide', {
      title: 'Category', model: 'nimble:latest', minConfidence: 0,
      question: 'Sort this support message by how it should be handled.',
      labels: ['billing', 'technical', 'other'],
      labelDocs: {
        billing: 'Money: charges, invoices, refunds, duplicate payments, subscription costs',
        technical: 'Errors, crashes, broken features, API failures, login problems',
        other: 'Anything else that is not clearly billing or a technical fault',
      },
      writes: ['category', 'confidence'],
    }),
    mkNode('router', 800, 300, 'router', {
      title: 'Branches',
      routes: [
        { id: 'r_billing', label: 'billing', expr: "category == 'billing'" },
        { id: 'r_technical', label: 'technical', expr: "category == 'technical'" },
        { id: 'r_other', label: 'other', expr: 'True' },
      ],
    }),
    mkNode('agent', 1080, 140, 'billing_agent', {
      title: 'Billing agent', tools: ['sql_query', 'http_request'], maxIterations: 6,
    }),
    mkNode('agent', 1080, 600, 'tech_agent', {
      title: 'Technical agent', tools: ['web_search', 'http_request'], maxIterations: 8,
    }),
    mkNode('llm', 1360, 340, 'writer', {
      title: 'Draft reply', temperature: 0.4, maxTokens: 800,
      system: 'Write a concise, friendly reply using the findings above. Do not invent account facts.',
    }),
    mkNode('human', 1610, 340, 'review', {
      title: 'Review', prompt: 'Approve, edit or reject the drafted reply before it is sent.', actions: ['approve', 'edit', 'reject'],
    }),
    mkNode('end', 1860, 340, 'end', { title: 'End', output: 'messages[-1]' }),
    mkNode('tool', 820, 640, 'search_tool', { title: 'Web search', tool: 'web_search', timeout: 30 }),
    mkNode('memory', 1610, 580, 'memory', { title: 'Memory saver', backend: 'memory', threadId: 'thread_id' }),
  ];
  const edges = [
    { id: 'e1', from: 'start', to: 'intake', fromPort: null, kind: 'flow' },
    { id: 'e2', from: 'intake', to: 'decide', fromPort: null, kind: 'flow' },
    { id: 'e3', from: 'decide', to: 'router', fromPort: null, kind: 'flow' },
    { id: 'e4', from: 'router', to: 'billing_agent', fromPort: 'r_billing', kind: 'flow' },
    { id: 'e5', from: 'router', to: 'tech_agent', fromPort: 'r_technical', kind: 'flow' },
    { id: 'e6', from: 'router', to: 'writer', fromPort: 'r_other', kind: 'flow' },
    { id: 'e7', from: 'billing_agent', to: 'writer', fromPort: null, kind: 'flow' },
    { id: 'e8', from: 'tech_agent', to: 'writer', fromPort: null, kind: 'flow' },
    { id: 'e9', from: 'writer', to: 'review', fromPort: null, kind: 'flow' },
    { id: 'e10', from: 'review', to: 'end', fromPort: null, kind: 'flow' },
    { id: 'e11', from: 'search_tool', to: 'tech_agent', fromPort: null, kind: 'resource', label: 'tool' },
    { id: 'e12', from: 'writer', to: 'memory', fromPort: null, kind: 'resource', label: 'checkpoint' },
  ];
  return { name: 'support-triage', nodes, edges, schema: clone(DEFAULT_SCHEMA) };
}

/* ---------------- element handles ---------------- */
const canvasEl = document.getElementById('canvas');
const worldEl = document.getElementById('world');
const edgesEl = document.getElementById('edges');
const nodesEl = document.getElementById('nodes');
const inspectorEl = document.getElementById('inspector');
const paletteEl = document.getElementById('palette-list');
const consoleEl = document.getElementById('console');
const consoleBodyEl = document.getElementById('console-body');
const consoleDotEl = document.getElementById('console-dot');
const graphNameEl = document.getElementById('graph-name');
const statsEl = document.getElementById('graph-stats');
const emptyEl = document.getElementById('canvas-empty');
const zoomLabelEl = document.getElementById('zoom-label');
const toastWrapEl = document.getElementById('toast-wrap');
const modalEl = document.getElementById('modal');
const modalCodeEl = document.getElementById('modal-code');
const modalNoteEl = document.getElementById('modal-note');

const nodeById = (id) => state.nodes.find((n) => n.id === id);

/* ============================================================
   rendering
   ============================================================ */

function renderAll() {
  renderNodes();
  renderEdges();
  renderInspector();
  renderStats();
  updateEmpty();
}

function renderStats() {
  const flow = state.edges.filter((e) => e.kind !== 'resource').length;
  statsEl.textContent = `${state.nodes.length} nodes \u00b7 ${flow} edges`;
}

function updateEmpty() {
  emptyEl.hidden = state.nodes.length > 0;
}

function nodeSummary(n) {
  const c = n.config;
  switch (n.type) {
    case 'start': return `in: ${c.inputs || '\u2014'}`;
    case 'llm': return `${c.model} \u00b7 temp ${c.temperature}`;
    case 'decider': return `${c.model} \u00b7 ${(c.labels || []).length} labels`;
    case 'agent': return `${c.model} \u00b7 ${(c.tools || []).length} tool${(c.tools || []).length === 1 ? '' : 's'}`;
    case 'tool': return `${c.tool} \u00b7 ${c.timeout}s timeout`;
    case 'router': return `${(c.routes || []).length} branches`;
    case 'human': return c.prompt || 'wait for approval';
    case 'memory': return `${c.backend} \u00b7 ${c.threadId}`;
    case 'subgraph': return `${c.graph} \u00b7 ${c.inputKey} to ${c.outputKey}`;
    case 'file': return c.path || '\u2014';
    case 'end': return `out: ${c.output || '\u2014'}`;
    default: return '';
  }
}

function nodeHtml(n) {
  const def = NODE_TYPES[n.type];
  const status = state.nodeStatus[n.id] || 'idle';
  const selected = state.selection.kind === 'node' && state.selection.id === n.id;
  const inPort = hasInput(n.type) ? `<span class="port" data-dir="in" data-node="${n.id}" title="Input"></span>` : '';
  const outPort = hasOutput(n.type) && n.type !== 'router'
    ? `<span class="port single" data-dir="out" data-node="${n.id}" title="Drag to connect"></span>` : '';
  const routes = n.type === 'router' ? `
    <div class="node-routes">${(n.config.routes || []).map((r) => `
      <div class="route-row">
        <span class="route-label">${esc(r.label)}</span>
        <span class="route-expr">${esc(r.expr)}</span>
        <span class="port" data-dir="out" data-node="${n.id}" data-route="${r.id}" title="Drag to connect"></span>
      </div>`).join('')}
    </div>` : '';
  const writes = (n.config.writes || []).filter(Boolean);
  const writesHtml = writes.length ? `<div class="node-writes">${writes.slice(0, 3).map((w) => `<span>${esc(w)}</span>`).join('')}${writes.length > 3 ? `<span>+${writes.length - 3}</span>` : ''}</div>` : '';
  return `<div class="node type-${n.type}${selected ? ' selected' : ''}" data-id="${n.id}" data-status="${status}" style="--c:${def.color};transform:translate(${n.x}px, ${n.y}px)">
    ${inPort}${outPort}
    <div class="node-head">
      <span class="node-glyph">${ICONS[n.type]}</span>
      <span class="node-kind">${def.label}</span>
      <button class="node-run" title="Test this node (mock)" aria-label="Test this node">
        <svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor"><path d="M8 5.5v13l10-6.5-10-6.5z"/></svg>
      </button>
      <span class="node-status"></span>
    </div>
    <div class="node-title">${esc(n.config.title)}</div>
    <div class="node-sub">${esc(nodeSummary(n))}</div>
    ${writesHtml}
    ${routes}
  </div>`;
}

function renderNodes() {
  nodesEl.innerHTML = state.nodes.map(nodeHtml).join('');
}

/* ---------------- edges ---------------- */
const SVG_DEFS = `<defs>
  <marker id="arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
    <path d="M0 0L10 5L0 10z" fill="#39435a"></path>
  </marker>
  <marker id="arrow-active" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
    <path d="M0 0L10 5L0 10z" fill="#7c8cff"></path>
  </marker>
  <marker id="arrow-done" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
    <path d="M0 0L10 5L0 10z" fill="#2fbf8c"></path>
  </marker>
</defs>`;

function curve(a, b) {
  const dx = Math.max(46, Math.abs(b.x - a.x) * 0.5);
  return `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} C ${(a.x + dx).toFixed(1)} ${a.y.toFixed(1)}, ${(b.x - dx).toFixed(1)} ${b.y.toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
}

function curveMid(a, b) {
  const dx = Math.max(46, Math.abs(b.x - a.x) * 0.5);
  const p1 = { x: a.x + dx, y: a.y };
  const p2 = { x: b.x - dx, y: b.y };
  const t = 0.5, mt = 0.5;
  return {
    x: mt * mt * mt * a.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * b.x,
    y: mt * mt * mt * a.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * b.y,
  };
}

function portPos(nodeId, dir, routeId, cRect) {
  const base = `.node[data-id="${nodeId}"] .port[data-dir="${dir}"]`;
  const sel = routeId ? `${base}[data-route="${routeId}"]` : `${base}:not([data-route])`;
  const el = nodesEl.querySelector(sel);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return {
    x: (r.left + r.width / 2 - cRect.left - state.view.x) / state.view.zoom,
    y: (r.top + r.height / 2 - cRect.top - state.view.y) / state.view.zoom,
  };
}

function isTemplateBinding(e) {
  /* Output-template bindings reference a template id, not a canvas node;
     the label is 'template' by construction (add on drag, kept on import). */
  return !!(e && e.kind === 'resource' && e.label === 'template' && !nodeById(e.from));
}

function templateBindingsFor(nodeId) {
  return state.edges.filter((e) => e.to === nodeId && isTemplateBinding(e));
}

function edgeLabel(e) {
  if (e.kind === 'resource') {
    if (isTemplateBinding(e)) return `template \u00b7 ${e.from}`;
    return e.label || 'binding';
  }
  if (e.fromPort) {
    const from = nodeById(e.from);
    const route = from && from.config.routes ? from.config.routes.find((r) => r.id === e.fromPort) : null;
    if (route) return route.label;
  }
  return null;
}

let edgeRaf = 0;
function scheduleEdges() {
  if (edgeRaf) return;
  edgeRaf = requestAnimationFrame(() => {
    edgeRaf = 0;
    renderEdges();
  });
}

function renderEdges() {
  const cRect = canvasEl.getBoundingClientRect();
  let html = SVG_DEFS;
  for (const e of state.edges) {
    if (!nodeById(e.to)) continue;
    const from = nodeById(e.from);
    if (!from && !isTemplateBinding(e)) continue;
    const b = portPos(e.to, 'in', null, cRect);
    if (!b) continue;
    /* A template binding has no canvas source port: the curve starts a short
       stub away from the input port so the binding chip still anchors there. */
    const a = from ? portPos(e.from, 'out', e.fromPort || null, cRect) : { x: b.x - 132, y: b.y - 54 };
    const d = curve(a, b);
    const status = state.edgeStatus[e.id];
    const selected = state.selection.kind === 'edge' && state.selection.id === e.id;
    const isResource = e.kind === 'resource';
    const marker = isResource ? '' : ` marker-end="url(#${status === 'done' ? 'arrow-done' : status === 'active' ? 'arrow-active' : 'arrow'})"`;
    const label = edgeLabel(e);
    let labelHtml = '';
    if (label) {
      const m = curveMid(a, b);
      const w = Math.max(28, label.length * 6.1 + 16);
      labelHtml = `<g class="edge-label" transform="translate(${m.x.toFixed(1)},${m.y.toFixed(1)})">
        <rect x="${(-w / 2).toFixed(1)}" y="-9" width="${w.toFixed(1)}" height="18" rx="9"></rect>
        <text text-anchor="middle" dy="3.4">${esc(label)}</text>
      </g>`;
    }
    const cls = `edge ${isResource ? 'is-resource' : 'is-flow'}${selected ? ' selected' : ''}${status === 'active' ? ' is-active' : ''}${status === 'done' ? ' is-done' : ''}`;
    html += `<g class="${cls}" data-id="${e.id}">
      <path class="edge-hit" d="${d}"></path>
      <path class="edge-line" d="${d}"${marker}></path>
      ${labelHtml}
    </g>`;
  }
  edgesEl.innerHTML = html;
}

/* ============================================================
   view / camera
   ============================================================ */
function applyView() {
  const v = state.view;
  worldEl.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.zoom})`;
  const size = 24 * v.zoom;
  canvasEl.style.backgroundSize = `${size}px ${size}px`;
  canvasEl.style.backgroundPosition = `${v.x % size}px ${v.y % size}px`;
  zoomLabelEl.textContent = `${Math.round(v.zoom * 100)}%`;
}

function zoomAt(clientX, clientY, factor) {
  const rect = canvasEl.getBoundingClientRect();
  const mx = clientX - rect.left;
  const my = clientY - rect.top;
  const z = state.view.zoom;
  const wx = (mx - state.view.x) / z;
  const wy = (my - state.view.y) / z;
  const nz = clamp(z * factor, 0.3, 1.8);
  state.view.zoom = nz;
  state.view.x = mx - wx * nz;
  state.view.y = my - wy * nz;
  applyView();
}

function zoomCenter(factor) {
  const rect = canvasEl.getBoundingClientRect();
  zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
}

function fitView() {
  if (!state.nodes.length) return;
  const elMap = new Map([...nodesEl.querySelectorAll('.node')].map((el) => [el.dataset.id, el]));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of state.nodes) {
    const el = elMap.get(n.id);
    const w = el ? el.offsetWidth : NODE_W;
    const h = el ? el.offsetHeight : 110;
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + w);
    maxY = Math.max(maxY, n.y + h);
  }
  const rect = canvasEl.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const pad = 64;
  const bw = Math.max(1, maxX - minX);
  const bh = Math.max(1, maxY - minY);
  const zoom = clamp(Math.min((rect.width - pad * 2) / bw, (rect.height - pad * 2) / bh), 0.7, 1.1);
  state.view.zoom = Math.round(zoom * 100) / 100;
  state.view.x = (rect.width - bw * state.view.zoom) / 2 - minX * state.view.zoom;
  if (bw * state.view.zoom > rect.width - pad) state.view.x = pad - minX * state.view.zoom;
  state.view.y = (rect.height - bh * state.view.zoom) / 2 - minY * state.view.zoom;
  applyView();
  renderEdges();
}

/* ============================================================
   selection & inspector
   ============================================================ */
function setSelection(kind, id) {
  state.selection = { kind: kind || null, id: id || null };
  nodesEl.querySelectorAll('.node').forEach((el) => {
    el.classList.toggle('selected', kind === 'node' && el.dataset.id === id);
  });
  /* Toggle classes instead of rebuilding the edge SVG: a rebuild replaces the
     element under the cursor mid-click, so the second click of a double-click
     targets a fresh node and the dblclick that deletes never pairs. */
  edgesEl.querySelectorAll('.edge').forEach((el) => {
    el.classList.toggle('selected', kind === 'edge' && el.dataset.id === id);
  });
  renderInspector();
}

function renderInspector() {
  const sel = state.selection;
  if (sel.kind === 'node') {
    const node = nodeById(sel.id);
    if (!node) { state.selection = { kind: null, id: null }; return renderInspector(); }
    inspectorEl.innerHTML = nodeInspectorHtml(node);
    bindNodeInspector(node);
    return;
  }
  if (sel.kind === 'state') {
    inspectorEl.innerHTML = stateInspectorHtml();
    bindStateInspector();
    return;
  }
  if (sel.kind === 'edge') {
    const edge = state.edges.find((e) => e.id === sel.id);
    if (!edge) { state.selection = { kind: null, id: null }; return renderInspector(); }
    inspectorEl.innerHTML = edgeInspectorHtml(edge);
    bindEdgeInspector(edge);
    return;
  }
  inspectorEl.innerHTML = overviewHtml();
  const fitBtn = inspectorEl.querySelector('#btn-fit');
  if (fitBtn) fitBtn.addEventListener('click', fitView);
  const stateBtn = inspectorEl.querySelector('#btn-edit-state');
  if (stateBtn) stateBtn.addEventListener('click', () => setSelection('state', null));
}

function overviewHtml() {
  const flow = state.edges.filter((e) => e.kind !== 'resource').length;
  const bind = state.edges.length - flow;
  const legend = Object.entries(NODE_TYPES).map(([k, v]) => `
    <div class="legend-row">
      <span class="legend-dot" style="--c:${v.color}"></span>${esc(v.label)}
      <span class="legend-desc">${esc(v.desc)}</span>
    </div>`).join('');
  const channels = state.schema.map((c) => `<span class="state-chip">${esc(c.key)}${c.reducer && c.reducer !== 'none' ? ` <small>${esc(c.reducer)}</small>` : ''}</span>`).join('');
  return `<div class="overview">
    <div class="overview-title">Graph overview</div>
    <p class="overview-sub">Select a node to configure it. This graph compiles to LangGraph's <b>StateGraph</b> &mdash; export a Python skeleton from the toolbar.</p>
    <div class="stat-grid">
      <div class="stat"><b>${state.nodes.length}</b><span>nodes</span></div>
      <div class="stat"><b>${flow}</b><span>edges</span></div>
      <div class="stat"><b>${bind}</b><span>bindings</span></div>
    </div>
    <div class="insp-section-title">State channels</div>
    <div class="state-chips" style="margin-bottom:10px">${channels}</div>
    <button class="btn tiny ghost" id="btn-edit-state" style="margin-bottom:16px">Edit schema</button>
    <div class="legend">${legend}</div>
    <div class="insp-foot"><button class="btn ghost full" id="btn-fit">Fit graph to view</button></div>
  </div>`;
}

function fieldWrap(label, inner) {
  return `<div class="field"><span class="field-label">${esc(label)}</span>${inner}</div>`;
}

function fieldsHtml(node) {
  const c = node.config;
  const text = (key, label) => fieldWrap(label, `<input type="text" data-field="${key}" value="${esc(c[key] ?? '')}">`);
  const num = (key, label, min = 0) => fieldWrap(label, `<input type="number" data-field="${key}" value="${c[key] ?? ''}" min="${min}" step="1">`);
  const select = (key, label, options) => fieldWrap(label,
    `<select data-field="${key}">${options.map((o) => `<option value="${esc(o)}"${o === c[key] ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`);
  const chips = (key, label, options) => {
    const cur = Array.isArray(c[key]) ? c[key] : [];
    return `<div class="field"><span class="field-label">${esc(label)}</span><div class="chips">${options.map((o) => `
      <label class="chip${cur.includes(o) ? ' on' : ''}">
        <input type="checkbox" data-array="${key}" value="${esc(o)}"${cur.includes(o) ? ' checked' : ''}>${esc(o)}
      </label>`).join('')}</div></div>`;
  };

  const parts = [text('title', 'Name')];
  switch (node.type) {
    case 'start':
      parts.push(text('inputs', 'Input fields'));
      break;
    case 'llm': {
      parts.push(select('model', 'Model', modelOptions(c.model, 'llm')));
      const note = modelNote();
      if (note) parts.push(note);
      parts.push(fieldWrap('System prompt', `<textarea data-field="system" rows="5">${esc(c.system)}</textarea>`));
      parts.push(fieldWrap('Temperature', `<div class="range-row"><input type="range" data-field="temperature" min="0" max="1" step="0.05" value="${c.temperature}"><span class="range-val">${c.temperature}</span></div>`));
      parts.push(num('maxTokens', 'Max tokens', 1));
      break;
    }
    case 'agent': {
      if (node.config.agentId) {
        const ref = agentComponentById(node.config.agentId);
        const overridden = node.config.roleOverride || node.config.systemOverride;
        parts.push(`<div class="field"><span class="field-label">Referenced agent</span><div class="muted">${esc(ref && ref.name ? ref.name : node.config.agentId)}${overridden ? ' (overridden)' : ''}${ref && ref.parsed === false ? ' \u2014 file unreadable' : ''}</div></div>`);
        parts.push(fieldWrap('Role override', `<input type="text" data-field="roleOverride" value="${esc(node.config.roleOverride ?? '')}" placeholder="leave empty to use the definition's role line">`));
        parts.push(fieldWrap('System override', `<textarea data-field="systemOverride" rows="4" placeholder="leave empty to use the definition's system prompt">${esc(node.config.systemOverride ?? '')}</textarea>`));
      }
      parts.push(select('model', 'Model', modelOptions(c.model, 'agent')));
      const note = modelNote();
      if (note) parts.push(note);
      parts.push(chips('tools', 'Tools', TOOLS));
      parts.push(num('maxIterations', 'Max iterations', 1));
      break;
    }
    case 'decider': {
      parts.push(select('model', 'Model', modelOptions(c.model, 'decider')));
      const note = decisionModelNote();
      if (note) parts.push(note);
      parts.push(fieldWrap('Question', `<textarea data-field="question" rows="3" placeholder="What should the model decide?">${esc(c.question || '')}</textarea>`));
      parts.push(fieldWrap('Labels', `<input type="text" data-labels value="${esc((c.labels || []).join(', '))}" placeholder="billing, technical, other">
        <span class="field-hint">Choices the model ranks; the top label is written to the first state channel, its confidence to the second.</span>`));
      parts.push(fieldWrap('Label descriptions', `<textarea data-labeldocs rows="3" placeholder="billing: money, charges, invoices and refunds">${esc(Object.entries(c.labelDocs || {}).map(([k, v]) => `${k}: ${v}`).join('\n'))}</textarea>
        <span class="field-hint">Optional, one "label: description" per line — a description steers what that choice means. Lines without a label prefix are ignored.</span>`));
      parts.push(num('minConfidence', 'Min confidence gate (0 disables)', 0));
      break;
    }
    case 'tool':
      parts.push(select('tool', 'Tool', TOOLS));
      parts.push(num('timeout', 'Timeout (s)', 1));
      break;
    case 'router':
      parts.push(`<div class="field"><span class="field-label">Routes</span>
        <div class="routes-editor">${(c.routes || []).map((r) => `
          <div class="route-edit" data-route="${r.id}">
            <input type="text" data-route-label value="${esc(r.label)}" placeholder="label">
            <input type="text" data-route-expr value="${esc(r.expr)}" placeholder="condition">
            <button type="button" data-route-del title="Remove route">&times;</button>
          </div>`).join('')}</div>
        <button class="btn tiny ghost" id="add-route" type="button">+ Add route</button>
      </div>`);
      break;
    case 'human':
      parts.push(fieldWrap('Prompt', `<textarea data-field="prompt" rows="3">${esc(c.prompt)}</textarea>`));
      parts.push(chips('actions', 'Allowed actions', ACTIONS));
      break;
    case 'memory':
      parts.push(select('backend', 'Backend', ['memory', 'sqlite', 'postgres']));
      parts.push(text('threadId', 'Thread id'));
      break;
    case 'subgraph':
      parts.push(text('graph', 'Graph variable'));
      parts.push(text('inputKey', 'Input channel'));
      parts.push(text('outputKey', 'Output channel'));
      parts.push(`<p class="state-note">Exports as <code>builder.add_node("fn", graph_name)</code>. Import the compiled subgraph yourself; the mockup does not inline it.</p>`);
      break;
    case 'file':
      parts.push(fieldWrap('Path', `<input type="text" data-field="path" value="${esc(c.path ?? '')}" placeholder="data/agents/research/notes/name.md">
        <span class="field-hint">Free-form path the component reads and writes; bind an output template to shape what is written.</span>`));
      break;
    case 'end':
      parts.push(text('output', 'Output expression'));
      break;
    default:
      break;
  }
  if (['llm', 'decider', 'agent', 'tool', 'human', 'subgraph', 'file'].includes(node.type)) {
    parts.push(fieldWrap('State writes',
      `<input type="text" data-writes value="${esc((c.writes || []).join(', '))}" placeholder="messages, category">
       <span class="field-hint">Channels this node updates. Undeclared keys are flagged by Validate.</span>`));
  }
  return parts.join('');
}

function stateInspectorHtml() {
  const rows = state.schema.map((ch, i) => `
    <div class="schema-row${ch.key === 'messages' ? ' pinned' : ''}" data-ch="${i}">
      <input type="text" data-schema-key value="${esc(ch.key)}" placeholder="key"${ch.key === 'messages' ? ' readonly' : ''}>
      <select data-schema-type>${SCHEMA_TYPES.map((t) => `<option value="${t}"${t === ch.type ? ' selected' : ''}>${t}</option>`).join('')}</select>
      <select data-schema-reducer>${SCHEMA_REDUCERS.map((r) => `<option value="${r}"${(ch.reducer || 'none') === r ? ' selected' : ''}>${r}</option>`).join('')}</select>
      <button type="button" data-schema-del title="Remove channel"${ch.key === 'messages' ? ' disabled' : ''}>&times;</button>
    </div>`).join('');
  return `<div class="insp-head">
      <span class="insp-glyph" style="--c:#22d3ee">${ICONS.memory}</span>
      <div><div class="insp-kind">State</div><div class="insp-name">Graph schema</div></div>
    </div>
    <div class="insp-body">
      <div class="field"><span class="field-label">Channels</span>
        <div class="schema-rows" id="schema-rows">${rows}</div>
        <button class="btn tiny ghost" id="add-channel" type="button">+ Add channel</button>
      </div>
      <p class="state-note"><b>messages</b> uses <code>add_messages</code>, so nodes append instead of overwriting. <b>add</b> means <code>operator.add</code> (lists, counters). Any other channel uses last-write-wins.</p>
      <p class="state-note">TypedDict fields export from this list; node stubs carry a comment naming the channels they write.</p>
      <div class="insp-foot"><button class="btn ghost full" id="state-done" type="button">Done</button></div>
    </div>`;
}

function bindStateInspector() {
  inspectorEl.querySelectorAll('[data-ch]').forEach((row) => {
    const idx = Number(row.dataset.ch);
    const ch = state.schema[idx];
    if (!ch) return;
    row.querySelector('[data-schema-key]').addEventListener('input', (ev) => {
      ch.key = ev.target.value.trim();
      saveStateSoon();
    });
    row.querySelector('[data-schema-type]').addEventListener('change', (ev) => {
      ch.type = ev.target.value;
      if (ch.type === 'messages') {
        ch.reducer = 'add_messages';
        row.querySelector('[data-schema-reducer]').value = 'add_messages';
      }
      saveStateSoon();
    });
    row.querySelector('[data-schema-reducer]').addEventListener('change', (ev) => {
      ch.reducer = ev.target.value === 'none' ? null : ev.target.value;
      saveStateSoon();
    });
    row.querySelector('[data-schema-del]').addEventListener('click', () => {
      state.schema.splice(idx, 1);
      renderInspector();
      saveStateSoon();
    });
  });
  const add = inspectorEl.querySelector('#add-channel');
  if (add) add.addEventListener('click', () => {
    let n = state.schema.length + 1;
    while (state.schema.some((c) => c.key === `field_${n}`)) n += 1;
    state.schema.push({ key: `field_${n}`, type: 'str', reducer: null });
    renderInspector();
    saveStateSoon();
  });
  const done = inspectorEl.querySelector('#state-done');
  if (done) done.addEventListener('click', () => setSelection(null, null));
}

function nodeInspectorHtml(node) {
  const def = NODE_TYPES[node.type];
  const bp = state.breakpoints.has(node.id);
  const output = state.nodeOutput[node.id];
  return `<div class="insp-head">
      <span class="insp-glyph" style="--c:${def.color}">${ICONS[node.type]}</span>
      <div><div class="insp-kind">${esc(def.label)}</div><div class="insp-name">${esc(node.config.title)}</div></div>
    </div>
    <div class="insp-body">
      ${def.purpose ? `<p class="purpose-note">${esc(def.purpose)}</p>` : ''}
      ${fieldsHtml(node)}
      ${templateBindRowsHtml(node)}
      <div class="insp-section-title">Execution</div>
      <label class="toggle-row"><input type="checkbox" id="bp-toggle"${bp ? ' checked' : ''}> Pause before this node</label>
      ${node.type === 'human' ? '<p class="state-note">Human nodes pause automatically, like a LangGraph <code>interrupt</code>; on pause, the review panel above the Continue button lists the incoming outputs and your configured actions.</p>' : ''}
      <div class="output-block">
        <div class="insp-section-title" style="margin-top:0">Last run output</div>
        ${output ? `<pre class="output-pre">${esc(JSON.stringify(output, null, 2))}</pre>` : '<div class="output-empty">Use the play button on the node card to test it in isolation.</div>'}
      </div>
      <div class="insp-foot insp-actions">
        <button class="btn ghost" id="dup-node" type="button">Duplicate</button>
        <button class="btn danger ghost" id="del-node" type="button">Delete</button>
      </div>
    </div>`;
}

function bindNodeInspector(node) {
  inspectorEl.querySelectorAll('[data-field]').forEach((el) => {
    el.addEventListener('change', () => {
      log(`Edited ${el.dataset.field} of node "${node.config.title}"`);
    });
    el.addEventListener('input', () => {
      const key = el.dataset.field;
      let value;
      if (el.type === 'range' || el.type === 'number') value = Number(el.value);
      else value = el.value;
      node.config[key] = value;
      if (el.type === 'range') {
        const out = el.parentElement.querySelector('.range-val');
        if (out) out.textContent = value;
      }
      if (key === 'title') {
        const nm = inspectorEl.querySelector('.insp-name');
        if (nm) nm.textContent = value;
      }
      renderNodes();
      renderEdges();
      saveStateSoon();
    });
  });

  inspectorEl.querySelectorAll('[data-array]').forEach((el) => {
    el.addEventListener('change', () => {
      const key = el.dataset.array;
      const arr = Array.isArray(node.config[key]) ? node.config[key].slice() : [];
      const i = arr.indexOf(el.value);
      if (el.checked && i < 0) arr.push(el.value);
      if (!el.checked && i >= 0) arr.splice(i, 1);
      node.config[key] = arr;
      const chip = el.closest('.chip');
      if (chip) chip.classList.toggle('on', el.checked);
      renderNodes();
      renderEdges();
      saveStateSoon();
    });
  });

  inspectorEl.querySelectorAll('[data-route]').forEach((row) => {
    const route = (node.config.routes || []).find((r) => r.id === row.dataset.route);
    if (!route) return;
    row.querySelector('[data-route-label]').addEventListener('input', (ev) => {
      route.label = ev.target.value;
      renderNodes();
      renderEdges();
      saveStateSoon();
    });
    row.querySelector('[data-route-expr]').addEventListener('input', (ev) => {
      route.expr = ev.target.value;
      renderNodes();
      saveStateSoon();
    });
    row.querySelector('[data-route-del]').addEventListener('click', () => {
      node.config.routes = (node.config.routes || []).filter((r) => r.id !== route.id);
      state.edges = state.edges.filter((e) => !(e.from === node.id && e.fromPort === route.id));
      renderAll();
      saveStateSoon();
    });
  });

  const addRoute = inspectorEl.querySelector('#add-route');
  if (addRoute) {
    addRoute.addEventListener('click', () => {
      node.config.routes = node.config.routes || [];
      node.config.routes.push({ id: uid('r'), label: `route_${node.config.routes.length + 1}`, expr: 'True' });
      renderAll();
      saveStateSoon();
    });
  }

  const del = inspectorEl.querySelector('#del-node');
  if (del) del.addEventListener('click', () => deleteNode(node.id));

  const dup = inspectorEl.querySelector('#dup-node');
  if (dup) dup.addEventListener('click', () => duplicateNode(node));

  const writesEl = inspectorEl.querySelector('[data-writes]');
  if (writesEl) writesEl.addEventListener('input', () => {
    node.config.writes = writesEl.value.split(',').map((s) => s.trim()).filter(Boolean);
    renderNodes();
    saveStateSoon();
  });
  const labelsEl = inspectorEl.querySelector('[data-labels]');
  if (labelsEl) labelsEl.addEventListener('input', () => {
    node.config.labels = labelsEl.value.split(',').map((s) => s.trim()).filter(Boolean);
    if (node.config.labelDocs) {
      /* an orphaned description can never be sent (criteria are built from the
         current labels) but it would linger in the field and re-attach if the
         name ever returns - drop it with the label */
      const keep = new Set(node.config.labels);
      const docs = Object.fromEntries(Object.entries(node.config.labelDocs).filter(([k]) => keep.has(k)));
      if (Object.keys(docs).length) node.config.labelDocs = docs;
      else delete node.config.labelDocs;
    }
    renderNodes();
    saveStateSoon();
  });
  const docsEl = inspectorEl.querySelector('[data-labeldocs]');
  if (docsEl) docsEl.addEventListener('input', () => {
    /* "label: description" lines, keyed by the canonical label from the labels
       list; a line with no colon has no label to attach to and is dropped. */
    const labels = (node.config.labels || []).filter(Boolean);
    const docs = {};
    docsEl.value.split('\n').forEach((line) => {
      const i = line.indexOf(':');
      if (i <= 0) return;
      const key = line.slice(0, i).trim().toLowerCase();
      const desc = line.slice(i + 1).trim();
      if (!desc) return;
      const canonical = labels.find((l) => l.trim().toLowerCase() === key);
      if (canonical) docs[canonical] = desc;
    });
    if (Object.keys(docs).length) node.config.labelDocs = docs;
    else delete node.config.labelDocs;
    saveStateSoon();
  });

  const bp = inspectorEl.querySelector('#bp-toggle');
  if (bp) bp.addEventListener('change', () => {
    if (bp.checked) state.breakpoints.add(node.id);
    else state.breakpoints.delete(node.id);
    saveStateSoon();
    log(bp.checked ? `Set breakpoint before "${node.config.title}"` : `Removed breakpoint before "${node.config.title}"`);
    toast(bp.checked ? `Breakpoint before ${node.config.title}` : 'Breakpoint removed');
  });

  inspectorEl.querySelectorAll('[data-tpl-unbind]').forEach((btn) => {
    btn.addEventListener('click', () => unbindTemplate(btn.dataset.tplUnbind));
  });
}

function edgeInspectorHtml(edge) {
  const from = nodeById(edge.from);
  const to = nodeById(edge.to);
  const label = edgeLabel(edge);
  return `<div class="insp-head">
      <span class="insp-glyph" style="--c:${edge.kind === 'resource' ? '#22d3ee' : '#8b9dff'}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 12h13"/><path d="M13 7l5 5-5 5"/></svg>
      </span>
      <div><div class="insp-kind">${edge.kind === 'resource' ? 'Binding' : 'Edge'}</div><div class="insp-name">${esc(from ? from.config.title : '?')} &rarr; ${esc(to ? to.config.title : '?')}</div></div>
    </div>
    <div class="insp-body">
      <div class="field"><span class="field-label">Kind</span><div class="muted">${edge.kind === 'resource' ? 'resource binding (not executed)' : 'execution flow'}</div></div>
      ${label ? `<div class="field"><span class="field-label">${edge.kind === 'resource' ? 'Label' : 'Condition'}</span><div class="muted">${esc(label)}</div></div>` : ''}
      <div class="insp-foot"><button class="btn danger ghost full" id="del-edge" type="button">Delete connection</button></div>
    </div>`;
}

function bindEdgeInspector(edge) {
  const del = inspectorEl.querySelector('#del-edge');
  if (del) del.addEventListener('click', () => deleteEdge(edge.id));
}

/* ============================================================
   graph mutations
   ============================================================ */
function addNodeWith(type, x, y, overrides = {}) {
  const node = mkNode(type, Math.round(x), Math.round(y), uid(type), overrides);
  state.nodes.push(node);
  state.selection = { kind: 'node', id: node.id };
  log(`Added node "${node.config.title}"`, 'ok');
  renderAll();
  saveStateSoon();
  return node;
}

function addNode(type, x, y) {
  return addNodeWith(type, x, y);
}

/* Palette drops: an agent card seeds a new agent node on an empty canvas and
   REBINDS the node it lands on when that node is an agent (the imported-grid
   swap path); a subgraph card always seeds a fresh node. */
/* Bind a library definition onto an EXISTING agent node (the studio's
   swap path for imported graphs): the node keeps its id, position, title
   and edges; agentId + the per-instance override fields attach, and the
   node's own model stays unless it had none (def.model fills the gap).
   The runtime splices the def on the node's next execution. */
function bindAgentDef(nodeId, agentId) {
  const def = agentComponentById(agentId);
  if (!def) return toast(`Agent component "${agentId}" is not loaded`, true);
  if (def.parsed === false) return toast('That agent definition could not be parsed', true);
  const node = state.nodes.find(n => n.id === nodeId);
  if (!node) return toast('That node is gone', true);
  const prior = node.config.agentId;
  node.config.agentId = def.id;
  if (!node.config.roleOverride) node.config.roleOverride = '';
  if (!node.config.systemOverride) node.config.systemOverride = '';
  if (!node.config.model && def.model) node.config.model = def.model;
  if (prior && prior !== def.id) {
    log(`Rebound "${node.config.title}" from agent "${prior}" to "${def.id}"`, 'ok');
  } else {
    log(`Bound agent "${def.id}" to "${node.config.title}"`, 'ok');
  }
  toast(`Referenced agent: ${def.name || def.id}`);
  persist();
  renderInspector();
  renderEdges();
  return node;
}

function addAgentNode(agentId, x, y) {
  const def = agentComponentById(agentId);
  if (!def) return toast(`Agent component "${agentId}" is not loaded`, true);
  if (def.parsed === false) return toast('That agent definition could not be parsed', true);
  const seed = { agentId: def.id, title: String(def.name || def.id), roleOverride: '', systemOverride: '' };
  if (def.model) seed.model = def.model;
  if (Array.isArray(def.tools)) seed.tools = def.tools.filter(Boolean);
  if (Number.isFinite(def.maxIterations) && def.maxIterations >= 1) seed.maxIterations = Math.round(def.maxIterations);
  const node = addNodeWith('agent', x, y, seed);
  log(`Seeded agent "${seed.title}" (model ${def.model || NODE_TYPES.agent.defaults.model}, ${(seed.tools || []).join(', ') || 'no tools'})`, 'ok');
  toast(`Added agent node ${seed.title}`);
  return node;
}

function addSubgraphNode(info, x, y) {
  const graph = String((info && (info.graph || info.id || info.name)) || '').trim();
  if (!graph) return toast('Subgraph card carried no graph name', true);
  const node = addNodeWith('subgraph', x, y, {
    title: String((info && info.name) || graph) || NODE_TYPES.subgraph.defaults.title,
    graph,
    inputKey: 'messages',
    outputKey: 'messages',
  });
  toast(`Added subgraph node ${graph}`);
  return node;
}

function addEdge(fromId, fromPort, toId, kind = 'flow') {
  if (fromId === toId) return toast('A node cannot connect to itself', true);
  const from = nodeById(fromId);
  const to = nodeById(toId);
  if (!from || !to) return;
  if (!hasOutput(from.type) || !hasInput(to.type)) return toast('Invalid port direction', true);
  const exists = state.edges.some((e) => e.from === fromId && e.to === toId && (e.fromPort || null) === (fromPort || null));
  if (exists) return toast('That connection already exists', true);
  const isResource = kind === 'resource';
  state.edges.push({
    id: uid('e'), from: fromId, to: toId, fromPort: fromPort || null, kind: isResource ? 'resource' : 'flow',
    label: isResource ? (to.type === 'memory' ? 'checkpoint' : 'binding') : undefined,
  });
  renderEdges();
  saveStateSoon();
  log(`Connected ${from.config.title} \u2192 ${to.config.title}${isResource ? ' (binding)' : ''}`, 'ok');
}

function bindTemplate(toId, templateId) {
  const to = nodeById(toId);
  if (!to) return toast('Drop the template on a canvas node', true);
  if (to.type !== 'file') return toast('Output templates bind to File components \u2014 drop the card on a File node', true);
  const tpl = outputTemplateById(templateId);
  if (tpl && tpl.parsed === false) return toast('That template file could not be parsed', true);
  if (state.edges.some((e) => e.kind === 'resource' && e.from === templateId && e.to === toId)) {
    return toast(`"${templateId}" is already bound to this node`, true);
  }
  const edge = { id: uid('e'), from: templateId, to: toId, fromPort: null, kind: 'resource', label: 'template' };
  state.edges.push(edge);
  setSelection('node', toId);
  renderEdges();
  saveStateSoon();
  log(`Bound output template "${templateId}" to "${to.config.title}"`, 'ok');
  toast(`Bound ${templateId} to ${to.config.title}`);
}

function unbindTemplate(edgeId) {
  const edge = state.edges.find((e) => e.id === edgeId);
  if (!edge) return;
  state.edges = state.edges.filter((e) => e.id !== edge.id);
  delete state.edgeStatus[edge.id];
  setSelection('node', edge.to);
  renderEdges();
  saveStateSoon();
  log(`Removed output template "${edge.from}" from ${nodeById(edge.to)?.config.title || edge.to}`, 'warn');
  toast(`Unbound ${edge.from}`);
}

function deleteNode(id) {
  const node = nodeById(id);
  state.nodes = state.nodes.filter((n) => n.id !== id);
  state.edges = state.edges.filter((e) => e.from !== id && e.to !== id);
  delete state.nodeStatus[id];
  state.selection = { kind: null, id: null };
  renderAll();
  saveStateSoon();
  if (node) log(`Deleted node "${node.config.title}"`, 'warn');
}

function deleteEdge(id) {
  const edge = state.edges.find((e) => e.id === id);
  state.edges = state.edges.filter((e) => e.id !== id);
  delete state.edgeStatus[id];
  state.selection = { kind: null, id: null };
  renderAll();
  saveStateSoon();
  if (edge) {
    const from = nodeById(edge.from);
    const to = nodeById(edge.to);
    log(`Deleted edge ${from ? from.config.title : edge.from} → ${to ? to.config.title : edge.to}`, 'warn');
  }
}

function deleteSelection() {
  if (state.selection.kind === 'node') deleteNode(state.selection.id);
  else if (state.selection.kind === 'edge') deleteEdge(state.selection.id);
}

function duplicateNode(node) {
  const copy = clone(node);
  copy.id = uid(node.type);
  copy.x = node.x + 32;
  copy.y = node.y + 32;
  copy.config.title = `${node.config.title} copy`;
  if (Array.isArray(copy.config.routes)) {
    copy.config.routes = copy.config.routes.map((r) => ({ ...r, id: uid('r') }));
  }
  state.nodes.push(copy);
  state.selection = { kind: 'node', id: copy.id };
  renderAll();
  saveStateSoon();
  toast(`Duplicated ${node.config.title}`);
  return copy;
}

/* ============================================================
   drag: canvas pan, node move, port connect, palette drop
   ============================================================ */
let panState = null;

canvasEl.addEventListener('pointerdown', (ev) => {
  if (ev.target.closest('.node, .canvas-toolbar, .edge-hit')) return;
  if (ev.button !== 0 && ev.button !== 1) return;
  ev.preventDefault();
  const start = { x: ev.clientX, y: ev.clientY, vx: state.view.x, vy: state.view.y };
  let moved = false;
  canvasEl.classList.add('panning');

  const move = (e) => {
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
    state.view.x = start.vx + dx;
    state.view.y = start.vy + dy;
    applyView();
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    canvasEl.classList.remove('panning');
    if (!moved) setSelection(null, null);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
});

canvasEl.addEventListener('wheel', (ev) => {
  ev.preventDefault();
  const factor = Math.exp(-ev.deltaY * 0.0016);
  zoomAt(ev.clientX, ev.clientY, factor);
}, { passive: false });

canvasEl.addEventListener('dragover', (ev) => {
  ev.preventDefault();
  ev.dataTransfer.dropEffect = ev.dataTransfer.types.includes('text/x-template') ? 'link' : 'copy';
});

canvasEl.addEventListener('drop', (ev) => {
  ev.preventDefault();
  const dropAt = () => {
    const rect = canvasEl.getBoundingClientRect();
    return {
      x: (ev.clientX - rect.left - state.view.x) / state.view.zoom - NODE_W / 2,
      y: (ev.clientY - rect.top - state.view.y) / state.view.zoom - 34,
    };
  };
  const agentId = ev.dataTransfer.getData('text/x-agent');
  if (agentId) {
    const nodeEl = ev.target && ev.target.closest ? ev.target.closest('.node') : null;
    const overAgentNode = nodeEl && nodeEl.classList.contains('type-agent');
    if (overAgentNode) {
      bindAgentDef(nodeEl.dataset.id, agentId);
    } else {
      const at = dropAt();
      addAgentNode(agentId, at.x, at.y);
    }
    return;
  }
  const subRaw = ev.dataTransfer.getData('text/x-subgraph');
  if (subRaw) {
    let info = null;
    try { info = JSON.parse(subRaw); } catch { info = null; }
    if (!info || typeof info !== 'object') info = { graph: String(subRaw) };
    const at = dropAt();
    addSubgraphNode(info, at.x, at.y);
    return;
  }
  const templateId = ev.dataTransfer.getData('text/x-template');
  if (templateId) {
    const nodeEl = ev.target && ev.target.closest ? ev.target.closest('.node') : null;
    if (!nodeEl) return toast('Drop the template on a File component to bind it', true);
    bindTemplate(nodeEl.dataset.id, templateId);
    return;
  }
  const type = ev.dataTransfer.getData('text/x-node-type') || ev.dataTransfer.getData('text/plain');
  if (!NODE_TYPES[type]) return;
  const at = dropAt();
  addNode(type, at.x, at.y);
});

nodesEl.addEventListener('pointerdown', (ev) => {
  if (ev.button !== 0) return;
  if (ev.target.closest('.node-run')) return;
  const nodeEl = ev.target.closest('.node');
  if (!nodeEl) return;
  const node = nodeById(nodeEl.dataset.id);
  if (!node) return;
  ev.stopPropagation();
  ev.preventDefault();
  const portEl = ev.target.closest('.port');
  if (portEl) { startConnect(portEl, ev); return; }
  setSelection('node', node.id);
  beginNodeDrag(ev, node, nodeEl);
});

nodesEl.addEventListener('click', (ev) => {
  const btn = ev.target.closest('.node-run');
  if (!btn) return;
  ev.preventDefault();
  ev.stopPropagation();
  const nodeEl = btn.closest('.node');
  const node = nodeEl && nodeById(nodeEl.dataset.id);
  if (node) runNodeTest(node);
});

function beginNodeDrag(ev, node, el) {
  const start = { x: ev.clientX, y: ev.clientY, nx: node.x, ny: node.y };
  let moved = false;
  canvasEl.classList.add('dragging');

  const move = (e) => {
    const dx = (e.clientX - start.x) / state.view.zoom;
    const dy = (e.clientY - start.y) / state.view.zoom;
    if (Math.abs(dx) + Math.abs(dy) > 1) moved = true;
    node.x = Math.round(start.nx + dx);
    node.y = Math.round(start.ny + dy);
    el.style.transform = `translate(${node.x}px, ${node.y}px)`;
    scheduleEdges();
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    canvasEl.classList.remove('dragging');
    if (moved) saveStateSoon();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

function portInfo(el) {
  return { dir: el.dataset.dir, nodeId: el.dataset.node, routeId: el.dataset.route || null };
}

function clientToWorld(clientX, clientY) {
  const rect = canvasEl.getBoundingClientRect();
  return {
    x: (clientX - rect.left - state.view.x) / state.view.zoom,
    y: (clientY - rect.top - state.view.y) / state.view.zoom,
  };
}

function startConnect(portEl, ev) {
  const info = portInfo(portEl);
  const canvasRect = canvasEl.getBoundingClientRect();
  const start = (() => {
    const r = portEl.getBoundingClientRect();
    return {
      x: (r.left + r.width / 2 - canvasRect.left - state.view.x) / state.view.zoom,
      y: (r.top + r.height / 2 - canvasRect.top - state.view.y) / state.view.zoom,
    };
  })();

  const temp = document.createElementNS(SVG_NS, 'path');
  temp.setAttribute('class', 'temp-edge');
  temp.setAttribute('d', curve(start, start));
  edgesEl.appendChild(temp);
  canvasEl.classList.add('connecting');

  const onMove = (e) => {
    const end = clientToWorld(e.clientX, e.clientY);
    temp.setAttribute('d', info.dir === 'out' ? curve(start, end) : curve(end, start));
  };
  const finish = (e, cancelled) => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('keydown', onKey);
    temp.remove();
    canvasEl.classList.remove('connecting');
    if (cancelled || !e) return;
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    const target = hit && hit.closest ? hit.closest('.port') : null;
    if (!target) return;
    const other = portInfo(target);
    if (other.dir === info.dir) return toast('Connect an output port to an input port', true);
    const out = info.dir === 'out' ? info : other;
    const inp = info.dir === 'out' ? other : info;
    addEdge(out.nodeId, out.routeId, inp.nodeId, e.shiftKey ? 'resource' : 'flow');
  };
  const onUp = (e) => finish(e, false);
  const onKey = (e) => { if (e.key === 'Escape') finish(null, true); };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('keydown', onKey);
}

edgesEl.addEventListener('click', (ev) => {
  const g = ev.target.closest('.edge');
  if (!g) return;
  ev.stopPropagation();
  setSelection('edge', g.dataset.id);
});

edgesEl.addEventListener('dblclick', (ev) => {
  const g = ev.target.closest('.edge');
  if (g) deleteEdge(g.dataset.id);
});

/* ============================================================
   output templates (serve.py GET /output-templates)
   ============================================================ */
const TEMPLATE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5h8.5L19 8v12.5H6z"/><path d="M14 3.5V8h5"/><path d="M9 13h7"/><path d="M9 16.5h4.5"/></svg>';
let OUTPUT_TEMPLATES = null; // null = not fetched yet; [] = fetched and empty

function outputTemplateById(id) {
  return (OUTPUT_TEMPLATES || []).find((t) => t.id === id) || null;
}

function templateFormat(t) {
  const fmt = String(t.format || '');
  if (fmt === 'markdown' || fmt === 'json') return fmt;
  return t.markdown ? 'markdown' : t.json ? 'json' : null;
}

function templateCardDesc(t) {
  const text = String(t.description || '').replace(/\s+/g, ' ').trim();
  return text.length > 96 ? `${text.slice(0, 95)}\u2026` : text;
}

function outputTemplateDesc(t) {
  return t.parsed === false ? 'Unreadable template file — treated as unknown' : templateCardDesc(t) || 'Output template';
}

function templatesGroupHtml() {
  if (!OUTPUT_TEMPLATES) return '';
  const cards = OUTPUT_TEMPLATES.map((t) => {
    const broken = t.parsed === false;
    const idName = String(t.id || 'unknown');
    const fmt = broken ? null : templateFormat(t);
    return `<div class="palette-card tpl-card${broken ? ' is-off' : ''}"${broken ? '' : ` draggable="true" data-template="${esc(idName)}"`} title="${broken ? 'Template file could not be parsed' : 'Drag onto a File component to bind it'}">
      <span class="palette-icon" style="--c:#a78bfa">${TEMPLATE_ICON}</span>
      <span class="palette-text"><span class="palette-name tpl-name">${esc(idName)}${fmt ? `<i class="tpl-chip">${esc(fmt)}</i>` : ''}</span><span class="palette-desc">${esc(outputTemplateDesc(t))}</span></span>
    </div>`;
  }).join('');
  return `<div class="palette-group tpl-group" id="palette-templates">
    <div class="tpl-head">Output templates</div>
    ${cards || '<p class="tpl-empty">Output templates unavailable</p>'}
  </div>`;
}

function bindTemplateCards() {
  paletteEl.querySelectorAll('.tpl-card[data-template]').forEach((card) => {
    card.addEventListener('dragstart', (ev) => {
      ev.dataTransfer.setData('text/x-template', card.dataset.template);
      ev.dataTransfer.setData('text/plain', card.dataset.template);
      ev.dataTransfer.effectAllowed = 'copyLink';
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
  });
}

async function loadOutputTemplates() {
  if (location.protocol === 'file:') return;
  let templates = [];
  try {
    const res = await fetch('/output-templates', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data && Array.isArray(data.templates)) {
      templates = data.templates.filter((t) => t && typeof t === 'object' && (t.parsed === false || (typeof t.id === 'string' && t.id)));
    }
  } catch {
    /* no route (an old serve.py) or a bad payload: the palette group renders
       the "unavailable" hint instead — the studio keeps working. */
  }
  OUTPUT_TEMPLATES = templates;
  const group = document.getElementById('palette-templates');
  if (group) group.outerHTML = templatesGroupHtml();
  else renderPalette(); /* the first load: init rendered the palette before any template existed */
  bindTemplateCards();
}

function templateBindRowsHtml(node) {
  const rows = templateBindingsFor(node.id).map((e) => {
    const tpl = outputTemplateById(e.from);
    return `<div class="tpl-bind-row" data-edge="${esc(e.id)}">
      <span class="tpl-bind-id">${esc(e.from)}</span>
      ${tpl ? `<span class="tpl-bind-meta">v${esc(String(tpl.version ?? '?'))} &middot; ${esc(templateFormat(tpl) || 'unknown')}</span>` : '<span class="tpl-bind-meta">unknown template</span>'}
      <button type="button" class="tpl-unbind" data-tpl-unbind="${esc(e.id)}" title="Remove template binding" aria-label="Remove template binding">&times;</button>
    </div>`;
  }).join('');
  if (!rows) return '';
  return `<div class="insp-section-title">Output templates</div><div class="tpl-binds">${rows}</div>`;
}

/* ============================================================
   agent + subgraph components (serve.py /components/agents,
   /components/subgraphs; saved subgraphs come from the library)
   ============================================================ */
let AGENT_COMPONENTS = null;    // null = unavailable (file:// or route missing): the palette shows the hint
let SUBGRAPH_COMPONENTS = null; // served finance graphs; library subgraphs read straight from LIB_KEY

function agentComponentById(id) {
  return (AGENT_COMPONENTS || []).find((a) => a && a.id === id) || null;
}

function agentsGroupHtml() {
  if (AGENT_COMPONENTS === null) {
    return `<div class="palette-group tpl-group" id="palette-agents"><div class="tpl-head">Agents</div>
      <p class="tpl-empty">Agent components unavailable (serve the studio to read components/agents)</p></div>`;
  }
  const cards = AGENT_COMPONENTS.map((a) => {
    const broken = a.parsed === false;
    const id = String(a.id || 'unknown');
    const name = broken ? id : String(a.name || id);
    const desc = broken ? 'Unreadable agent definition \u2014 treated as unknown' : templateCardDesc(a) || 'Agent component';
    return `<div class="palette-card tpl-card${broken ? ' is-off' : ''}"${broken ? '' : ` draggable="true" data-agent="${esc(id)}"`} title="${broken ? 'Agent file could not be parsed' : 'Drag onto the canvas to add this agent'}">
      <span class="palette-icon" style="--c:#a78bfa">${ICONS.agent}</span>
      <span class="palette-text"><span class="palette-name tpl-name">${esc(name)}</span><span class="palette-desc">${esc(desc)}</span></span>
    </div>`;
  }).join('');
  return `<div class="palette-group tpl-group" id="palette-agents">
    <div class="tpl-head">Agents</div>
    ${cards || '<p class="tpl-empty">No agent components found</p>'}
  </div>`;
}

function subgraphCardHtml(name, source) {
  return `<div class="palette-card tpl-card" draggable="true" data-subgraph="${esc(name)}" data-subgraph-source="${esc(source)}" title="Drag onto the canvas to add a subgraph (${esc(source)})">
    <span class="palette-icon" style="--c:#60a5fa">${ICONS.subgraph}</span>
    <span class="palette-text"><span class="palette-name tpl-name">${esc(name)}<i class="tpl-chip source-${esc(source)}">${esc(source)}</i></span><span class="palette-desc">${source === 'finance' ? 'Served finance graph' : 'Saved graph in this browser'}</span></span>
  </div>`;
}

function subgraphsGroupHtml() {
  const cards = [
    ...libraryAll().filter((e) => e && e.name).map((e) => subgraphCardHtml(String(e.name), 'library')),
    ...(Array.isArray(SUBGRAPH_COMPONENTS) ? SUBGRAPH_COMPONENTS : [])
      .filter((s) => s && s.name).map((s) => subgraphCardHtml(String(s.name), 'finance')),
  ].join('');
  const servedHint = SUBGRAPH_COMPONENTS === null
    ? '<p class="tpl-empty">Served finance graphs unavailable (serve the studio to list them)</p>'
    : (!cards ? '<p class="tpl-empty">No subgraphs yet \u2014 save a graph or serve finance graphs</p>' : '');
  return `<div class="palette-group tpl-group" id="palette-subgraphs">
    <div class="tpl-head">Subgraphs</div>
    ${cards}${servedHint}
  </div>`;
}

function bindAgentCards() {
  paletteEl.querySelectorAll('.tpl-card[data-agent]').forEach((card) => {
    card.addEventListener('dragstart', (ev) => {
      ev.dataTransfer.setData('text/x-agent', card.dataset.agent);
      ev.dataTransfer.effectAllowed = 'copy';
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
  });
}

function bindSubgraphCards() {
  paletteEl.querySelectorAll('.tpl-card[data-subgraph]').forEach((card) => {
    card.addEventListener('dragstart', (ev) => {
      ev.dataTransfer.setData('text/x-subgraph', JSON.stringify({
        graph: card.dataset.subgraph,
        source: card.dataset.subgraphSource,
      }));
      ev.dataTransfer.effectAllowed = 'copy';
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
  });
}

function refreshAgentSection() {
  const group = document.getElementById('palette-agents');
  if (!group) return renderPalette(); /* the palette has not been built yet */
  group.outerHTML = agentsGroupHtml();
  bindAgentCards();
}

function refreshSubgraphSection() {
  const group = document.getElementById('palette-subgraphs');
  if (!group) return renderPalette();
  group.outerHTML = subgraphsGroupHtml();
  bindSubgraphCards();
}

async function loadAgentComponents() {
  if (location.protocol !== 'file:') {
    try {
      const res = await fetch('/components/agents', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data && Array.isArray(data.agents)) {
        AGENT_COMPONENTS = data.agents.filter((a) => a && typeof a === 'object' && (a.parsed === false || (typeof a.id === 'string' && a.id)));
      }
    } catch {
      /* no route (an older serve.py) or a bad payload: the palette keeps the hint */
    }
  }
  refreshAgentSection();
}

async function loadSubgraphComponents() {
  if (location.protocol !== 'file:') {
    try {
      const res = await fetch('/components/subgraphs', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data && Array.isArray(data.subgraphs)) {
        SUBGRAPH_COMPONENTS = data.subgraphs.filter((s) => s && typeof s === 'object' && s.name);
      }
    } catch {
      /* keep the hint; library subgraphs are unaffected */
    }
  }
  refreshSubgraphSection();
}

/* ============================================================
   palette
   ============================================================ */
const PALETTE_GROUPS = [
  { title: 'Entry & exit', types: ['start', 'end'] },
  { title: 'Models & logic', types: ['llm', 'decider', 'agent', 'tool', 'router'] },
  { title: 'Control', types: ['human', 'memory', 'subgraph', 'file'] },
];

function renderPalette() {
  paletteEl.innerHTML = PALETTE_GROUPS.map((g) => `
    <div class="palette-group">
      <div class="palette-group-title">${esc(g.title)}</div>
      ${g.types.map((type) => {
        const def = NODE_TYPES[type];
        return `<div class="palette-card" draggable="true" data-type="${type}" title="Drag onto the canvas">
          <span class="palette-icon" style="--c:${def.color}">${ICONS[type]}</span>
          <span class="palette-text"><span class="palette-name">${esc(def.label)}</span><span class="palette-desc">${esc(def.desc)}</span></span>
        </div>`;
      }).join('')}
    </div>`).join('') + templatesGroupHtml() + agentsGroupHtml() + subgraphsGroupHtml();

  paletteEl.querySelectorAll('.palette-card[data-type]').forEach((card) => {
    card.addEventListener('dragstart', (ev) => {
      ev.dataTransfer.setData('text/x-node-type', card.dataset.type);
      ev.dataTransfer.setData('text/plain', card.dataset.type);
      ev.dataTransfer.effectAllowed = 'copy';
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
    card.addEventListener('click', () => {
      const rect = canvasEl.getBoundingClientRect();
      const jitter = (state.nodes.length % 5) * 18;
      const world = clientToWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
      addNode(card.dataset.type, world.x - NODE_W / 2 + jitter, world.y - 60 + jitter);
    });
  });

  bindTemplateCards();
  bindAgentCards();
  bindSubgraphCards();
}

/* ============================================================
   validation
   ============================================================ */
function findCycle() {
  const flow = state.edges.filter((e) => e.kind !== 'resource');
  const adj = new Map();
  for (const e of flow) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e.to);
  }
  const color = new Map();
  const stack = [];
  let cycle = null;
  let cycleEdge = null;
  const dfs = (id) => {
    color.set(id, 1);
    stack.push(id);
    for (const next of adj.get(id) || []) {
      if (cycle) return;
      if (color.get(next) === 1) {
        cycle = stack.slice(stack.indexOf(next)).concat(next);
        cycleEdge = flow.find((e) => e.from === id && e.to === next);
        return;
      }
      if (!color.get(next)) dfs(next);
      if (cycle) return;
    }
    stack.pop();
    color.set(id, 2);
  };
  for (const n of state.nodes) if (!color.get(n.id)) dfs(n.id);
  /* A cycle closed by a conditional router branch is the loop-back pattern
     LangGraph supports (e.g. send the draft back after review); flag it as a
     warning-shaped note. A cycle over unconditional flow edges is a real
     error: the graph re-visits a node on every path. */
  const conditionalBack = cycleEdge && cycleEdge.fromPort
    && nodeById(cycleEdge.from)?.type === 'router';
  return cycle ? { path: cycle, conditionalBack } : null;
}

function validateGraph() {
  const issues = [];
  const nodes = state.nodes;
  const flow = state.edges.filter((e) => e.kind !== 'resource');
  const starts = nodes.filter((n) => n.type === 'start');

  if (!starts.length) issues.push({ level: 'error', text: 'No Start node: the graph has no entry point' });
  if (!nodes.some((n) => n.type === 'end')) issues.push({ level: 'warn', text: 'No End node: the run has no terminal state' });

  for (const n of nodes) {
    if (n.type !== 'router' || !deciderFeedOf(n)) continue;
    if (!(n.config.routes || []).some((r) => simpleCond(r.expr) === 'always')) {
      issues.push({ level: 'warn', text: `${n.config.title} is fed by a Decider but has no else (always) route: gate redirects and unmatched labels would ride the last route` });
    }
  }

  const cycle = findCycle();
  if (cycle) {
    if (cycle.conditionalBack) {
      issues.push({ level: 'warn', text: 'Conditional loop detected: ' + cycle.path.map((id) => nodeById(id)?.config.title || id).join(' -> ') + ' (closes on a router branch; intended pattern, check the route conditions)' });
    } else {
      issues.push({ level: 'error', text: 'Cycle detected: ' + cycle.path.map((id) => nodeById(id)?.config.title || id).join(' -> ') });
    }
  }

  if (starts.length) {
    const reachable = new Set();
    const queue = [starts[0].id];
    while (queue.length) {
      const id = queue.shift();
      if (reachable.has(id)) continue;
      reachable.add(id);
      for (const e of flow) if (e.from === id) queue.push(e.to);
    }
    const unreachable = nodes.filter((n) => !reachable.has(n.id) && n.type !== 'tool' && n.type !== 'memory');
    if (unreachable.length) issues.push({ level: 'warn', text: 'Unreachable from Start: ' + unreachable.map((n) => n.config.title).join(', ') });
  }

    const declared = new Set(state.schema.map((c) => c.key));
  for (const n of nodes) {
    if (n.type === 'router') {
      for (const r of n.config.routes || []) {
        if (!flow.some((e) => e.from === n.id && e.fromPort === r.id)) {
          issues.push({ level: 'warn', text: `Router "${n.config.title}": branch "${r.label}" has no outgoing edge` });
        }
      }
    }
    if (!['end', 'memory'].includes(n.type) && n.type !== 'tool' && !flow.some((e) => e.from === n.id)) {
      issues.push({ level: 'warn', text: `"${n.config.title}" has no outgoing flow edge` });
    }
    if (n.type === 'subgraph' && !String(n.config.graph || '').trim()) {
      issues.push({ level: 'warn', text: `Subgraph "${n.config.title}": no graph variable named` });
    }
    if (n.type === 'decider' && !(n.config.labels || []).filter(Boolean).length) {
      issues.push({ level: 'warn', text: `Decider "${n.config.title}": no labels to rank` });
    }
    for (const key of n.config.writes || []) {
      if (key && !declared.has(key)) {
        issues.push({ level: 'warn', text: `"${n.config.title}" writes "${key}", which is not declared in the state schema` });
      }
    }
    if ((n.type === 'llm' || n.type === 'agent' || n.type === 'decider') && LOCAL_MODELS_READY) {
      const m = LOCAL_MODELS.find((x) => x.name === n.config.model);
      const needed = n.type === 'agent' ? ['completion', 'tools'] : n.type === 'decider' ? ['decision'] : ['completion'];
      if (!m) {
        issues.push({ level: 'warn', text: `"${n.config.title}" pins model "${n.config.model}", which is not installed locally` });
      } else {
        const missing = needed.filter((c) => !hasCap(m, c));
        if (missing.length) {
          issues.push({ level: 'warn', text: `"${n.config.title}" pins model "${n.config.model}", which lacks ${missing.join(' + ')} for ${n.type} nodes` });
        }
      }
    }
  }

  openConsole();
  if (!issues.length) {
    log(`Graph is valid: ${nodes.length} nodes, ${flow.length} flow edges`, 'ok');
    toast('Graph is valid');
  } else {
    issues.forEach((i) => log(i.text, i.level === 'error' ? 'error' : 'warn'));
    const errors = issues.filter((i) => i.level === 'error').length;
    log(`${issues.length} finding(s), ${errors} error(s)`, errors ? 'error' : 'warn');
    toast(errors ? `${errors} error(s) \u2014 see execution log` : `${issues.length} warning(s) \u2014 see execution log`, errors > 0);
  }
  return issues;
}

/* ============================================================
   run (mock execution)
   ============================================================ */
/* System-One mock decisions: the same table the classifier keyword demo uses.
   Hint hit -> that label at high confidence; a generic label ("general",
   "other", "else") hedges at mid confidence; otherwise the first label at
   uniform low confidence, which is the honest low-signal answer. */
const DECIDER_HINTS = [
  ['urgent', /urgent|emergency|chest pain|can'?t breathe|bleeding|suicid|severe|escalate|asap/i],
  ['billing', /bill|invoice|charge|refund|payment/i],
  ['technical', /error|bug|crash|api|technical|broken|latency/i],
  ['deep', /deep|thorough|research/i],
  ['quick', /quick|short|summary/i],
  ['lookup', /lookup|research|source/i],
];

function mockDeciderResponse(labels, input, channel = 'decision') {
  const list = (labels || []).filter(Boolean);
  const uniform = (p) => Object.fromEntries(list.map((l) => [l, p]));
  let decision, confidence, probabilities;
  if (!list.length) {
    decision = null; confidence = 0; probabilities = {};
  } else {
    const text = String(input || '');
    decision = null;
    for (const [word, re] of DECIDER_HINTS) {
      if (!re.test(text)) continue;
      const hit = list.find((l) => l.toLowerCase().includes(word));
      if (hit) {
        probabilities = { ...uniform(0.02) };
        probabilities[hit] = 0.93;
        decision = hit; confidence = 0.93;
        break;
      }
    }
    if (decision == null) {
      const generic = list.find((l) => /^(general|other|else)$/i.test(l.trim()));
      if (generic) {
        probabilities = { ...uniform(0.02) };
        probabilities[generic] = 0.62;
        decision = generic; confidence = 0.62;
      } else {
        decision = list[0]; confidence = 0.4;
        probabilities = uniform(1 / list.length);
      }
    }
  }
  /* The exact shape a real POST /v1/systemone returns (one answer object keyed
     by question name), so the mock and the live call share the one parse/
     validate door below. */
  return {
    model: 'keyword-table (mock)',
    answers: { [channel]: { type: 'choice', choice: decision, probabilities, confidence } },
    usage: { mock: true },
  };
}

/* The only door a decider's response may pass through to reach a router: the
   real POST /v1/systemone shape - answers[channel] = {type, choice,
   probabilities, confidence}, the choice a KNOWN label (case-insensitive,
   trimmed) and a finite confidence. Anything else is unparsable -> ok:false,
   and the node writes an error instead of a label. */
function parseDeciderDecision(labels, data, channel) {
  const list = (labels || []).filter(Boolean);
  if (!list.length) return { ok: false, reason: 'no labels configured' };
  const answers = data && typeof data === 'object' ? data.answers : null;
  const key = channel || (answers && Object.keys(answers)[0]) || 'decision';
  const ans = answers && typeof answers[key] === 'object' && answers[key] !== null && !Array.isArray(answers[key]) ? answers[key] : null;
  if (!ans) return { ok: false, reason: `no answer for question "${key}"` };
  const raw = String(ans.choice == null ? '' : ans.choice).trim();
  const label = list.find((l) => raw.toLowerCase() === l.trim().toLowerCase());
  if (!label) return { ok: false, reason: `unknown label ${raw ? JSON.stringify(raw) : '(empty)'}` };
  const confidence = Number(ans.confidence);
  if (!Number.isFinite(confidence)) return { ok: false, reason: 'confidence is not a number' };
  const probabilities = ans.probabilities && typeof ans.probabilities === 'object' && !Array.isArray(ans.probabilities) ? ans.probabilities : {};
  return { ok: true, label, confidence, probabilities };
}

/* Where a decider's decision comes from: the real System-One bridge when the
   pinned model is installed, otherwise the keyword table with the reason. A
   response the bridge could not deliver (outage, timeout, non-2xx) falls back
   to the table and says so; a response the model produced but the parse
   refused stays ok:false - never a keyword guess. */
function deciderModelAvailable(node) {
  const entry = LOCAL_MODELS.find((m) => m.name === node.config.model);
  return LOCAL_MODELS_READY && entry && hasCap(entry, 'decision');
}

function buildSystemoneRequest(node, input, channel) {
  const labels = (node.config.labels || []).filter(Boolean);
  const docs = node.config.labelDocs || {};
  /* The daemon's question grammar: choice criteria must map option keys to
     descriptions (null = label only). */
  return {
    model: node.config.model,
    state: String(input || '').slice(0, 50000),
    questions: {
      [channel]: {
        type: 'choice',
        instructions: node.config.question || 'Decide which label fits this message.',
        criteria: Object.fromEntries(labels.map((l) => [l, docs[l] || null])),
      },
    },
    keep_alive: '5m',
  };
}

async function decideForNode(node, input, channel = 'decision') {
  const labels = (node.config.labels || []).filter(Boolean);
  const tableD = () => parseDeciderDecision(labels, mockDeciderResponse(labels, input, channel), channel);
  if (!deciderModelAvailable(node)) {
    return { source: 'mock', reason: 'no installed decision model', channel, d: tableD() };
  }
  try {
    const t0 = performance.now();
    const res = await fetch('/systemone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildSystemoneRequest(node, input, channel)),
      signal: AbortSignal.timeout(60000),
    });
    const ms = Math.round(performance.now() - t0);
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (res.ok && data) {
      return { source: 'systemone', ms, channel, data, d: parseDeciderDecision(labels, data, channel) };
    }
    const why = `bridge ${res.status}${data && data.error ? `: ${data.error}` : ''}`;
    return { source: 'mock', reason: why, channel, d: tableD() };
  } catch (err) {
    const why = `bridge unreachable (${err && err.name === 'TimeoutError' ? 'timed out after 60 s' : String((err && err.message) || err)})`;
    return { source: 'mock', reason: why, channel, d: tableD() };
  }
}

/* The number the confidence gate reads: the top of the bridge's probability
   table when it supplied one, else the self-reported confidence field (the old
   gate input, kept for responses without a table). */
function gateConfidence(d) {
  const p = d && d.probabilities && typeof d.probabilities === 'object' ? d.probabilities : null;
  if (p) {
    const vals = Object.values(p).filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (vals.length) return Math.max(...vals);
  }
  return d && typeof d.confidence === 'number' && Number.isFinite(d.confidence) ? d.confidence : null;
}

/* The decider step's output, real or mocked: the decided label on writes[0],
   confidence on writes[1], and which door decided it. */
function deciderStepOutput(node, decision) {
  const wr = (node.config.writes || []).filter(Boolean);
  const d = decision && decision.d ? decision.d : { ok: false, reason: 'not decided yet' };
  const answeredReal = decision && decision.source === 'systemone';
  const real = answeredReal && d.ok;
  const out = { model: node.config.model, source: answeredReal ? 'systemone' : 'mock' };
  if (real && Number.isFinite(decision.ms)) out.elapsed_ms = decision.ms;
  if (!real && decision && !answeredReal && decision.reason) out.mocked = decision.reason;
  if (d.ok) {
    if (wr.length) out[wr[0]] = d.label;
    if (wr[1]) out[wr[1]] = d.confidence;
    out.confidence = d.confidence;
    out.probabilities = d.probabilities;
    const gate = node.config.minConfidence || 0;
    const conf = gateConfidence(d);
    if (conf !== null && gate > 0 && conf < gate && !d.overridden) {
      out.note = `LOW-CONF ${conf.toFixed(2)} below gate ${gate} - the router rides the else branch`;
    }
    /* The confidence field and the probability table are different quantities
       (measured 2026-12-14: 3.7x apart on a medical question, 1.6x on a control
       question, same model, same labels). The gate now reads the table, so say
       it out loud when the two diverge rather than letting one number hide
       the other. 0.15 is a judgment call, not a measurement. */
    if (conf !== null && typeof d.confidence === 'number' && Math.abs(conf - d.confidence) > 0.15) {
      out.note = `${out.note ? `${out.note}; ` : ''}FIELD MISMATCH: confidence field ${d.confidence.toFixed(2)} vs probability-table top ${conf.toFixed(2)}`;
    }
    if (d.overridden) {
      out.overridden = true;
      out.note = `decision overridden by reviewer${out.note ? '; ' + out.note : ''}`;
    }
  } else {
    out.confidence = 0;
    out.probabilities = {};
    out.error = `unparsable decision: ${d.reason}`;
  }
  if (out.note) {
    /* The console truncates output lines at 190 chars and note is the last key
       in the object, so a real decider response would cut the note off exactly
       where the story is; lead with it when there is one. */
    const { note, ...rest } = out;
    return { note, ...rest };
  }
  return out;
}

/* A router fed by a Decider node branches on that node's recorded decision; a
   decider whose decision was never taken (it is not on the walked path) leaves
   no label, and the router rides the else branch - never a keyword guess
   re-derived from the text. Keyword routing stays for non-decider routers. */
/* The decider feeding this router (first flow edge whose source is a decider). */
function deciderFeedOf(node) {
  for (const e of state.edges.filter((e) => e.kind !== 'resource' && e.to === node.id)) {
    const src = nodeById(e.from);
    if (src && src.type === 'decider') return src;
  }
  return null;
}

/* Returns { route, by } or null: by names what decided the branch so the run
   log and the router's output can say so. The min-confidence gate is a
   redirect, not a decoration: a below-gate decision may not drive a branch
   (unless a reviewer explicitly overrode it). */
function routeByDecider(node, decisions = {}) {
  const src = deciderFeedOf(node);
  if (!src) return null;
  const decided = decisions[src.id];
  const d = decided ? decided.d : { ok: false, reason: 'no recorded decision' };
  const routes = node.config.routes || [];
  /* the export's own fallback: the else (always) route, else the last route */
  const fallback = routes.find((r) => simpleCond(r.expr) === 'always') || routes[routes.length - 1] || null;
  if (!d.ok) return fallback ? { route: fallback, by: 'unparsable' } : null;
  const gate = src.config.minConfidence || 0;
  const conf = gateConfidence(d);
  if (!d.overridden && gate > 0 && conf !== null && conf < gate) {
    /* gate redirects: information still travels on the node's low-confidence note */
    return fallback ? { route: fallback, by: 'gate' } : null;
  }
  const cond = routes.find((r) => {
    const sc = simpleCond(r.expr);
    return sc && sc !== 'always' && sc.value === d.label;
  });
  if (cond) return { route: cond, by: 'decision' };
  return fallback ? { route: fallback, by: 'unmatched' } : null;
}

function routeFor(node, input) {
  const routes = node.config.routes || [];
  if (!routes.length) return null;
  const text = String(input || '').toLowerCase();
  const pick = (re) => routes.find((r) => re.test(`${r.label} ${r.expr}`.toLowerCase()));
  if (/bill|invoice|charge|refund|payment/.test(text)) {
    const r = pick(/bill/) || pick(/payment/);
    if (r) return r;
  }
  if (/error|bug|crash|api|technical|broken|latency/.test(text)) {
    const r = pick(/tech/) || pick(/bug/);
    if (r) return r;
  }
  if (/revise|rewrite|change|reject/.test(text)) {
    const r = pick(/revis|reject/);
    if (r) return r;
  }
  if (/approve|ship|send|ok/.test(text)) {
    const r = pick(/approv/);
    if (r) return r;
  }
  if (/deep|thorough|research/.test(text)) {
    const r = pick(/deep/);
    if (r) return r;
  }
  if (/quick|short|summary/.test(text)) {
    const r = pick(/quick/);
    if (r) return r;
  }
  return routes.find((r) => simpleCond(r.expr) === 'always') || routes[0];
}

/* The walk behind planRun, reusable from a mid-graph point: a decision
   override at a paused decider re-walks only the tail with the new decision. */
async function walkPlan(start, text, carry = {}) {
  const decisions = carry.decisions || {};
  const seen = carry.seen || new Set();
  let incoming = carry.incoming || null;
  const flow = state.edges.filter((e) => e.kind !== 'resource');
  const steps = [];
  let cur = start;

  while (cur) {
    if (seen.has(cur.id)) return { error: `Cycle detected at "${cur.config.title}": not a DAG` };
    seen.add(cur.id);
    steps.push({ node: cur, edge: incoming });
    if (cur.type === 'end') break;

    /* Decide at plan time, once per decider on the walked path: the recorded
       decision both branches the router and becomes the decider step's own
       output, so the two cannot disagree. */
    if (cur.type === 'decider' && !decisions[cur.id]) {
      decisions[cur.id] = await decideForNode(cur, text);
    }

    const outs = flow.filter((e) => e.from === cur.id);
    if (!outs.length) break;

    let edge = outs[0];
    if (cur.type === 'router') {
      const kw = routeFor(cur, text);
      const got = routeByDecider(cur, decisions) || (kw ? { route: kw, by: 'keyword' } : null);
      const match = got && got.route && outs.find((x) => x.fromPort === got.route.id);
      if (match) {
        edge = match;
        steps[steps.length - 1].route = got.route;
        if (got.by) steps[steps.length - 1].routeBy = got.by;
      }
    }
    incoming = edge;
    cur = nodeById(edge.to);
  }
  return steps;
}

async function planRun(input) {
  const start = state.nodes.find((n) => n.type === 'start');
  if (!start) return { error: 'Cannot run: no Start node' };
  const decisions = {};
  const text = input || state.lastMessage || '';
  const steps = await walkPlan(start, text, { decisions });
  if (steps.error) return steps;
  return { steps, decisions };
}

function chatReply(input) {
  if (/bill|invoice|charge|refund|payment/i.test(input)) {
    return 'The billing record shows a duplicate charge. A refund is queued and should post in 5-7 business days; reference kept on the thread.';
  }
  if (/error|bug|crash|api|technical|broken|latency/i.test(input)) {
    return 'I reproduced the API failure: an expired token triggered the crash. Rotate the key and retry; the handler now returns a 401 instead of dropping the connection.';
  }
  if (/revise|rewrite|change|reject/i.test(input)) {
    return 'Revised: the draft now leads with the outcome, drops the internal jargon, and leaves the account numbers out.';
  }
  return `Processed "${input.slice(0, 60)}". The run is valid end to end; a real model call replaces this reply once the node bodies are implemented.`;
}

function mockOutputBase(node, ctx = {}) {
  const input = ctx.input || state.lastMessage || '';
  switch (node.type) {
    case 'start':
      return { messages: [{ role: 'user', content: input }], user_id: 'u_1042' };
    case 'llm': {
      const title = node.config.title.toLowerCase();
      if (/classif|intent|route/.test(title)) {
        const category = /bill|invoice|charge|refund|payment/i.test(input) ? 'billing'
          : /error|bug|crash|api|technical/i.test(input) ? 'technical' : 'other';
        return { category, text: `category=${category}`, usage: { input_tokens: 48, output_tokens: 3 } };
      }
      if (/intake/.test(title)) {
        const text = `intake: ${input.slice(0, 120)}`;
        return { intake: `Customer asks: ${input.slice(0, 120)}`, text, usage: { input_tokens: 132, output_tokens: 28 } };
      }
      if (/draft|reply|write|synth|revise/.test(title)) {
        const text = /revise|rewrite/i.test(input) ? chatReply('revise') : chatReply(input);
        return { messages: [{ role: 'assistant', content: text }], text, usage: { input_tokens: 214, output_tokens: 64 } };
      }
      const text = `Model output for: ${input.slice(0, 80)}`;
      return { messages: [{ role: 'assistant', content: text }], text, usage: { input_tokens: 96, output_tokens: 24 } };
    }
    case 'agent': {
      const tool = (node.config.tools || [])[0] || 'web_search';
      const text = chatReply(input);
      const out = {
        messages: [{ role: 'assistant', content: text }],
        tool_calls: [{ name: tool, args: { query: input.slice(0, 60) } }],
        steps: 2,
        text,
      };
      if (node.config.agentId) out.agent_definition = node.config.agentId;
      return out;
    }
    case 'file':
      return {
        file: node.config.path,
        templates: templateBindingsFor(node.id).map((e) => e.from),
        status: 'ok',
      };
    case 'tool':
      return { tool: node.config.tool, result: [{ title: 'Refund policy', snippet: 'Refunds post in 5-7 business days.' }], ms: 412 };
    case 'router': {
      /* routeByDecider answers only when a decider feeds this router; without
         one the keyword router keeps its old job. The door that decided the
         branch travels with the output. */
      const got = routeByDecider(node, ctx.decisions || {});
      const route = got ? got.route : routeFor(node, input);
      const out = { route: route ? route.label : 'END', expr: route ? route.expr : '' };
      if (route) {
        const decided = (ctx.decisions || {})[deciderFeedOf(node)?.id || ''];
        if (decided) {
          out.decided_by = decided.source === 'systemone' ? `systemone${Number.isFinite(decided.ms) ? ` (${decided.ms} ms)` : ''}` : `keyword table${decided.reason ? ` (${decided.reason})` : ''}`;
        } else if (got) {
          out.decided_by = 'no recorded decision';
        }
        const notes = {
          gate: () => {
            const fed = deciderFeedOf(node);
            const d = fed && (ctx.decisions || {})[fed.id] ? (ctx.decisions || {})[fed.id].d : null;
            return `gate redirects: decided "${d && d.label}" at ${(d && typeof d.confidence === 'number' ? d.confidence.toFixed(2) : '?')} below gate ${fed ? fed.config.minConfidence : '?'}`;
          },
          unparsable: () => 'decision missing or unparsable - else branch',
          unmatched: () => `decided label has no matching route - else branch`,
        };
        if (got && notes[got.by]) out.routing_note = notes[got.by]();
        if (decided && decided.d && decided.d.overridden) out.review_override = 'reviewer overrode the model\'s label';
      }
      return out;
    }
    case 'decider':
      return deciderStepOutput(node, ctx.decisions ? ctx.decisions[node.id] : null);
    case 'human': {
      /* The recorded reviewer decision, if this run already asked */
      const review = (state.reviewDecisions || {})[node.id];
      return { decision: review ? review.action : 'approve', feedback: review && review.note ? review.note : null };
    }
    case 'memory':
      return { checkpoint: `thread=${node.config.threadId}`, step: 3 };
    case 'subgraph':
      return { subgraph: node.config.graph, status: 'ok', outputKey: node.config.outputKey };
    case 'end':
      return { final: 'delivered', output: node.config.output };
    default:
      return {};
  }
}

const MOCK_WRITE_VALUES = {
  plan: { depth: 'deep', queries: ['refund policy', 'refund timeline'] },
  research: [{ title: 'Refund policy', url: 'https://example.com/refunds', snippet: 'Refunds post in 5-7 business days.' }],
  review_notes: 'Approved with minor edits.',
  tool_result: [{ title: 'Refund policy', snippet: 'Refunds post in 5-7 business days.' }],
};

function mockOutput(node, ctx = {}) {
  const out = mockOutputBase(node, ctx);
  const review = node.type === 'human' ? (state.reviewDecisions || {})[node.id] : null;
  for (const key of node.config.writes || []) {
    if (key in out) continue;
    out[key] = review
      ? `${review.action}${review.note ? `: ${review.note}` : ''}`
      : (MOCK_WRITE_VALUES[key] ?? `mock_${key}`);
  }
  return out;
}

function outputLine(out) {
  const s = JSON.stringify(out);
  return s.length > 190 ? `${s.slice(0, 187)}...` : s;
}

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

function hidePause() {
  const bar = document.getElementById('pause-bar');
  if (bar) bar.hidden = true;
  const txt = document.getElementById('pause-text');
  if (txt) txt.textContent = 'Paused';
  toggleReview(false);
}

function finishRun() {
  state.running = false;
  hidePause();
  setRunButton(false);
  consoleDotEl.classList.remove('live');
}

function cancelRun(quiet = false) {
  state.runId += 1;
  const pending = state.resume;
  finishRun();
  if (pending) pending.resolve(false);
  if (!quiet) {
    log('Run cancelled', 'warn');
    toast('Run cancelled');
  }
}

function toggleReview(visible) {
  const body = document.getElementById('review-body');
  const actionsEl = document.getElementById('review-actions');
  if (body) {
    body.hidden = !visible;
    if (!visible) body.innerHTML = '';
  }
  if (actionsEl) {
    actionsEl.hidden = !visible;
    if (!visible) actionsEl.innerHTML = '';
  }
}

/* The most readable line of an upstream output: its text, else the last
   message's content, else pretty JSON. */
function reviewPayloadText(out) {
  const msg = out && Array.isArray(out.messages) ? out.messages[out.messages.length - 1] : null;
  let s = '';
  if (out && typeof out.text === 'string' && out.text.trim()) s = out.text;
  else if (msg && typeof msg.content === 'string' && msg.content.trim()) s = msg.content;
  else {
    try { s = JSON.stringify(out, null, 1); } catch { s = String(out); }
  }
  s = (s || '').trim();
  return s.length > 420 ? `${s.slice(0, 417)}...` : s;
}

/* What the human at `node` is being asked to judge: the run input, then each
   wired-in node's captured output (or why it has none yet). */
function reviewInputs(node, ctx = {}) {
  const steps = Array.isArray(ctx.steps) ? ctx.steps.slice(0, ctx.idx) : [];
  const executedIds = new Set(steps.map((s) => s.node.id));
  const items = [];
  const input = typeof ctx.input === 'string' ? ctx.input.trim() : '';
  if (input) items.push({ label: 'Run input', text: input, muted: false });
  for (const e of state.edges) {
    if (e.to !== node.id) continue;
    const src = state.nodes.find((n) => n.id === e.from);
    if (!src) continue;
    const label = `${src.config.title} (${NODE_TYPES[src.type].label})`;
    const out = state.nodeOutput[src.id];
    if (out !== undefined) items.push({ label, text: reviewPayloadText(out), muted: false });
    else items.push({
      label,
      text: executedIds.has(src.id) ? 'ran, but produced no output to show' : 'not yet run (it executes after this pause)',
      muted: true,
    });
  }
  return items;
}

function renderHumanReview(node, ctx = {}) {
  const body = document.getElementById('review-body');
  const actionsEl = document.getElementById('review-actions');
  if (!body || !actionsEl) return;
  const put = (cls, text, tag = 'div') => {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    return el;
  };
  body.hidden = false;
  actionsEl.hidden = false;
  body.innerHTML = '';
  actionsEl.innerHTML = '';
  body.append(put('review-title', `Human review: ${node.config.title}`));
  if (node.config.prompt) body.append(put('review-prompt', node.config.prompt));
  const items = reviewInputs(node, ctx);
  if (!items.length) {
    body.append(put('state-note', 'Nothing is wired into this node yet: there is no payload to review.'));
  }
  for (const item of items) {
    const wrap = document.createElement('div');
    wrap.className = 'review-item';
    const src = document.createElement('span');
    src.className = 'review-src';
    src.textContent = item.label;
    const out = document.createElement('pre');
    out.textContent = item.text;
    if (item.muted) out.className = 'review-muted';
    wrap.append(src, out);
    body.append(wrap);
  }
  if (node.config.writes && node.config.writes.length) {
    body.append(put('state-note', `The recorded decision is shown at the pause and written to this node's run output; declared writes: ${node.config.writes.join(', ')}.`));
  }
  const note = document.createElement('input');
  note.id = 'review-note';
  note.className = 'review-note-input';
  note.placeholder = 'Reviewer notes (optional)';
  note.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.isComposing) {
      ev.preventDefault();
      chooseReview('approve', note.value.trim());
    }
  });
  actionsEl.append(note);
  for (const a of (node.config.actions || ['approve']).slice(0, 4)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn sm ${a === 'approve' ? 'primary' : 'ghost'}`;
    b.textContent = a.charAt(0).toUpperCase() + a.slice(1);
    b.addEventListener('click', () => chooseReview(a, note.value.trim()));
    actionsEl.append(b);
  }
}

/* A breakpoint-paused Decider gets a review panel: the recorded decision as
   payload, a label select, and "Override & continue", which re-records the
   decision with overridden: true and re-walks only the remaining steps, so the
   graph continues on the new branch. A reviewer's override supersedes both the
   model's label and its min-confidence gate. */
function renderDeciderReview(node, ctx) {
  const body = document.getElementById('review-body');
  const actionsEl = document.getElementById('review-actions');
  if (!body || !actionsEl) return;
  const put = (cls, text, tag = 'div') => {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    return el;
  };
  body.hidden = false;
  actionsEl.hidden = false;
  body.innerHTML = '';
  actionsEl.innerHTML = '';
  body.append(put('review-title', `Decision review: ${node.config.title}`));
  if (node.config.question) body.append(put('review-prompt', node.config.question));
  const chosen = ctx.plan ? ctx.plan.decisions[node.id] : null;
  const d = chosen && chosen.d ? chosen.d : { ok: false, reason: 'no recorded decision' };
  const shown = {
    source: chosen ? chosen.source : 'none',
    ms: chosen && chosen.ms != null ? chosen.ms : null,
    label: d.ok ? d.label : null,
    confidence: d.ok && typeof d.confidence === 'number' ? Number(d.confidence.toFixed(4)) : d.ok ? d.confidence : null,
    probabilities: d.ok ? (d.probabilities || null) : null,
  };
  if (!d.ok) shown.error = d.reason;
  if (chosen && !chosen.source) shown.mocked = chosen.reason;
  const gate = node.config.minConfidence || 0;
  if (d.ok && gate > 0 && typeof d.confidence === 'number') shown.below_gate = d.confidence < gate;
  const wrap = document.createElement('div');
  wrap.className = 'review-item';
  const src = document.createElement('span');
  src.className = 'review-src';
  src.textContent = 'Recorded decision';
  const out = document.createElement('pre');
  out.textContent = JSON.stringify(shown, null, 2);
  wrap.append(src, out);
  body.append(wrap);
  if (node.config.writes && node.config.writes.length) {
    body.append(put('state-note', `Override re-records ${node.config.writes[0]} and re-routes the steps after this Decider. An overridden decision bypasses the min-confidence gate.`));
  }
  const sel = document.createElement('select');
  sel.id = 'decider-override';
  sel.className = 'review-note-input';
  for (const l of (node.config.labels || []).filter(Boolean)) {
    const o = document.createElement('option');
    o.value = l;
    o.textContent = l;
    if (d.ok && l === d.label) o.selected = true;
    sel.append(o);
  }
  actionsEl.append(sel);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn sm primary';
  btn.textContent = 'Override & continue';
  btn.addEventListener('click', () => chooseDeciderOverride(node, ctx, sel.value));
  actionsEl.append(btn);
}

function chooseDeciderOverride(node, ctx, newLabel) {
  const pending = state.resume;
  if (!pending) return;
  if (ctx.plan) {
    const old = ctx.plan.decisions[node.id] || {};
    ctx.plan.decisions[node.id] = {
      source: old.source || 'mock',
      ms: old.ms != null ? old.ms : null,
      channel: old.channel || 'decision',
      d: {
        ok: true,
        label: newLabel,
        confidence: old.d && old.d.confidence != null ? old.d.confidence : null,
        probabilities: old.d ? (old.d.probabilities || null) : null,
        overridden: true,
      },
    };
    const seen = new Set((ctx.plan.steps || []).slice(0, ctx.idx).map((s) => s.node.id));
    const tailWait = walkPlan(node, ctx.input || state.lastMessage, {
      decisions: ctx.plan.decisions,
      seen,
      incoming: (ctx.plan.steps[idxSafe(ctx)] || {}).edge || null,
    }).then((tail) => {
      if (tail.error || !tail.length) return;
      ctx.plan.steps.splice(ctx.idx + 1, ctx.plan.steps.length - ctx.idx - 1, ...tail.slice(1));
    });
    const prev = old.d && old.d.ok ? old.d.label : null;
    log(`Decision overridden: ${node.config.title}${prev ? ` "${prev}" -> ` : ' -> '}"${newLabel}"`, 'warn');
    pushChat('system', `Decision override (${node.config.title}): ${prev ? `${prev} -> ` : ''}${newLabel}`);
    Promise.resolve(tailWait).then(() => {
      if (state.resume === pending) pending.resolve(true);
    });
    return;
  }
  pending.resolve(true);
}

function idxSafe(ctx) {
  return Math.max(0, Math.min(ctx.idx || 0, (ctx.plan ? ctx.plan.steps.length : 0) - 1));
}

function chooseReview(action, note) {
  const pending = state.resume;
  if (!pending) return;
  const node = pending.node;
  const label = node ? node.config.title : 'human step';
  state.reviewDecisions = state.reviewDecisions || {};
  if (node) state.reviewDecisions[node.id] = { action, note: note || '' };
  log(`Human decision: ${action}${note ? ` — "${note}"` : ''}`, 'ok');
  pushChat('user', `Review (${label}): ${action}${note ? ` - ${note}` : ''}`);
  if (/reject|deny|refuse/.test(action)) {
    log('Rejected: downstream steps will not run in this run.', 'warn');
    toast('Run ended: reviewer rejected');
    cancelRun(true);
    return;
  }
  pending.resolve(true);
}

function pauseRun(node, ctx = {}) {
  const bar = document.getElementById('pause-bar');
  const txt = document.getElementById('pause-text');
  setNodeStatus(node.id, 'paused');
  openConsole();
  if (node.type === 'human') {
    renderHumanReview(node, ctx);
    if (txt) txt.textContent = `Human review required: "${node.config.title}"`;
  } else if (node.type === 'decider') {
    renderDeciderReview(node, ctx);
    if (txt) txt.textContent = `Decision review: "${node.config.title}" (breakpoint)`;
  } else {
    toggleReview(false);
    if (txt) txt.textContent = `Breakpoint before "${node.config.title}"`;
  }
  if (bar) bar.hidden = false;
  const pauseLine = node.type === 'human'
    ? `Paused for human review: ${node.config.title}`
    : node.type === 'decider'
      ? `Paused for decision review: ${node.config.title} (breakpoint)`
      : `Paused before ${node.config.title} (breakpoint)`;
  log(pauseLine, 'warn');
  pushChat('system', pauseLine);
  if (node.type === 'human') {
    const items = reviewInputs(node, ctx);
    const first = items.find((i) => !i.muted && i.label !== 'Run input') || items.find((i) => !i.muted) || null;
    if (first) pushChat('system', `To review (${first.label}): ${String(first.text).slice(0, 140)}`);
  }
  return new Promise((resolve) => {
    const pending = {
      node,
      nodeId: node.id,
      resolve: (ok) => {
        if (state.resume !== pending) return;
        state.resume = null;
        hidePause();
        setNodeStatus(node.id, 'idle');
        resolve(ok);
      },
    };
    state.resume = pending;
  });
}

function continueRun() {
  const pending = state.resume;
  if (!pending) return;
  log('Continued from pause', 'ok');
  pending.resolve(true);
}

/* A decider that could not reach the bridge says why in decision.reason;
   surface that once per fallback so a run never silently rides the table. */
function noteDeciderFallback(node, decision, pushToChat) {
  if (!node || !decision || decision.source !== 'mock' || !decision.reason) return;
  log(`decider "${node.config.title}" fell back to the keyword table: ${decision.reason}`, 'warn');
  if (pushToChat) pushChat('system', `decider "${node.config.title}" fell back: ${decision.reason}`);
}

async function executePlan(plan, opts = {}) {
  state.running = true;
  state.runId += 1;
  const runId = state.runId;
  state.nodeStatus = {};
  state.edgeStatus = {};
  state.nodeOutput = {};
  renderAll();
  setRunButton(true);
  consoleDotEl.classList.add('live');
  const t0 = performance.now();
  const speed = opts.speed || 650;
  log(`Run started: ${plan.steps.length} nodes`, 'head');

  for (const [idx, step] of plan.steps.entries()) {
    if (runId !== state.runId) return { cancelled: true };
    const node = step.node;
    if (state.breakpoints.has(node.id) || node.type === 'human') {
      const ok = await pauseRun(node, { plan, steps: plan.steps, idx, input: opts.input });
      if (!ok || runId !== state.runId) return { cancelled: true };
    }
    if (step.edge) {
      state.edgeStatus[step.edge.id] = 'active';
      renderEdges();
    }
    setNodeStatus(node.id, 'running');
    log(`> ${node.config.title} (${NODE_TYPES[node.type].label})`);
    if (step.route) {
      const why = {
        gate: ' (min-confidence gate - else branch)',
        unparsable: ' (decision unparsable - else branch)',
        unmatched: ' (no matching route - else branch)',
        keyword: ' (keyword router)',
      }[step.routeBy] || '';
      log(`  branch "${step.route.label}": ${step.route.expr}${why}`, 'route');
    }
    await sleep(speed);
    if (runId !== state.runId) return { cancelled: true };

    const out = mockOutput(node, { input: opts.input, decisions: plan.decisions || {} });
    state.nodeOutput[node.id] = out;
    setNodeStatus(node.id, 'done');
    log(`  ${outputLine(out)}`, 'output');
    noteDeciderFallback(node, (plan.decisions || {})[node.id], !opts.chat);
    if (step.edge) {
      state.edgeStatus[step.edge.id] = 'done';
      renderEdges();
    }
    if (state.selection.kind === 'node' && state.selection.id === node.id) renderInspector();
  }

  const secs = Math.max(0.1, (performance.now() - t0) / 1000);
  log(`Run complete in ${secs.toFixed(1)}s: ${plan.steps.length} nodes executed`, 'ok');
  return { cancelled: false, plan, secs };
}

async function runGraph() {
  if (state.running) { cancelRun(); return; }
  openConsole();
  const plan = await planRun(state.lastMessage);
  if (plan.error) {
    log(plan.error, 'error');
    toast(plan.error, true);
    return;
  }
  const res = await executePlan(plan, { input: state.lastMessage, speed: 620 });
  finishRun();
  if (res.cancelled) return;
  toast('Run complete');
}

async function runNodeTest(node) {
  if (state.running) { toast('Wait for the current run to finish', true); return; }
  openConsole();
  log(`Test run: ${node.config.title} (isolated, upstream not executed)`, 'head');
  setSelection('node', node.id);
  setNodeStatus(node.id, 'running');
  await sleep(480);
  const decisions = {};
  if (node.type === 'decider') {
    decisions[node.id] = await decideForNode(node, state.lastMessage);
  } else if (node.type === 'router') {
    const fed = state.edges.filter((e) => e.kind !== 'resource' && e.to === node.id)
      .map((e) => nodeById(e.from)).find((n) => n && n.type === 'decider');
    if (fed) decisions[fed.id] = await decideForNode(fed, state.lastMessage);
  }
  for (const [id, dec] of Object.entries(decisions)) noteDeciderFallback(nodeById(id), dec, false);
  const out = mockOutput(node, { input: state.lastMessage, decisions });
  state.nodeOutput[node.id] = out;
  setNodeStatus(node.id, 'done');
  log(`  ${outputLine(out)}`, 'output');
  if (state.selection.kind === 'node' && state.selection.id === node.id) renderInspector();
  toast(`${node.config.title}: done`);
}

/* ---------------- chat ---------------- */
function pushChat(kind, text) {
  state.chat.push({ kind, text, t: Date.now() });
  if (state.chat.length > 120) state.chat.shift();
  renderChat();
}

function renderChat() {
  const log = document.getElementById('chat-log');
  if (!log) return;
  if (!state.chat.length) {
    log.innerHTML = '    <div class="chat-empty">Send a message. Decider nodes classify through the local System-One bridge when the pinned model is installed; the keyword table steps in when it is not.<br>The execution log records every step.</div>';
    return;
  }
  log.innerHTML = state.chat.map((m) => `<div class="chat-msg ${m.kind}">${esc(m.text)}</div>`).join('');
  log.scrollTop = log.scrollHeight;
}

async function sendChat() {
  if (state.running) { toast('A run is in progress', true); return; }
  const inputEl = document.getElementById('chat-input');
  const input = inputEl ? inputEl.value.trim() : '';
  if (!input) return;
  inputEl.value = '';
  state.lastMessage = input;
  switchConsoleTab('chat');
  pushChat('user', input);
  const plan = await planRun(input);
  if (plan.error) { pushChat('system', plan.error); return; }
  pushChat('trace', `run: ${plan.steps.map((s) => s.node.config.title).join(' -> ')}`);
  const dec = Object.values(plan.decisions || {})[0];
  if (dec) {
    pushChat('trace', `decider: ${dec.source === 'systemone' ? `systemone (${dec.ms} ms)` : `keyword table (${dec.reason})`}`);
  }
  openConsole();
  const res = await executePlan(plan, { input, chat: true, speed: 420 });
  finishRun();
  if (res.cancelled) { pushChat('system', 'Run stopped.'); return; }
  const last = [...plan.steps].reverse().map((s) => state.nodeOutput[s.node.id]).find((o) => o && o.text);
  pushChat('assistant', (last && last.text) || chatReply(input));
}

function switchConsoleTab(tab) {
  state.consoleTab = tab === 'chat' ? 'chat' : 'log';
  const logBody = consoleBodyEl;
  const chatBody = document.getElementById('chat-body');
  document.querySelectorAll('.console-tab').forEach((b) => b.classList.toggle('active', b.dataset.ctab === state.consoleTab));
  if (logBody) logBody.hidden = state.consoleTab !== 'log';
  if (chatBody) chatBody.hidden = state.consoleTab !== 'chat';
  if (state.consoleTab === 'chat') renderChat();
}

/* ============================================================
   tidy layout
   ============================================================ */
function tidy() {
  const flow = state.edges.filter((e) => e.kind !== 'resource');
  const byId = new Map(state.nodes.map((n) => [n.id, n]));
  const indeg = new Map(state.nodes.map((n) => [n.id, 0]));
  const adj = new Map(state.nodes.map((n) => [n.id, []]));

  for (const e of flow) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue;
    adj.get(e.from).push(e.to);
    indeg.set(e.to, (indeg.get(e.to) || 0) + 1);
  }

  const layer = new Map(state.nodes.map((n) => [n.id, 0]));
  const remaining = new Map(indeg);
  const queue = state.nodes.filter((n) => (remaining.get(n.id) || 0) === 0).map((n) => n.id);
  const seen = new Set();
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const next of adj.get(id)) {
      layer.set(next, Math.max(layer.get(next) || 0, (layer.get(id) || 0) + 1));
      remaining.set(next, (remaining.get(next) || 0) - 1);
      if (remaining.get(next) === 0) queue.push(next);
    }
  }

  const placed = state.nodes.filter((n) => n.type !== 'tool' && n.type !== 'memory');
  const groups = new Map();
  for (const n of placed) {
    const l = layer.get(n.id) || 0;
    if (!groups.has(l)) groups.set(l, []);
    groups.get(l).push(n);
  }
  for (const [l, list] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    list.sort((a, b) => a.y - b.y);
    const m = list.length;
    list.forEach((n, i) => {
      n.x = 60 + l * 300;
      n.y = Math.round(340 + (i - (m - 1) / 2) * 170 - 60);
    });
  }

  for (const n of state.nodes) {
    if (n.type !== 'tool' && n.type !== 'memory') continue;
    const link = state.edges.find((e) => e.kind === 'resource' && !isTemplateBinding(e) && (e.from === n.id || e.to === n.id));
    const anchor = link ? byId.get(link.from === n.id ? link.to : link.from) : null;
    if (anchor) {
      n.x = Math.round(anchor.x);
      n.y = Math.round(anchor.y + 200);
    } else {
      n.x = 60;
      n.y = 760;
    }
  }

  renderAll();
  requestAnimationFrame(fitView);
  saveStateSoon();
  log('Graph tidied');
  toast('Graph tidied');
}

/* ============================================================
   export / import / persistence
   ============================================================ */
function graphJson() {
  return snapshotJson(currentSnapshot());
}

function ident(raw, fallback = 'node') {
  let s = String(raw || '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  if (!s) s = fallback;
  if (/^[0-9]/.test(s)) s = `n_${s}`;
  return s;
}

function simpleCond(expr) {
  const s = String(expr || '').trim();
  if (!s) return null;
  if (s === 'True' || s === 'true') return 'always';
  const m = s.match(/^([A-Za-z_]\w*)\s*==\s*['"]([^'"]*)['"]$/);
  return m ? { key: m[1], value: m[2] } : null;
}

function toPython() {
  const lines = [];
  const nodes = state.nodes;
  const flow = state.edges.filter((e) => e.kind !== 'resource');
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const routers = nodes.filter((n) => n.type === 'router');

  const used = new Set();
  const fn = new Map();
  for (const n of nodes) {
    const base = ident(n.config.title || n.type, n.type);
    let cand = base;
    let i = 2;
    while (used.has(cand)) cand = `${base}_${i++}`;
    used.add(cand);
    fn.set(n.id, cand);
  }

  const merged = new Map();
  for (const r of routers) {
    const incoming = flow.filter((e) => e.to === r.id);
    if (incoming.length === 1) merged.set(r.id, incoming[0].from);
  }

  const startNode = nodes.find((n) => n.type === 'start');
  const inputFields = String(startNode?.config?.inputs || '')
    .split(',').map((s) => s.trim()).filter(Boolean)
    .map((s) => ident(s, 'field'));

  const pyType = {
    str: 'str', int: 'int', float: 'float', bool: 'bool',
    list: 'list[Any]', dict: 'dict[str, Any]', any: 'Any', messages: 'Annotated[list[Any], add_messages]',
  };
  let needOperator = false;
  const stateFields = [];
  const stateKeys = new Set();
  for (const ch of state.schema || []) {
    const key = ident(ch.key, 'field');
    if (!ch.key || stateKeys.has(key)) continue;
    stateKeys.add(key);
    let type = pyType[ch.type] || 'Any';
    if (ch.reducer === 'add' && ch.type !== 'messages') {
      type = `Annotated[${type}, operator.add]`;
      needOperator = true;
    }
    if (ch.reducer === 'add_messages' && ch.type !== 'messages') type = 'Annotated[list[Any], add_messages]';
    stateFields.push(`    ${key}: ${type}`);
  }
  if (!stateKeys.has('messages')) {
    stateKeys.add('messages');
    stateFields.unshift('    messages: Annotated[list[Any], add_messages]');
  }
  for (const key of inputFields) {
    if (stateKeys.has(key)) continue;
    stateKeys.add(key);
    stateFields.push(`    ${key}: Any`);
  }

  lines.push(`"""${state.name}: generated by Agent Graph Studio.`);
  lines.push('');
  lines.push('Shape only. Node bodies raise NotImplementedError on purpose: wire your models,');
  lines.push('tools and prompts into each function, then keep the builder block as generated.');
  lines.push('"""');
  lines.push('');
  if (needOperator) lines.push('import operator');
  lines.push('from typing import Annotated, Any, TypedDict');
  lines.push('from langgraph.graph import StateGraph, START, END');
  lines.push('from langgraph.graph.message import add_messages');
  if (nodes.some((n) => n.type === 'memory')) lines.push('from langgraph.checkpoint.memory import MemorySaver');
  lines.push('');
  lines.push('');
  lines.push('class AgentState(TypedDict, total=False):');
  lines.push(...stateFields);
  lines.push('');
  lines.push('');
  lines.push('# ' + '-'.repeat(20) + ' nodes ' + '-'.repeat(20));

  for (const n of nodes) {
    if (['router', 'memory', 'subgraph', 'tool'].includes(n.type)) continue;
    const c = n.config;
    const fname = fn.get(n.id);
    lines.push('');
    lines.push(`def ${fname}(state: AgentState) -> dict:`);
    lines.push(`    # ${NODE_TYPES[n.type].label}: ${c.title}`);
    if (n.type === 'llm') {
      lines.push(`    # model=${c.model} temperature=${c.temperature} max_tokens=${c.maxTokens}`);
      String(c.system || '').split('\n').forEach((l) => lines.push(`    # system: ${l}`));
    } else if (n.type === 'decider') {
      lines.push(`    # model=${c.model} (Ollama System One, POST /v1/systemone)`);
      lines.push(`    # question: ${c.question}`);
      lines.push(`    # labels: ${(c.labels || []).join(' | ')} | min_confidence=${c.minConfidence || 0}`);
      const docs = Object.entries(c.labelDocs || {});
      if (docs.length) {
        lines.push(`    # label descriptions: ${docs.map(([k, v]) => `${k} = ${v}`).join(' ; ')}`);
      }
      lines.push('    # validate: answers[writes[0]].choice must be one of the labels (case-insensitive)');
      lines.push('    # and confidence a finite number; on parse failure write error=... and route to the else branch.');
    } else if (n.type === 'agent') {
      lines.push(`    # model=${c.model} tools=${(c.tools || []).join(', ') || 'none'} max_iterations=${c.maxIterations}`);
      if (c.agentId) {
        lines.push(`    # agent definition: components/agents/${c.agentId}.json`);
        if (c.roleOverride) lines.push(`    # override role: ${c.roleOverride}`);
        const sysOverride = String(c.systemOverride || '');
        if (sysOverride) sysOverride.split('\n').forEach((l) => lines.push(`    # override system: ${l}`));
      }
    } else if (n.type === 'file') {
      lines.push(`    # path=${c.path}`);
      const bound = templateBindingsFor(n.id).map((e) => e.from);
      if (bound.length) lines.push(`    # bound output templates: ${bound.join(', ')}`);
      lines.push('    # read the file if present, then write the updated contents back to the same path');
    } else if (n.type === 'tool') {
      lines.push(`    # tool=${c.tool} timeout=${c.timeout}s`);
    } else if (n.type === 'human') {
      lines.push(`    # interrupt for human review: ${c.prompt}`);
      lines.push(`    # allowed actions: ${(c.actions || []).join(', ')}`);
    } else if (n.type === 'start') {
      lines.push(`    # entry fields: ${(c.inputs || '').split(',').map((s) => s.trim()).filter(Boolean).join(', ') || 'none'}`);
    } else if (n.type === 'end') {
      lines.push(`    # terminal output: ${c.output}`);
    }
    if (n.type === 'start' || n.type === 'end') {
      lines.push('    return {}');
    } else {
      const writes = (c.writes || []).filter(Boolean);
      if (writes.length) lines.push(`    # expected update: {${writes.map((w) => `${JSON.stringify(w)}: ...`).join(', ')}}`);
      lines.push(`    raise NotImplementedError("TODO: implement ${c.title.replace(/"/g, "'")}")`);
    }
  }

  for (const r of routers) {
    const fname = fn.get(r.id);
    lines.push('');
    lines.push(`def route_${fname}(state: AgentState) -> str:`);
    lines.push('    # Route conditions are kept as comments so you can translate them exactly.');
    const routes = r.config.routes || [];
    for (const route of routes) {
      lines.push(`    # ${route.label}: ${route.expr}`);
      const cond = simpleCond(route.expr);
      if (cond && cond !== 'always') {
        lines.push(`    if state.get(${JSON.stringify(cond.key)}) == ${JSON.stringify(cond.value)}:`);
        lines.push(`        return ${JSON.stringify(route.label)}`);
      }
    }
    const fallback = routes.find((x) => simpleCond(x.expr) === 'always') || routes[routes.length - 1];
    lines.push(`    return ${JSON.stringify(fallback ? fallback.label : 'END')}`);
  }

  lines.push('');
  lines.push('');
  lines.push('# ' + '-'.repeat(18) + ' wiring ' + '-'.repeat(18));
  lines.push('builder = StateGraph(AgentState)');
  for (const n of nodes) {
    if (n.type === 'memory' || n.type === 'tool') continue;
    if (n.type === 'subgraph') {
      const g = ident(n.config.graph || 'subgraph', 'subgraph');
      lines.push(`# import the compiled subgraph yourself: from your_module import ${g}`);
      lines.push(`builder.add_node(${JSON.stringify(fn.get(n.id))}, ${g})`);
      continue;
    }
    if (n.type === 'router' && merged.has(n.id)) continue;
    if (n.type === 'router') {
      lines.push(`builder.add_node(${JSON.stringify(fn.get(n.id))}, lambda state: {})  # router pass-through`);
      continue;
    }
    lines.push(`builder.add_node(${JSON.stringify(fn.get(n.id))}, ${fn.get(n.id)})`);
  }
  if (startNode) lines.push(`builder.add_edge(START, ${JSON.stringify(fn.get(startNode.id))})`);
  for (const e of flow) {
    if (merged.get(e.to) === e.from) continue;
    if (merged.has(e.from)) continue;
    lines.push(`builder.add_edge(${JSON.stringify(fn.get(e.from))}, ${JSON.stringify(fn.get(e.to))})`);
  }
  for (const r of routers) {
    const source = merged.has(r.id) ? fn.get(merged.get(r.id)) : fn.get(r.id);
    const mapping = [];
    for (const route of r.config.routes || []) {
      const e = flow.find((x) => x.from === r.id && x.fromPort === route.id);
      if (e) mapping.push(`${JSON.stringify(route.label)}: ${JSON.stringify(fn.get(e.to))}`);
    }
    if (!mapping.length) continue;
    lines.push('builder.add_conditional_edges(');
    lines.push(`    ${JSON.stringify(source)},`);
    lines.push(`    route_${fn.get(r.id)},`);
    lines.push(`    {${mapping.join(', ')}},`);
    lines.push(')');
  }

  const humans = nodes.filter((n) => n.type === 'human');
  const mem = nodes.find((n) => n.type === 'memory');
  lines.push('');
  lines.push('# ' + '-'.repeat(16) + ' compile ' + '-'.repeat(16));
  if (mem) lines.push(`memory = MemorySaver()  # configured backend: ${mem.config.backend}, thread: ${mem.config.threadId}`);
  const args = [];
  if (mem) args.push('checkpointer=memory');
  if (humans.length) args.push(`interrupt_before=[${humans.map((h) => JSON.stringify(fn.get(h.id))).join(', ')}]`);
  lines.push(args.length ? `graph = builder.compile(${args.join(', ')})` : 'graph = builder.compile()');
  lines.push('');
  return lines.join('\n');
}

/* ---------------- persistence ---------------- */
let saveTimer = 0;
function saveStateSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveState, 350);
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      name: state.name,
      schema: state.schema,
      breakpoints: [...state.breakpoints],
      nodes: state.nodes,
      edges: state.edges,
    }));
  } catch { /* file:// or private mode: autosave is best-effort */ }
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

/* ---------------- saved agents (library) ---------------- */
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
    toast('Could not write the saved-agents library (storage error)', true);
  }
}

function currentSnapshot() {
  return {
    name: state.name,
    schema: state.schema,
    breakpoints: [...state.breakpoints],
    nodes: state.nodes,
    edges: state.edges,
  };
}

function snapshotJson(s) {
  return JSON.stringify({
    meta: { app: 'agent-graph-studio', version: 2, exported: new Date().toISOString() },
    name: s.name,
    schema: s.schema,
    breakpoints: [...(s.breakpoints || [])],
    nodes: s.nodes,
    edges: s.edges,
  }, null, 2);
}

function saveToLibrary() {
  const name = String(state.name || '').trim() || 'Untitled graph';
  if (state.running) {
    toast('Stop the running graph before saving it', true);
    return;
  }
  const entries = libraryAll();
  const idx = entries.findIndex((e) => String((e.snapshot && e.snapshot.name) || '').trim() === name);
  if (idx >= 0) {
    if (!confirm(`"${name}" is already in saved agents. Replace it?`)) return;
    entries[idx] = { id: entries[idx].id, name, savedAt: Date.now(), snapshot: currentSnapshot() };
    log(`Library updated: "${name}"`, 'ok');
    toast(`Updated "${name}" in saved agents`);
  } else {
    entries.unshift({ id: uid('lib'), name, savedAt: Date.now(), snapshot: currentSnapshot() });
    log(`Library saved: "${name}" (${state.nodes.length} nodes)`, 'ok');
    toast(`Saved "${name}" to saved agents`);
  }
  libraryWrite(entries);
  renderLibrary();
  refreshSubgraphSection();
}

function openLibraryGraph(id) {
  const entry = libraryAll().find((e) => e.id === id);
  if (!entry || !entry.snapshot) return;
  if (state.running) {
    toast('Stop the running graph first', true);
    return;
  }
  if (!confirm(`Open "${entry.name}" from saved agents? This replaces the graph on the canvas.`)) return;
  const graph = normalizeGraph(entry.snapshot);
  if (!graph) {
    toast('This saved snapshot could not be normalized', true);
    return;
  }
  graph.remaps.forEach((r) => log(`Model remap: "${r.from}" -> "${r.to}"`, 'warn'));
  applyGraph(graph);
  closeLibrary();
  log(`Opened "${graph.name}" from saved agents (${graph.nodes.length} nodes)`, 'ok');
  toast(`Opened "${graph.name}"`);
}

function downloadFromLibrary(id) {
  const entry = libraryAll().find((e) => e.id === id);
  if (!entry || !entry.snapshot) return;
  download(`${entry.snapshot.name || 'graph'}.json`, snapshotJson(entry.snapshot), 'application/json');
  log(`Downloaded "${entry.snapshot.name}" from saved agents`, 'ok');
}

function deleteFromLibrary(id) {
  const entry = libraryAll().find((e) => e.id === id);
  if (!entry) return;
  if (!confirm(`Delete "${entry.name}" from saved agents? (A downloaded file of it on disk is untouched.)`)) return;
  libraryWrite(libraryAll().filter((e) => e.id !== id));
  log(`Library deleted: "${entry.name}"`, 'info');
  renderLibrary();
  refreshSubgraphSection();
}

function libraryAge(ts) {
  const mins = Math.round((Date.now() - ts) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} h ago`;
  return new Date(ts).toISOString().slice(0, 10);
}

function renderLibrary() {
  const list = document.getElementById('library-list');
  if (!list) return;
  const entries = libraryAll().slice().sort((a, b) => b.savedAt - a.savedAt);
  if (!entries.length) {
    list.innerHTML = '<p class="library-empty">No saved agents yet. "Save current agent" keeps a named snapshot in this browser; the per-row Download button keeps the durable file copy.</p>';
    return;
  }
  list.innerHTML = entries.map((e) => {
    const snap = e.snapshot || {};
    return `
    <div class="library-row">
      <div class="library-info">
        <b>${esc(snap.name || e.name || 'Untitled graph')}</b>
        <span class="library-meta">${Array.isArray(snap.nodes) ? snap.nodes.length : 0} nodes &middot; ${Array.isArray(snap.edges) ? snap.edges.length : 0} edges &middot; saved ${libraryAge(e.savedAt)}</span>
      </div>
      <div class="library-actions">
        <button class="btn tiny ghost" data-lib-open="${esc(e.id)}">Open</button>
        <button class="btn tiny ghost" data-lib-download="${esc(e.id)}">Download</button>
        <button class="btn tiny danger" data-lib-delete="${esc(e.id)}">Delete</button>
      </div>
    </div>`;
  }).join('');
}

function openLibrary() {
  renderLibrary();
  document.getElementById('library-modal').hidden = false;
}

function closeLibrary() {
  document.getElementById('library-modal').hidden = true;
}

/* ---------------- run trails (read-only research evidence) ---------------- */

let trailsCurrent = null; // { graph, files } — the listing behind the open view
const TRAILS_LIST_STYLE = 'display:flex;flex-direction:column;gap:8px;max-height:52vh;overflow-y:auto;padding:2px 0;';
/* Missing or unknowable evidence renders as the word unknown — never a
   blank-looking zero, never an invented value. */
const trailsWord = (v) => (v === undefined || v === null || v === '' ? 'unknown' : String(v));

function trailsStatusWord(stamp) {
  if (!stamp || typeof stamp !== 'object') return 'unknown';
  if (stamp.awaiting_review === true) return 'WAITING';
  if (stamp.finished === true) return 'OK';
  if (stamp.finished === false) return 'FAILED';
  return 'unknown';
}

function trailsStampMeta(row) {
  const s = row && row.stamp && typeof row.stamp === 'object' ? row.stamp : null;
  return `${trailsStatusWord(s)} &middot; wall_ms ${esc(trailsWord(s ? s.wall_ms : undefined))} &middot; trace_calls ${esc(trailsWord(s ? s.trace_calls : undefined))}`;
}

function trailsBackBar(backAttr, backLabel, rightText) {
  const right = rightText ? `<span class="muted small">${esc(rightText)}</span>` : '';
  return `<div style="display:flex;align-items:center;justify-content:space-between;padding:2px 0 4px"><button class="btn tiny ghost" ${backAttr}>&larr; ${esc(backLabel)}</button>${right}</div>`;
}

function openTrails() {
  document.getElementById('trails-modal').hidden = false;
  trailsShowGraphs();
}

function closeTrails() {
  document.getElementById('trails-modal').hidden = true;
}

async function trailsShowGraphs() {
  trailsCurrent = null;
  const body = document.getElementById('trails-body');
  if (!body) return;
  if (location.protocol === 'file:') {
    body.innerHTML = '<p class="library-empty">Run evidence is served next to serve.py — open the studio from http://127.0.0.1:8770/ to browse trails.</p>';
    return;
  }
  body.innerHTML = '<p class="library-empty">Loading run trails…</p>';
  try {
    const res = await fetch('/agents/runs', { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    trailsRenderGraphs(Array.isArray(data.graphs) ? data.graphs : []);
  } catch (err) {
    body.innerHTML = `<p class="library-empty">Could not load run trails (${esc(err.message)}). The panel reads /agents/runs from python3 serve.py only.</p>`;
  }
}

function trailsRenderGraphs(graphs) {
  const body = document.getElementById('trails-body');
  if (!body) return;
  if (!graphs.length) {
    body.innerHTML = '<p class="library-empty">No run graphs yet. Cadence stamps and per-call traces land in the runs root (AGENTS_RUNS_DIR on serve.py\'s side), one directory per graph.</p>';
    return;
  }
  const rows = graphs.map((g) => `
    <div class="library-row" data-trails-graph="${esc(trailsWord(g.graph))}" style="cursor:pointer">
      <div class="library-info">
        <b>${esc(trailsWord(g.graph))}</b>
        <span class="library-meta">${trailsWord(g.runs)} runs &middot; last: ${esc(trailsWord(g.last))}</span>
      </div>
    </div>`).join('');
  body.innerHTML = `<div style="${TRAILS_LIST_STYLE}">${rows}</div>`;
}

async function trailsShowGraph(graph) {
  trailsCurrent = { graph, files: [] };
  const body = document.getElementById('trails-body');
  if (!body) return;
  body.innerHTML = '<p class="library-empty">Loading runs…</p>';
  try {
    const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}`, { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const files = Array.isArray(data.files) ? data.files : [];
    // Each stamp is fetched so its row can show wall_ms, the result word and
    // trace_calls; a stamp that vanished or fails keeps the word unknown.
    const rows = await Promise.all(files.map(async (row) => {
      if (row.kind !== 'stamp') return { ...row };
      try {
        const sres = await fetch(`/agents/runs/${encodeURIComponent(graph)}/${encodeURIComponent(String(row.name))}`, { cache: 'no-store' });
        if (sres.ok) return { ...row, stamp: await sres.json() };
      } catch { /* stamp fields stay unknown */ }
      return { ...row };
    }));
    trailsRenderFiles(graph, rows);
  } catch (err) {
    body.innerHTML = `<p class="library-empty">Could not load the runs of "${esc(graph)}" (${esc(err.message)}).</p>`;
  }
}

function trailsRenderFiles(graph, files) {
  trailsCurrent = { graph, files };
  const body = document.getElementById('trails-body');
  if (!body) return;
  const head = trailsBackBar('data-trails-back-graphs', 'All graphs', graph);
  const rows = files.map((f) => {
    const meta = f.kind === 'stamp'
      ? trailsStampMeta(f)
      : `${esc(trailsWord(f.kind))} &middot; ${esc(trailsWord(f.size))} bytes`;
    const attrs = f.kind === 'stamp'
      ? `data-trails-run="${esc(trailsWord(f.name))}" data-trails-graph="${esc(graph)}" style="cursor:pointer"`
      : f.kind === 'aborted'
        ? `data-trails-aborted="${esc(trailsWord(f.name))}" data-trails-graph="${esc(graph)}" style="cursor:pointer"`
        : f.kind === 'trace'
          // a killed run carries a trace but no stamp: the trace row is the
          // only door into that run's evidence
          ? `data-trails-trace="${esc(trailsWord(f.name))}" data-trails-graph="${esc(graph)}" style="cursor:pointer"`
          : '';
    return `
      <div class="library-row" ${attrs}>
        <div class="library-info">
          <b>${esc(trailsWord(f.name))}</b>
          <span class="library-meta">${esc(trailsWord(f.mtime))} &middot; ${meta}</span>
        </div>
      </div>`;
  }).join('');
  body.innerHTML = head + `<div style="${TRAILS_LIST_STYLE}">${rows || '<p class="library-empty">No run files in this graph yet.</p>'}</div>`;
}

async function trailsShowRun(graph, name) {
  const body = document.getElementById('trails-body');
  if (!body) return;
  const row = (trailsCurrent && trailsCurrent.graph === graph && Array.isArray(trailsCurrent.files))
    ? trailsCurrent.files.find((f) => f.name === name) : null;
  // The stamp carries the trace's real file name (the trace is named for the
  // run's start, the stamp is written at the run's end, so the names differ);
  // trust the stamp and only fall back to the name mapping (pre-trace runs).
  const traceName = (row && row.stamp && typeof row.stamp.trace === 'string' && row.stamp.trace)
    ? row.stamp.trace
    : String(name).replace(/\.json$/, '.trace.jsonl');
  const head = trailsBackBar('data-trails-back-files', 'Back to runs', graph) + `
    <div class="library-row">
      <div class="library-info">
        <b>${esc(trailsWord(name))}</b>
        <span class="library-meta">${trailsStampMeta(row || {})}</span>
        <span class="library-meta">trace file: ${esc(traceName)}</span>
      </div>
    </div>`;
  body.innerHTML = head + '<p class="library-empty">Loading trace…</p>';
  let out;
  try {
    const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}/${encodeURIComponent(traceName)}`, { cache: 'no-store' });
    if (res.status === 404) {
      out = '<p class="library-empty">No trace file for this run — pre-trace runs carry a stamp only.</p>';
    } else if (!res.ok) {
      out = `<p class="library-empty">Trace unavailable (HTTP ${esc(String(res.status))}).</p>`;
    } else {
      out = trailsTraceCards(await res.text());
    }
  } catch (err) {
    out = `<p class="library-empty">Could not load the trace (${esc(err.message)}).</p>`;
  }
  body.innerHTML = head + out;
}

function trailsTraceCards(text) {
  const cards = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) throw new Error('not a record');
      cards.push(`
        <div class="library-row">
          <div class="library-info">
            <b>#${esc(trailsWord(rec.seq))} ${esc(trailsWord(rec.kind))}</b>
            <span class="library-meta">model ${esc(trailsWord(rec.model))} &middot; wall_ms ${esc(trailsWord(rec.wall_ms))} &middot; outcome ${esc(trailsWord(rec.outcome))}</span>
            <span class="library-meta">detail ${esc(trailsWord(rec.detail))}</span>
          </div>
        </div>`);
    } catch {
      cards.push(`<div class="library-row"><div class="library-info"><b>unparsed line</b><span class="library-meta">${esc(line)}</span></div></div>`);
    }
  }
  return cards.length
    ? `<div style="${TRAILS_LIST_STYLE}">${cards.join('')}</div>`
    : '<p class="library-empty">The trace file exists but holds no records.</p>';
}

async function trailsShowTrace(graph, name) {
  const body = document.getElementById('trails-body');
  if (!body) return;
  const head = trailsBackBar('data-trails-back-files', 'Back to runs', graph) + `
    <div class="library-row">
      <div class="library-info">
        <b>${esc(trailsWord(name))}</b>
        <span class="library-meta">per-call trace &mdash; one line per model call</span>
      </div>
    </div>`;
  body.innerHTML = head + '<p class="library-empty">Loading trace…</p>';
  let out;
  try {
    const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}/${encodeURIComponent(String(name))}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    out = trailsTraceCards(await res.text());
  } catch (err) {
    out = `<p class="library-empty">Could not load the trace (${esc(err.message)}).</p>`;
  }
  body.innerHTML = head + out;
}

async function trailsShowAborted(graph, name) {
  const body = document.getElementById('trails-body');
  if (!body) return;
  const head = trailsBackBar('data-trails-back-files', 'Back to runs', graph) + `
    <div class="library-row">
      <div class="library-info">
        <b>${esc(trailsWord(name))}</b>
        <span class="library-meta">aborted record — one line per kill</span>
      </div>
    </div>`;
  body.innerHTML = head + '<p class="library-empty">Loading…</p>';
  let out;
  try {
    const res = await fetch(`/agents/runs/${encodeURIComponent(graph)}/${encodeURIComponent(String(name))}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    out = lines.length
      ? `<div style="${TRAILS_LIST_STYLE}">${lines.map((l) => `<div class="library-row"><div class="library-info"><span class="library-meta">${esc(l)}</span></div></div>`).join('')}</div>`
      : '<p class="library-empty">The aborted record is empty.</p>';
  } catch (err) {
    out = `<p class="library-empty">Could not load the aborted record (${esc(err.message)}).</p>`;
  }
  body.innerHTML = head + out;
}

function normalizeGraph(data) {
  if (!data || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) return null;
  const remaps = [];
  const nodes = [];
  const ids = new Set();
  for (const raw of data.nodes) {
    if (!raw || !NODE_TYPES[raw.type] || ids.has(String(raw.id))) continue;
    const id = String(raw.id || uid(raw.type));
    ids.add(id);
    const config = { ...defaultConfig(raw.type), ...(raw.config || {}) };
    if (raw.type === 'llm' || raw.type === 'agent') migrateNodeModel(raw.type, config, remaps);
    if (raw.type === 'router') {
      config.routes = (Array.isArray(config.routes) ? config.routes : [])
        .filter((r) => r && r.id)
        .map((r) => ({ id: String(r.id), label: String(r.label ?? 'route'), expr: String(r.expr ?? 'True') }));
    }
    nodes.push({ id, type: raw.type, x: Number(raw.x) || 0, y: Number(raw.y) || 0, config });
  }
  if (!nodes.length) return null;

  const edges = [];
  for (const raw of data.edges) {
    if (!raw || !ids.has(String(raw.to))) continue;
    const fromId = String(raw.from);
    if (!ids.has(fromId)) {
      // Output-template bindings reference a template id, not a canvas node;
      // any other missing endpoint is a broken reference and still drops.
      if (String(raw.kind) !== 'resource' || String(raw.label) !== 'template') continue;
      edges.push({
        id: String(raw.id || uid('e')), from: fromId, to: String(raw.to),
        fromPort: null, kind: 'resource', label: 'template',
      });
      continue;
    }
    const fromPort = raw.fromPort ? String(raw.fromPort) : null;
    if (fromPort) {
      const from = nodes.find((n) => n.id === String(raw.from));
      if (!from || from.type !== 'router' || !from.config.routes.some((r) => r.id === fromPort)) continue;
    }
    edges.push({
      id: String(raw.id || uid('e')),
      from: String(raw.from),
      to: String(raw.to),
      fromPort,
      kind: raw.kind === 'resource' ? 'resource' : 'flow',
      label: raw.label ? String(raw.label) : undefined,
    });
  }
  const schema = [];
  for (const raw of Array.isArray(data.schema) ? data.schema : []) {
    if (!raw || !raw.key) continue;
    const key = ident(raw.key, 'field');
    if (schema.some((c) => c.key === key)) continue;
    schema.push({
      key,
      type: SCHEMA_TYPES.includes(raw.type) ? raw.type : 'any',
      reducer: ['add', 'add_messages'].includes(raw.reducer) ? raw.reducer : null,
    });
  }
  if (!schema.length) schema.push(...clone(DEFAULT_SCHEMA));
  if (!schema.some((c) => c.key === 'messages')) schema.unshift({ key: 'messages', type: 'messages', reducer: 'add_messages' });

  const breakpoints = (Array.isArray(data.breakpoints) ? data.breakpoints : [])
    .map(String).filter((id) => ids.has(id));

  return { name: String(data.name || 'untitled'), nodes, edges, schema, breakpoints, remaps };
}

function applyGraph(graph, doFit = true) {
  if (state.running) cancelRun(true);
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
   console & toasts
   ============================================================ */
function openConsole() {
  consoleEl.classList.remove('collapsed');
}

const consoleToggle = () => consoleEl.classList.toggle('collapsed');

function log(text, level = 'info') {
  const line = document.createElement('div');
  line.className = `log-line ${level}`;
  const time = document.createElement('span');
  time.className = 'log-time';
  const now = new Date();
  time.textContent = now.toTimeString().slice(0, 8);
  const msg = document.createElement('span');
  msg.className = 'log-msg';
  msg.textContent = text;
  line.append(time, msg);
  consoleBodyEl.appendChild(line);
  while (consoleBodyEl.childElementCount > 250) consoleBodyEl.firstElementChild.remove();
  consoleBodyEl.scrollTop = consoleBodyEl.scrollHeight;
  consoleDotEl.classList.add('live');
}

let toastTimer = 0;
function toast(message, isError = false) {
  const el = document.createElement('div');
  el.className = `toast${isError ? ' error' : ''}`;
  el.textContent = message;
  toastWrapEl.appendChild(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.style.transition = 'opacity .2s, transform .2s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(4px)';
    setTimeout(() => el.remove(), 220);
  }, 2400);
}

/* ============================================================
   templates
   ============================================================ */
function templateList() {
  return [
    {
      id: 'support-triage',
      title: 'Support triage',
      desc: 'Classifier routes to a billing or technical agent, drafts a reply, and pauses for human review.',
      meta: '10 nodes · router · human · checkpointer',
      graph: seedGraph,
    },
    {
      id: 'research-brief',
      title: 'Research brief',
      desc: 'A decision model picks quick synthesis or a deep search agent, then the brief is written and checkpointed.',
      meta: '9 nodes · decision model · agent + tool · checkpointer',
      graph: () => {
        const nodes = [
          mkNode('start', 40, 320, 'r_start', { title: 'Start', inputs: 'messages' }),
          mkNode('llm', 280, 320, 'planner', { title: 'Research planner', temperature: 0.2, maxTokens: 256, writes: ['messages', 'plan'] }),
          mkNode('decider', 560, 320, 'r_decide', {
            title: 'Depth', model: 'nimble:latest', minConfidence: 0,
            question: 'Should this turn get a quick synthesis or a deep search?',
            labels: ['quick', 'deep'],
            labelDocs: {
              quick: 'A short synthesis from what is already in the conversation is enough',
              deep: 'Multiple search passes and source reading are worth the latency',
            },
            writes: ['depth', 'confidence'],
          }),
          mkNode('router', 820, 320, 'r_router', {
            title: 'Depth branches',
            routes: [
              { id: 'r_quick', label: 'quick', expr: "depth == 'quick'" },
              { id: 'r_deep', label: 'deep', expr: "depth == 'deep'" },
            ],
          }),
          mkNode('agent', 1100, 160, 'search_agent', { title: 'Search agent', tools: ['web_search', 'http_request'], maxIterations: 6, writes: ['messages', 'research'] }),
          mkNode('tool', 840, 560, 'r_search', { title: 'Web search', tool: 'web_search', timeout: 30, writes: ['tool_result'] }),
          mkNode('llm', 1380, 320, 'synth', { title: 'Synthesize brief', temperature: 0.3, maxTokens: 1200, writes: ['messages'] }),
          mkNode('memory', 1380, 560, 'r_mem', { title: 'Memory saver', backend: 'memory', threadId: 'thread_id' }),
          mkNode('end', 1620, 320, 'r_end', { title: 'End', output: 'messages[-1]' }),
        ];
        const edges = [
          { id: 're1', from: 'r_start', to: 'planner', fromPort: null, kind: 'flow' },
          { id: 're2', from: 'planner', to: 'r_decide', fromPort: null, kind: 'flow' },
          { id: 're3', from: 'r_decide', to: 'r_router', fromPort: null, kind: 'flow' },
          { id: 're4', from: 'r_router', to: 'synth', fromPort: 'r_quick', kind: 'flow' },
          { id: 're5', from: 'r_router', to: 'search_agent', fromPort: 'r_deep', kind: 'flow' },
          { id: 're6', from: 'search_agent', to: 'synth', fromPort: null, kind: 'flow' },
          { id: 're7', from: 'synth', to: 'r_end', fromPort: null, kind: 'flow' },
          { id: 're8', from: 'r_search', to: 'search_agent', fromPort: null, kind: 'resource', label: 'tool' },
          { id: 're9', from: 'synth', to: 'r_mem', fromPort: null, kind: 'resource', label: 'checkpoint' },
        ];
        return {
          name: 'research-brief', nodes, edges,
          schema: [
            { key: 'messages', type: 'messages', reducer: 'add_messages' },
            { key: 'plan', type: 'str', reducer: null },
            { key: 'depth', type: 'str', reducer: null },
            { key: 'confidence', type: 'any', reducer: null },
            { key: 'research', type: 'any', reducer: null },
            { key: 'tool_result', type: 'any', reducer: null },
          ],
        };
      },
    },
    {
      id: 'approval-pipeline',
      title: 'Approval pipeline',
      desc: 'Draft, pause for a reviewer, then approve to finish or revise and loop back through the draft.',
      meta: '6 nodes · human interrupt · conditional loop',
      graph: () => {
        const nodes = [
          mkNode('start', 40, 320, 'a_start', { title: 'Start', inputs: 'messages' }),
          mkNode('agent', 280, 320, 'a_agent', { title: 'Draft agent', tools: ['web_search'], maxIterations: 6, writes: ['messages'] }),
          mkNode('human', 540, 320, 'a_review', { title: 'Reviewer', prompt: 'Approve the draft or send it back for revision.', actions: ['approve', 'revise'], writes: ['review_notes'] }),
          mkNode('router', 800, 320, 'a_router', {
            title: 'Decision',
            routes: [
              { id: 'a_approve', label: 'approve', expr: 'True' },
              { id: 'a_revise', label: 'revise', expr: "decision == 'revise'" },
            ],
          }),
          mkNode('llm', 1060, 320, 'a_revise_node', { title: 'Revise draft', temperature: 0.4, maxTokens: 900, writes: ['messages'] }),
          mkNode('end', 1320, 320, 'a_end', { title: 'End', output: 'messages[-1]' }),
        ];
        const edges = [
          { id: 'ae1', from: 'a_start', to: 'a_agent', fromPort: null, kind: 'flow' },
          { id: 'ae2', from: 'a_agent', to: 'a_review', fromPort: null, kind: 'flow' },
          { id: 'ae3', from: 'a_review', to: 'a_router', fromPort: null, kind: 'flow' },
          { id: 'ae4', from: 'a_router', to: 'a_end', fromPort: 'a_approve', kind: 'flow' },
          { id: 'ae5', from: 'a_router', to: 'a_revise_node', fromPort: 'a_revise', kind: 'flow' },
          { id: 'ae6', from: 'a_revise_node', to: 'a_end', fromPort: null, kind: 'flow' },
        ];
        return {
          name: 'approval-pipeline', nodes, edges,
          schema: [
            { key: 'messages', type: 'messages', reducer: 'add_messages' },
            { key: 'review_notes', type: 'str', reducer: null },
          ],
        };
      },
    },
    {
      id: 'health-triage',
      title: 'Health triage',
      desc: 'Intakes a health question, a decision model sorts urgency, urgent cases go to a clinician, sources are researched, a plain-language answer is drafted and paused for review. Model nodes point at medgemma2:26b, the decider at nimble.',
      meta: '12 nodes · decision model · router · agent + tool · human interrupts · checkpointer',
      graph: () => {
        const nodes = [
          mkNode('start', 40, 340, 'h_start', { title: 'Start', inputs: 'messages' }),
          mkNode('llm', 280, 340, 'h_intake', {
            title: 'Intake', model: 'medgemma2:26b', temperature: 0.1, maxTokens: 256,
            system: 'Write a short structured intake of the person\'s question: symptoms, current medications, allergies, and what they want to know.',
            writes: ['intake'],
          }),
          mkNode('decider', 540, 340, 'h_decide', {
            title: 'Urgency', model: 'nimble:latest', minConfidence: 0.7,
            question: 'Sort this health question by how it should be handled.',
            labels: ['urgent', 'lookup', 'general'],
            labelDocs: {
              urgent: 'Symptoms needing immediate clinical attention: breathing difficulty, chest pain, heavy bleeding, stroke signs, risk of self-harm',
              lookup: 'A specific medical or medication question worth researching with sources',
              general: 'General wellness guidance with no pressing concern',
            },
            writes: ['urgency', 'confidence'],
          }),
          mkNode('router', 820, 340, 'h_router', {
            title: 'Urgency',
            routes: [
              { id: 'hr_urgent', label: 'urgent', expr: "urgency == 'urgent'" },
              { id: 'hr_lookup', label: 'lookup', expr: "urgency == 'lookup'" },
              { id: 'hr_general', label: 'general', expr: 'True' },
            ],
          }),
          mkNode('human', 1100, 120, 'h_handoff', {
            title: 'Clinician hand-off',
            prompt: 'Red-flag triage: summarize the intake for a clinician and stop here.',
            actions: ['acknowledge'],
          }),
          mkNode('agent', 1100, 340, 'h_research', {
            title: 'Research assistant', model: 'medgemma2:26b', tools: ['web_search'],
            maxIterations: 6, writes: ['messages', 'research'],
          }),
          mkNode('tool', 1260, 600, 'h_web', { title: 'Web search', tool: 'web_search', timeout: 30, writes: ['tool_result'] }),
          mkNode('llm', 1360, 340, 'h_draft', {
            title: 'Plain-language draft', model: 'medgemma2:26b', temperature: 0.3, maxTokens: 900,
            system: 'Using the intake and the collected research, answer the question in plain language. Separate source-backed statements from general knowledge, name your sources, and end with a line that this is not a diagnosis.',
            writes: ['messages'],
          }),
          mkNode('memory', 1360, 600, 'h_log', { title: 'Visit log', backend: 'memory', threadId: 'thread_id' }),
          mkNode('human', 1620, 340, 'h_review', {
            title: 'Clinic reviewer',
            prompt: 'Review the draft for safety: no invented guidance, sources named, urgent hand-offs present. Approve or send it back.',
            actions: ['approve', 'send_back'], writes: ['review_notes'],
          }),
          mkNode('router', 1880, 340, 'h_decision', {
            title: 'Decision',
            routes: [
              { id: 'hr_approve', label: 'approve', expr: 'True' },
              { id: 'hr_sendback', label: 'send_back', expr: "decision == 'send_back'" },
            ],
          }),
          mkNode('end', 2120, 340, 'h_end', { title: 'End', output: 'messages[-1]' }),
        ];
        const edges = [
          { id: 'he1', from: 'h_start', to: 'h_intake', fromPort: null, kind: 'flow' },
          { id: 'he2', from: 'h_intake', to: 'h_decide', fromPort: null, kind: 'flow' },
          { id: 'he3', from: 'h_decide', to: 'h_router', fromPort: null, kind: 'flow' },
          { id: 'he4', from: 'h_router', to: 'h_handoff', fromPort: 'hr_urgent', kind: 'flow' },
          { id: 'he5', from: 'h_router', to: 'h_research', fromPort: 'hr_lookup', kind: 'flow' },
          { id: 'he6', from: 'h_router', to: 'h_draft', fromPort: 'hr_general', kind: 'flow' },
          { id: 'he7', from: 'h_web', to: 'h_research', fromPort: null, kind: 'resource', label: 'tool' },
          { id: 'he8', from: 'h_research', to: 'h_draft', fromPort: null, kind: 'flow' },
          { id: 'he9', from: 'h_draft', to: 'h_log', fromPort: null, kind: 'resource', label: 'checkpoint' },
          { id: 'he10', from: 'h_draft', to: 'h_review', fromPort: null, kind: 'flow' },
          { id: 'he11', from: 'h_review', to: 'h_decision', fromPort: null, kind: 'flow' },
          { id: 'he12', from: 'h_decision', to: 'h_end', fromPort: 'hr_approve', kind: 'flow' },
          { id: 'he13', from: 'h_decision', to: 'h_draft', fromPort: 'hr_sendback', kind: 'flow' },
          { id: 'he14', from: 'h_handoff', to: 'h_end', fromPort: null, kind: 'flow' },
        ];
        return {
          name: 'health-triage', nodes, edges,
          schema: [
            { key: 'messages', type: 'messages', reducer: 'add_messages' },
            { key: 'intake', type: 'str', reducer: null },
            { key: 'urgency', type: 'str', reducer: null },
            { key: 'confidence', type: 'any', reducer: null },
            { key: 'research', type: 'any', reducer: null },
            { key: 'tool_result', type: 'any', reducer: null },
            { key: 'review_notes', type: 'str', reducer: null },
          ],
        };
      },
    },
  ];
}

function openTemplates() {
  const grid = document.getElementById('template-grid');
  grid.innerHTML = templateList().map((t) => `
    <button class="template-card" data-template="${t.id}">
      <h3>${esc(t.title)}</h3>
      <p>${esc(t.desc)}</p>
      <div class="template-meta">${esc(t.meta)}</div>
    </button>`).join('');
  document.getElementById('templates-modal').hidden = false;
}

function closeTemplates() {
  document.getElementById('templates-modal').hidden = true;
}

function loadTemplate(id) {
  const tpl = templateList().find((t) => t.id === id);
  if (!tpl) return;
  applyGraph(tpl.graph());
  closeTemplates();
  openConsole();
  log(`Template loaded: ${tpl.title}`, 'ok');
  toast(`Loaded ${tpl.title}`);
  saveStateSoon();
}

/* ============================================================
   modal / export
   ============================================================ */
function useSnippet() {
  const name = ident(state.name || 'graph', 'graph');
  const msg = String(state.lastMessage || 'Where is my refund?').replace(/"/g, '\\"');
  return `# 1. Save graph.py from the previous tab into an empty directory.
# 2. Install LangGraph.
pip install -U langgraph

# 3. Create langgraph.json beside graph.py:
# {
#   "graphs": { "${name}": "./graph.py:graph" }
# }

# 4. Run one turn.
python -c "from graph import graph; print(graph.invoke({'messages': [{'role': 'user', 'content': '${msg}'}]}))"

# 5. Or serve it with the LangGraph dev server.
pip install -U "langgraph-cli[inmem]"
langgraph dev

# Node bodies are TODO stubs: implement them before invoking.
# Human nodes compile to interrupt_before, so the real graph pauses where the mock pauses.
# Breakpoints in the studio are a preview; export them into interrupt_before for parity.
`;
}

const exportState = { json: '', py: '', use: '', tab: 'json' };

function openExport() {
  exportState.json = graphJson();
  exportState.py = toPython();
  exportState.use = useSnippet();
  modalEl.hidden = false;
  setModalTab('json');
}

function setModalTab(tab) {
  exportState.tab = tab;
  modalEl.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  modalCodeEl.textContent = tab === 'py' ? exportState.py : tab === 'use' ? exportState.use : exportState.json;
  const flow = state.edges.filter((e) => e.kind !== 'resource').length;
  modalNoteEl.textContent = tab === 'py'
    ? 'LangGraph skeleton: TypedDict from the state schema, wiring generated, node bodies are TODO stubs.'
    : tab === 'use'
      ? 'Run instructions. Download writes a README.md.'
      : `${state.nodes.length} nodes, ${flow} flow edges, ${state.edges.length - flow} bindings, ${state.schema.length} channels`;
}

function closeModal() {
  modalEl.hidden = true;
}

function download(filename, text, type) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

/* ============================================================
   chrome wiring
   ============================================================ */
function bindChrome() {
  document.getElementById('btn-state').addEventListener('click', () => setSelection('state', null));
  document.getElementById('btn-templates').addEventListener('click', openTemplates);
  document.getElementById('btn-library').addEventListener('click', openLibrary);
  document.getElementById('library-save').addEventListener('click', saveToLibrary);
  document.getElementById('library-close').addEventListener('click', closeLibrary);
  document.getElementById('library-list').addEventListener('click', (ev) => {
    const openBtn = ev.target.closest('[data-lib-open]');
    if (openBtn) return openLibraryGraph(openBtn.dataset.libOpen);
    const dlBtn = ev.target.closest('[data-lib-download]');
    if (dlBtn) return downloadFromLibrary(dlBtn.dataset.libDownload);
    const delBtn = ev.target.closest('[data-lib-delete]');
    if (delBtn) deleteFromLibrary(delBtn.dataset.libDelete);
  });
  const libraryModal = document.getElementById('library-modal');
  libraryModal.addEventListener('click', (ev) => { if (ev.target === libraryModal) closeLibrary(); });
  document.getElementById('btn-trails').addEventListener('click', openTrails);
  document.getElementById('trails-close').addEventListener('click', closeTrails);
  const trailsModal = document.getElementById('trails-modal');
  trailsModal.addEventListener('click', (ev) => { if (ev.target === trailsModal) closeTrails(); });
  document.getElementById('trails-body').addEventListener('click', (ev) => {
    if (ev.target.closest('[data-trails-back-files]')) {
      if (trailsCurrent) trailsRenderFiles(trailsCurrent.graph, trailsCurrent.files);
      return;
    }
    if (ev.target.closest('[data-trails-back-graphs]')) return trailsShowGraphs();
    const graphEl = ev.target.closest('[data-trails-graph]');
    if (!graphEl) return;
    const runEl = ev.target.closest('[data-trails-run]');
    if (runEl) return trailsShowRun(graphEl.dataset.trailsGraph, runEl.dataset.trailsRun);
    const abortedEl = ev.target.closest('[data-trails-aborted]');
    if (abortedEl) return trailsShowAborted(graphEl.dataset.trailsGraph, abortedEl.dataset.trailsAborted);
    const traceEl = ev.target.closest('[data-trails-trace]');
    if (traceEl) return trailsShowTrace(graphEl.dataset.trailsGraph, traceEl.dataset.trailsTrace);
    trailsShowGraph(graphEl.dataset.trailsGraph);
  });
  document.getElementById('btn-validate').addEventListener('click', validateGraph);
  document.getElementById('btn-tidy').addEventListener('click', tidy);
  document.getElementById('btn-run').addEventListener('click', runGraph);
  document.getElementById('btn-export').addEventListener('click', openExport);
  document.getElementById('btn-reset').addEventListener('click', () => {
    if (!confirm('Reset to the demo graph? This clears your local autosave.')) return;
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
    applyGraph(seedGraph());
    consoleBodyEl.innerHTML = '';
    log('Demo graph restored', 'ok');
  });

  document.getElementById('btn-import').addEventListener('click', () => document.getElementById('file-import').click());
  document.getElementById('file-import').addEventListener('change', async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    try {
      const graph = normalizeGraph(JSON.parse(await file.text()));
      if (!graph) throw new Error('Not a graph file');
      applyGraph(graph);
      log(`Uploaded ${graph.name}: ${graph.nodes.length} nodes`, 'ok');
      toast('Graph uploaded');
    } catch (err) {
      toast(`Upload failed: ${err.message}`, true);
    }
  });

  document.getElementById('zoom-in').addEventListener('click', () => zoomCenter(1.2));
  document.getElementById('zoom-out').addEventListener('click', () => zoomCenter(1 / 1.2));
  document.getElementById('zoom-fit').addEventListener('click', fitView);
  document.getElementById('zoom-label').addEventListener('click', () => {
    const rect = canvasEl.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 1 / state.view.zoom);
  });

  document.getElementById('btn-console-toggle').addEventListener('click', consoleToggle);
  document.getElementById('btn-console-clear').addEventListener('click', () => {
    if (state.consoleTab === 'chat') {
      state.chat = [];
      renderChat();
      return;
    }
    consoleBodyEl.innerHTML = '';
    consoleDotEl.classList.remove('live');
  });

  graphNameEl.addEventListener('input', () => { state.name = graphNameEl.value; saveStateSoon(); });
  graphNameEl.addEventListener('change', () => { log(`Renamed graph to "${state.name || 'Untitled'}"`); });

  document.querySelectorAll('.console-tab').forEach((b) => {
    b.addEventListener('click', () => {
      openConsole();
      switchConsoleTab(b.dataset.ctab);
    });
  });
  document.getElementById('chat-send').addEventListener('click', sendChat);
  document.getElementById('chat-input').addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); sendChat(); }
  });
  document.getElementById('pause-continue').addEventListener('click', continueRun);
  document.getElementById('pause-stop').addEventListener('click', () => {
    if (state.resume) cancelRun();
  });

  const templatesModal = document.getElementById('templates-modal');
  templatesModal.addEventListener('click', (ev) => { if (ev.target === templatesModal) closeTemplates(); });
  document.getElementById('templates-close').addEventListener('click', closeTemplates);
  document.getElementById('template-grid').addEventListener('click', (ev) => {
    const card = ev.target.closest('[data-template]');
    if (card) loadTemplate(card.dataset.template);
  });

  modalEl.addEventListener('click', (ev) => { if (ev.target === modalEl) closeModal(); });
  document.getElementById('modal-close').addEventListener('click', closeModal);
  modalEl.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => setModalTab(b.dataset.tab)));
  document.getElementById('modal-copy').addEventListener('click', async () => {
    const text = exportState.tab === 'py' ? exportState.py : exportState.tab === 'use' ? exportState.use : exportState.json;
    const ok = await copyText(text);
    toast(ok ? 'Copied to clipboard' : 'Copy failed: select the text manually', !ok);
  });
  document.getElementById('modal-download').addEventListener('click', () => {
    if (exportState.tab === 'py') { download(`${state.name || 'graph'}.py`, exportState.py, 'text/x-python'); log('Downloaded graph as Python'); }
    else if (exportState.tab === 'use') { download(`${state.name || 'graph'}-README.md`, exportState.use, 'text/markdown'); log('Downloaded graph as README'); }
    else { download(`${state.name || 'graph'}.json`, exportState.json, 'application/json'); log('Downloaded graph as JSON'); }
  });

  document.addEventListener('keydown', (ev) => {
    const t = ev.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    if (ev.key === 'Escape') {
      if (!copilotEl.hidden) { closeCopilot(); return; }
      if (!document.getElementById('trails-modal').hidden) { closeTrails(); return; }
      if (!document.getElementById('library-modal').hidden) { closeLibrary(); return; }
      if (!document.getElementById('templates-modal').hidden) { closeTemplates(); return; }
      if (!modalEl.hidden) { closeModal(); return; }
      if (!typing) setSelection(null, null);
      return;
    }
    if (typing) return;
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
      ev.preventDefault();
      openCopilot();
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
      openExport();
    }
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') {
      ev.preventDefault();
      download(`${state.name || 'graph'}.json`, graphJson(), 'application/json');
      log('Downloaded graph as JSON');
    }
  });
}

/* ============================================================
   copilot: app-specific graph tools + proposal planner
   ============================================================ */
const copilotEl = document.getElementById('copilot');
const copilotLogEl = document.getElementById('copilot-log');
const copilotUndoEl = document.getElementById('copilot-undo');
const copilotStack = [];
let copilotLastNew = null;

const COPILOT_CAPS = 'I can add, rename or delete nodes, wire ports, add state channels, set breakpoints, load a template, tidy the layout and validate. Try: "Add a human review after Draft reply" or "Add state channel plan as list".';

const SNAPSHOT_LIMIT = 20;

function snapshotGraph() {
  const g = JSON.parse(graphJson());
  delete g.meta;
  return g;
}

function restoreSnapshot(snap) {
  state.name = snap.name;
  state.nodes = clone(snap.nodes);
  state.edges = clone(snap.edges);
  state.schema = clone(snap.schema);
  state.breakpoints = new Set(snap.breakpoints || []);
  state.selection = { kind: null, id: null };
  state.nodeStatus = {};
  state.edgeStatus = {};
  state.nodeOutput = {};
  graphNameEl.value = state.name;
  renderAll();
  saveState();
}

function updateCopilotUndo() {
  copilotUndoEl.disabled = copilotStack.length === 0;
  copilotUndoEl.textContent = copilotStack.length ? `Undo ${copilotStack.length}` : 'Undo';
}

function resolveNodeRef(ref) {
  const q = String(ref || '').trim().replace(/^["']|["']$/g, '');
  if (!q) return { error: 'empty node reference' };
  if (q === '@new') {
    const node = copilotLastNew ? nodeById(copilotLastNew) : null;
    return node ? { node } : { error: 'no node was added by the previous call' };
  }
  const direct = nodeById(q);
  if (direct) return { node: direct };
  const low = q.toLowerCase().replace(/^the\s+/, '');
  let hits = state.nodes.filter((n) => n.config.title.toLowerCase() === low);
  if (!hits.length) hits = state.nodes.filter((n) => n.config.title.toLowerCase().startsWith(low));
  if (!hits.length) hits = state.nodes.filter((n) => n.config.title.toLowerCase().includes(low));
  if (hits.length === 1) return { node: hits[0] };
  if (hits.length > 1) return { error: `"${q}" is ambiguous: ${hits.map((n) => n.config.title).join(', ')}` };
  return { error: `no node matches "${q}"` };
}

function freeSpot(anchor) {
  let x = anchor ? anchor.x + 260 : Math.max(140, ...state.nodes.map((n) => n.x + 260));
  let y = anchor ? anchor.y : 340;
  for (let i = 0; i < 20; i += 1) {
    if (!state.nodes.some((n) => Math.abs(n.x - x) < 180 && Math.abs(n.y - y) < 70)) break;
    y += 150;
  }
  return { x: Math.round(x), y: Math.round(y) };
}

const COPILOT_TOOLS = {
  add_node(args) {
    const type = String(args.type || '').toLowerCase();
    if (!NODE_TYPES[type]) throw new Error(`unknown node type "${args.type}"`);
    let anchor = null;
    if (args.after) {
      const hit = resolveNodeRef(args.after);
      if (hit.error) throw new Error(hit.error);
      anchor = hit.node;
    }
    const pos = freeSpot(anchor);
    const overrides = args.title ? { title: String(args.title) } : {};
    const node = mkNode(type, pos.x, pos.y, uid(type), overrides);
    state.nodes.push(node);
    copilotLastNew = node.id;
    state.selection = { kind: 'node', id: node.id };
    renderAll();
    saveStateSoon();
    log(`Copilot added "${node.config.title}" (${type})`, 'ok');
    return `added "${node.config.title}" (${type}) at ${pos.x},${pos.y}`;
  },

  connect(args) {
    const a = resolveNodeRef(args.from);
    const b = resolveNodeRef(args.to);
    if (a.error) throw new Error(a.error);
    if (b.error) throw new Error(b.error);
    const from = a.node;
    const to = b.node;
    if (from.id === to.id) throw new Error('a node cannot connect to itself');
    if (!hasOutput(from.type)) throw new Error(`"${from.config.title}" has no output port`);
    if (!hasInput(to.type)) throw new Error(`"${to.config.title}" has no input port`);
    let port = null;
    let portLabel = '';
    if (from.type === 'router') {
      const routes = from.config.routes || [];
      if (args.port) {
        const route = routes.find((r) => r.id === args.port || r.label.toLowerCase() === String(args.port).toLowerCase());
        if (!route) throw new Error(`router "${from.config.title}" has no branch "${args.port}"`);
        port = route.id;
        portLabel = route.label;
      } else if (routes.length) {
        port = routes[0].id;
        portLabel = routes[0].label;
      } else {
        throw new Error(`router "${from.config.title}" has no branches`);
      }
    }
    const exists = state.edges.some((e) => e.from === from.id && e.to === to.id && (e.fromPort || null) === (port || null));
    if (exists) throw new Error(`"${from.config.title}" -> "${to.config.title}" already exists`);
    const kind = args.kind === 'resource' || to.type === 'memory' || from.type === 'tool' ? 'resource' : 'flow';
    addEdge(from.id, port, to.id, kind);
    return `connected "${from.config.title}" -> "${to.config.title}"${portLabel ? ` on branch "${portLabel}"` : ''}`;
  },

  rename_node(args) {
    const hit = resolveNodeRef(args.node);
    if (hit.error) throw new Error(hit.error);
    const node = hit.node;
    const old = node.config.title;
    const name = String(args.name || '').trim();
    if (!name) throw new Error('a new name is required');
    node.config.title = name;
    renderAll();
    saveStateSoon();
    log(`Copilot renamed "${old}" to "${name}"`, 'ok');
    return `renamed "${old}" to "${name}"`;
  },

  rename_graph(args) {
    const name = String(args.name || '').trim();
    if (!name) throw new Error('a new graph name is required');
    state.name = name;
    graphNameEl.value = name;
    saveStateSoon();
    log(`Copilot renamed the graph to "${name}"`, 'ok');
    return `graph renamed to "${name}"`;
  },

  delete_node(args) {
    const hit = resolveNodeRef(args.node);
    if (hit.error) throw new Error(hit.error);
    const title = hit.node.config.title;
    deleteNode(hit.node.id);
    return `deleted "${title}" and its connections`;
  },

  add_channel(args) {
    const key = ident(args.key, 'field');
    if (state.schema.some((c) => c.key === key)) throw new Error(`state channel "${key}" already exists`);
    const type = SCHEMA_TYPES.includes(args.type) ? args.type : 'str';
    const reducer = ['add', 'add_messages'].includes(args.reducer) ? args.reducer : null;
    state.schema.push({ key, type, reducer });
    renderAll();
    saveStateSoon();
    log(`Copilot added state channel "${key}" (${type}${reducer ? `, ${reducer}` : ''})`, 'ok');
    return `added state channel "${key}" (${type}${reducer ? `, ${reducer}` : ''})`;
  },

  set_breakpoint(args) {
    const hit = resolveNodeRef(args.node);
    if (hit.error) throw new Error(hit.error);
    const on = args.on !== false;
    if (on) state.breakpoints.add(hit.node.id);
    else state.breakpoints.delete(hit.node.id);
    renderAll();
    saveStateSoon();
    log(`Copilot ${on ? 'set' : 'removed'} breakpoint ${on ? 'before' : 'on'} "${hit.node.config.title}"`, 'ok');
    return `${on ? 'set breakpoint before' : 'removed breakpoint from'} "${hit.node.config.title}"`;
  },

  load_template(args) {
    const tpl = (typeof templateList === 'function' ? templateList() : []).find((t) => t.id === args.id);
    if (!tpl) throw new Error(`unknown template "${args.id}"`);
    loadTemplate(args.id);
    copilotLastNew = null;
    return `loaded "${tpl.title}"`;
  },

  tidy() {
    tidy();
    saveStateSoon();
    return 're-arranged the nodes and fitted the view';
  },

  validate() {
    const issues = validateGraph();
    const errors = issues.filter((i) => i.level === 'error').length;
    return `${issues.length} finding${issues.length === 1 ? '' : 's'}, ${errors} error${errors === 1 ? '' : 's'}`;
  },
};

function runCopilotTool(name, args) {
  const tool = COPILOT_TOOLS[name];
  if (!tool) return { ok: false, message: `unknown tool "${name}"` };
  try {
    return { ok: true, message: tool(args || {}) };
  } catch (err) {
    return { ok: false, message: err.message || String(err) };
  }
}

/* ---------------- local model planner (Ollama via serve.py) ---------------- */
const COPILOT_MODEL_KEY = 'agent-graph-studio:copilot-model';
let copilotModelName = 'rules';
let copilotBusy = false;
// Prior turns of this page session, fed back to the planner so a follow-up
// ("Did you do it?") arrives with context. In-memory only, capped.
const copilotTranscript = [];
const COPILOT_HISTORY_MAX = 12;

function trimCopilotTranscript() {
  while (copilotTranscript.length > COPILOT_HISTORY_MAX) copilotTranscript.shift();
  saveCopilotTranscript();
}

function callsSummary(calls) {
  return calls.map((c) => `${c.tool}(${JSON.stringify(c.args || {})})`).join('; ');
}

// The thread lives in localStorage so a reload does not amnesiac the planner;
// a corrupt or unavailable store just starts the session empty.
const COPILOT_THREAD_KEY = 'agent-graph-studio:copilot-thread';

function loadCopilotTranscript() {
  try {
    const rows = JSON.parse(localStorage.getItem(COPILOT_THREAD_KEY) || '[]');
    if (Array.isArray(rows)) {
      const good = rows.filter((r) => r && typeof r.content === 'string' && (r.role === 'user' || r.role === 'assistant'));
      copilotTranscript.push(...good.slice(-COPILOT_HISTORY_MAX));
    }
  } catch (err) {
    // corrupt stored thread: start empty
  }
}

function saveCopilotTranscript() {
  try {
    localStorage.setItem(COPILOT_THREAD_KEY, JSON.stringify(copilotTranscript.slice(-COPILOT_HISTORY_MAX)));
  } catch (err) {
    // storage full or unavailable: thread stays in memory only
  }
}

// One-line forensics per planning turn, kept next to the transcript so a
// misbehaving turn is readable after the fact instead of reproduced.
const COPILOT_DIAG_KEY = 'agent-graph-studio:copilot-diag';
const COPILOT_DIAG_MAX = 8;

function recordCopilotDiag(diag) {
  try {
    const rows = JSON.parse(localStorage.getItem(COPILOT_DIAG_KEY) || '[]');
    const list = Array.isArray(rows) ? rows : [];
    list.push(diag);
    while (list.length > COPILOT_DIAG_MAX) list.shift();
    localStorage.setItem(COPILOT_DIAG_KEY, JSON.stringify(list));
  } catch (err) {
    // diagnostics are a courtesy: never let them break a planning turn
  }
  renderCopilotDiag();
}

function renderCopilotDiag() {
  const el = document.getElementById('copilot-diag');
  if (!el) return;
  let rows = [];
  try {
    rows = JSON.parse(localStorage.getItem(COPILOT_DIAG_KEY) || '[]');
  } catch (err) {
    rows = [];
  }
  const last = Array.isArray(rows) && rows.length ? rows[rows.length - 1] : null;
  el.textContent = last
    ? `planner: ${last.model} - ${last.secs}s, ${last.historyMsgs} history msg${last.historyMsgs === 1 ? '' : 's'}, ${last.rounds} round${last.rounds === 1 ? '' : 's'}, ${last.calls ? `${last.calls} tool call${last.calls === 1 ? '' : 's'}` : `${last.responseChars}-char reply`}${last.error ? `, error: ${last.error}` : ''}`
    : '';
}

function copilotToolSpecs() {
  const nodeTypes = Object.keys(NODE_TYPES);
  return [
    {
      type: 'function',
      function: {
        name: 'add_node',
        description: 'Add a node to the graph. Returns the new node id as @new. If after is set, you MUST follow it with connect(from=anchor, to=@new) in the same plan.',
        parameters: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: nodeTypes },
            title: { type: 'string', description: 'New short node name; must not reuse an existing title' },
            after: { type: 'string', description: 'Existing node title to place the new node beside' },
          },
          required: ['type'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'connect',
        description: 'Connect an output to a node. A router source needs port set to one of its branch labels; if omitted the first branch is used. Use @new for the node just added.',
        parameters: {
          type: 'object',
          properties: {
            from: { type: 'string' },
            to: { type: 'string' },
            port: { type: 'string', description: 'Router branch label' },
            kind: { type: 'string', enum: ['flow', 'resource'], description: 'resource for memory/tool bindings' },
          },
          required: ['from', 'to'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'rename_node',
        description: 'Rename one existing node.',
        parameters: {
          type: 'object',
          properties: { node: { type: 'string' }, name: { type: 'string' } },
          required: ['node', 'name'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'rename_graph',
        description: 'Rename the graph/project.',
        parameters: {
          type: 'object',
          properties: { name: { type: 'string' } },
          required: ['name'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'delete_node',
        description: 'Delete a node and its connections.',
        parameters: {
          type: 'object',
          properties: { node: { type: 'string' } },
          required: ['node'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'add_channel',
        description: 'Add a state channel.',
        parameters: {
          type: 'object',
          properties: {
            key: { type: 'string' },
            type: { type: 'string', enum: SCHEMA_TYPES },
            reducer: { type: 'string', enum: ['add', 'add_messages'] },
          },
          required: ['key'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'set_breakpoint',
        description: 'Add or remove a breakpoint before a node.',
        parameters: {
          type: 'object',
          properties: { node: { type: 'string' }, on: { type: 'boolean' } },
          required: ['node', 'on'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'load_template',
        description: 'Replace the graph with a built-in template. Only use when the user asks for a template or named one of these.',
        parameters: {
          type: 'object',
          properties: { id: { type: 'string', enum: templateList().map((t) => t.id) } },
          required: ['id'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'tidy',
        description: 'Auto-arrange the nodes and fit the view.',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'validate',
        description: 'Run the graph validator and report findings.',
        parameters: { type: 'object', properties: {} },
      },
    },
  ];
}

const COPILOT_SYSTEM_PROMPT = [
  'You are the Graph Copilot inside Agent Graph Studio, a LangGraph editor.',
  'You change the graph ONLY by calling the provided tools. Never output code, and never describe a change without calling a tool.',
  'Questions get answers, not tools: if the user asks about the graph, a run, or what you just proposed or did, reply in plain prose instead of calling tools.',
  '',
  'Rules:',
  '1. Use existing node titles exactly as given in the graph. If a name is missing or ambiguous, return no tool calls and say briefly what is ambiguous.',
  '2. Placement: when the user says after an existing node, emit TWO calls in order: add_node with after=<anchor>, then connect from=<anchor> to=@new. When the user says before an existing node, emit add_node (no after), then connect from=@new to=<target>.',
  '3. @new refers only to the node added by the preceding add_node call.',
  '4. Keep titles short: "Router", "Review", "Billing agent". Never put "after X" or "before Y" in a title.',
  '5. For a router source, set port to a branch label when the user names one. If the user does not name a branch and the router has more than one, ask which branch rather than guessing.',
  '6. Do not recreate an edge or node that already exists. If the request is already satisfied, return no tool calls with one sentence.',
  '7. Do not load a template unless the user explicitly asks for a template or names "support triage", "research brief" or "approval pipeline".',
  '8. Prefer the smallest number of calls that satisfies the request.',
  '9. Never reuse an existing node title for a new node.',
  '10. Style: conclusions only, in at most a short paragraph. Never narrate your reasoning - no "wait", "let me re-examine", "actually", no restating the graph edge by edge, no openers like "Great question". The graph read-back is already in your context; use it silently.',
  '',
  'Examples:',
  'Request: Add a router after Classifier',
  'Calls: add_node({type:"router", title:"Router", after:"Classifier"}), connect({from:"Classifier", to:"@new"})',
  'Request: Add a human review before End',
  'Calls: add_node({type:"human", title:"Review"}), connect({from:"@new", to:"End"})',
  'Request: Connect Technical agent to End',
  'Calls: connect({from:"Technical agent", to:"End"})',
  'Request: Connect agent to End (graph has "Billing agent" and "Technical agent")',
  'Calls: none. Reply: "There are two agents, Billing agent and Technical agent. Which one do you mean?"',
].join('\n');

function graphContextForModel() {
  const title = (id) => {
    const n = nodeById(id);
    return n ? n.config.title : id;
  };
  const nodes = state.nodes.slice(0, 120).map((n) => {
    const out = { id: n.id, type: n.type, title: n.config.title };
    if (n.type === 'router') out.branches = (n.config.routes || []).map((r) => r.label);
    if (n.type === 'agent') out.tools = (n.config.tools || []).slice(0, 12);
    if (n.type === 'memory') out.backend = n.config.backend;
    return out;
  });
  const edges = state.edges.slice(0, 240).map((e) => {
    const out = { from: title(e.from), to: title(e.to), kind: e.kind || 'flow' };
    if (e.fromPort) {
      const src = nodeById(e.from);
      const route = src && src.type === 'router' ? (src.config.routes || []).find((r) => r.id === e.fromPort) : null;
      out.branch = route ? route.label : e.fromPort;
    }
    return out;
  });
  return {
    name: state.name,
    nodes,
    edges,
    state: state.schema.map((c) => ({ key: c.key, type: c.type, reducer: c.reducer })),
    breakpoints: [...state.breakpoints].map((id) => title(id)),
    truncated: state.nodes.length > 120 || state.edges.length > 240,
  };
}

function normalizeModelCalls(calls) {
  const bad = calls.filter((c) => !COPILOT_TOOLS[c.tool]);
  if (bad.length) throw new Error(`model proposed unknown tool(s): ${bad.map((c) => c.tool).join(', ')}`);
  const usedTitles = new Set(state.nodes.map((n) => n.config.title.toLowerCase()));
  let lastNewTitles = [];
  const normalized = calls.map((call) => {
    const args = { ...(call.args || {}) };
    if (Array.isArray(args) || typeof args !== 'object') throw new Error(`invalid arguments for ${call.tool}`);
    const useNew = (value) => {
      if (!lastNewTitles.length || typeof value !== 'string') return value;
      return lastNewTitles.includes(value.trim().toLowerCase()) ? '@new' : value;
    };
    if (call.tool === 'connect') {
      args.from = useNew(args.from);
      args.to = useNew(args.to);
    }
    if (call.tool === 'add_node') {
      const type = String(args.type || '').toLowerCase();
      if (!NODE_TYPES[type]) throw new Error(`unknown node type "${args.type}"`);
      const fallback = NODE_TYPES[type].defaults.title;
      const requested = typeof args.title === 'string' ? args.title.trim().slice(0, 80) : '';
      let title = requested;
      if (!title || usedTitles.has(title.toLowerCase())) {
        title = fallback;
        let n = 2;
        while (usedTitles.has(title.toLowerCase())) title = `${fallback} ${n++}`;
      }
      args.title = title;
      usedTitles.add(title.toLowerCase());
      lastNewTitles = [title.toLowerCase()];
      if (requested && requested.toLowerCase() !== title.toLowerCase()) lastNewTitles.push(requested.toLowerCase());
    }
    return { tool: call.tool, args };
  });
  // A model often emits only add_node(after=...). The placement is incomplete
  // without its edge, so complete the pair and show it in the proposal.
  const out = [];
  normalized.forEach((call, i) => {
    out.push(call);
    if (call.tool !== 'add_node' || !call.args.after) return;
    const next = normalized[i + 1];
    const anchor = String(call.args.after).trim().toLowerCase();
    const already = next
      && next.tool === 'connect'
      && String(next.args.from || '').trim().toLowerCase() === anchor
      && String(next.args.to || '').trim() === '@new';
    if (!already) out.push({ tool: 'connect', args: { from: call.args.after, to: '@new' } });
  });

  // Fail before showing a plan when a reference cannot resolve in this graph.
  const known = new Set(state.nodes.map((n) => n.config.title.toLowerCase()));
  const checkRef = (ref, what) => {
    const value = typeof ref === 'string' ? ref.trim() : '';
    if (!value) throw new Error(`${what} is missing`);
    if (value === '@new') return;
    if (known.has(value.toLowerCase())) return;
    const hit = resolveNodeRef(value);
    if (hit.error) throw new Error(hit.error);
    known.add(hit.node.config.title.toLowerCase());
  };
  out.forEach((call) => {
    if (call.tool === 'add_node' && call.args.after) checkRef(call.args.after, 'placement anchor');
    if (call.tool === 'connect') {
      checkRef(call.args.from, 'connection source');
      checkRef(call.args.to, 'connection target');
    }
    if (call.tool === 'rename_node' || call.tool === 'delete_node' || call.tool === 'set_breakpoint') {
      checkRef(call.args.node, 'node');
    }
    if (call.tool === 'add_channel' && !(typeof call.args.key === 'string' && call.args.key.trim())) {
      throw new Error('state channel key is missing');
    }
    if (call.tool === 'load_template' && !templateList().some((t) => t.id === call.args.id)) {
      throw new Error(`unknown template "${call.args.id}"`);
    }
  });
  return out;
}

// A planning model's first response is not always usable: medgemma2 emits add_node without
// the required type, some models reply with a JSON array in content instead of native tool
// calls, and a few return nothing at all. requestModelPlan resolves a plan in this order:
// native tool calls, then calls parsed from the reply's JSON, then one bounded repair turn
// that re-asks with the specific failure. Prose replies (clarifying questions) are shown
// to the user unchanged; every other failure throws for the caller to display.
function callsFromContent(content) {
  const text = String(content || '');
  const clampArgs = (v) => {
    if (typeof v === 'string') {
      try {
        v = JSON.parse(v);
      } catch (err) {
        return {};
      }
    }
    return v && typeof v === 'object' ? v : {};
  };
  for (const open of ['[', '{']) {
    const close = open === '[' ? ']' : '}';
    const a = text.indexOf(open);
    if (a < 0) continue;
    const b = text.lastIndexOf(close);
    if (b <= a) continue;
    let parsed;
    try {
      parsed = JSON.parse(text.slice(a, b + 1));
    } catch (err) {
      continue;
    }
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.calls) ? parsed.calls : [];
    const calls = list.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return [];
      if (entry.function && entry.function.name) {
        return [{ tool: entry.function.name, args: clampArgs(entry.function.arguments) }];
      }
      const tool = entry.tool || entry.name;
      if (!tool) return [];
      return [{ tool, args: clampArgs(entry.args !== undefined ? entry.args : entry.arguments) }];
    });
    if (calls.length) return calls;
  }
  return [];
}

async function chatPlanOnce(model, messages) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180000);
  let res;
  try {
    res = await fetch('/ollama/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        options: { temperature: 0, num_predict: 512 },
        messages,
        tools: copilotToolSpecs(),
      }),
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('the model took longer than 180 seconds');
    throw new Error(`could not reach the local model bridge (${err.message || err})`);
  } finally {
    clearTimeout(timer);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error((data && data.error) || `bridge returned HTTP ${res.status}`);
  if (data.error) throw new Error(data.error);
  const msg = data.message || {};
  const rawCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  const calls = rawCalls.map((tc) => {
    const fn = tc.function || tc;
    let args = fn.arguments;
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args);
      } catch (err) {
        args = {};
      }
    }
    return { tool: fn.name, args: args && typeof args === 'object' ? args : {} };
  });
  return { calls, content: String(msg.content || '').trim() };
}

async function requestModelPlan(text, model, history) {
  if (location.protocol === 'file:') {
    throw new Error('model mode needs `python3 serve.py`; reload from http://127.0.0.1:8770');
  }
  const diag = {
    at: new Date().toISOString(),
    model,
    historyMsgs: Array.isArray(history) ? Math.min(history.length, COPILOT_HISTORY_MAX) : 0,
    rounds: 1,
    responseChars: 0,
    calls: 0,
    error: null,
    secs: 0,
  };
  const t0 = performance.now();
  try {
    const plan = await planWithRepair(text, model, history, diag);
    diag.calls = plan.calls.length;
    return plan;
  } catch (err) {
    diag.error = String((err && err.message) || err);
    throw err;
  } finally {
    diag.secs = Math.round(((performance.now() - t0) / 1000) * 10) / 10;
    recordCopilotDiag(diag);
  }
}

async function planWithRepair(text, model, history, diag) {
  const base = (extra) => [
    { role: 'system', content: COPILOT_SYSTEM_PROMPT },
    ...(Array.isArray(history) ? history.slice(-COPILOT_HISTORY_MAX) : []),
    { role: 'user', content: `Current graph:\n${JSON.stringify(graphContextForModel())}\n\nRequest: ${text}` },
    ...(Array.isArray(extra) ? extra : []),
  ];
  const resolve = (r) => {
    if (r.calls.length) return { calls: normalizeModelCalls(r.calls), fromContent: false };
    const parsed = callsFromContent(r.content);
    if (parsed.length) return { calls: normalizeModelCalls(parsed), fromContent: true };
    return null;
  };
  const repairText = (reason) =>
    `Your previous response could not be used (${reason}). Re-plan the same request now: call the provided tools, never answer in prose, and include EVERY required argument (add_node needs "type", one of ${Object.keys(NODE_TYPES).join('|')}).`;
  const first = await chatPlanOnce(model, base());
  diag.responseChars = first.content.length;
  try {
    const plan = resolve(first);
    if (plan) return { calls: plan.calls, note: plan.fromContent ? "planned from the model's JSON reply" : '' };
    if (first.content) return { calls: [], note: first.content };
  } catch (err) {
    diag.rounds = 2;
    const second = await chatPlanOnce(model, base([{ role: 'user', content: repairText(err.message) }]));
    diag.responseChars = second.content.length;
    let fixed = null;
    try {
      fixed = resolve(second);
    } catch (err2) {
      throw new Error(`still unusable after one repair pass (${err2.message}; first pass: ${err.message})`);
    }
    if (fixed) return { calls: fixed.calls, note: 'repaired on a second pass' };
    throw new Error(`still unusable after one repair pass (${err.message})`);
  }
  diag.rounds = 3;
  const third = await chatPlanOnce(model, base([{ role: 'user', content: repairText('your reply contained no tool calls and no text') }]));
  diag.responseChars = third.content.length;
  try {
    const plan = resolve(third);
    if (plan) return { calls: plan.calls, note: 'planned after one repair pass' };
  } catch (err) {
    throw new Error(`still unusable after a repair pass (${err.message})`);
  }
  if (third.content) return { calls: [], note: third.content };
  throw new Error('the model returned no tool calls, even after a repair pass');
}

function updateCopilotMode() {
  const badge = document.getElementById('copilot-mode-badge');
  const select = document.getElementById('copilot-model');
  if (!badge || !select) return;
  copilotModelName = select.value || 'rules';
  badge.textContent = copilotModelName === 'rules' ? 'rules' : 'local model';
  localStorage.setItem(COPILOT_MODEL_KEY, copilotModelName);
}

function setCopilotStatus(text, kind) {
  const el = document.getElementById('copilot-model-status');
  if (!el) return;
  el.textContent = text;
  el.className = `cp-model-status${kind ? ` ${kind}` : ''}`;
}

async function refreshCopilotModels() {
  const select = document.getElementById('copilot-model');
  if (!select) return;
  if (location.protocol === 'file:') {
    select.innerHTML = '<option value="rules">Rules (offline)</option>';
    select.value = 'rules';
    copilotModelName = 'rules';
    const badge = document.getElementById('copilot-mode-badge');
    if (badge) badge.textContent = 'rules';
    setCopilotStatus('open via serve.py for local models', 'err');
    return;
  }
  const catalog = await refreshLocalModels();
  const models = LOCAL_MODELS.filter((m) => hasCap(m, 'tools'));
  const saved = localStorage.getItem(COPILOT_MODEL_KEY);
  const options = ['<option value="rules">Rules (offline)</option>'].concat(
    models.map((m) => {
      const label = [m.name, m.parameter_size, m.quantization].filter(Boolean).join(' · ');
      return `<option value="${esc(m.name)}">${esc(label)}</option>`;
    })
  );
  select.innerHTML = options.join('');
  const preferred = (saved && (saved === 'rules' || models.some((m) => m.name === saved)) && saved)
    || (models.find((m) => m.name === PREFERRED_MODEL) || models[0] || {}).name
    || 'rules';
  select.value = preferred;
  copilotModelName = preferred;
  if (catalog.error) setCopilotStatus(catalog.error, 'err');
  else if (!models.length) setCopilotStatus('no tool-capable local models', 'err');
  else setCopilotStatus(`${models.length} local tool model${models.length === 1 ? '' : 's'}`, 'ok');
  updateCopilotMode();
}

/* ---------------- planner (rules, no model call) ---------------- */
const NODE_WORDS = '(llm|agent|router|human|memory|tool|subgraph|start|end)';
const ACTION_WORDS = 'add|create|insert|connect|wire|link|rename|delete|remove|set|pause|tidy|arrange|validate|check';

function normalizeTypeWord(word) {
  const w = String(word || '').toLowerCase();
  if (w === 'string') return 'str';
  if (w === 'integer') return 'int';
  if (w === 'boolean') return 'bool';
  return w;
}

function titleCaseName(name) {
  return /[A-Z]/.test(name) ? name : name.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function planCopilot(raw) {
  let text = String(raw || '').replace(/^(?:please|can you|could you|i want to|i'd like to)\s+/i, '').trim();
  const calls = [];
  const missed = [];
  let note = '';

  const tpl = (() => {
    const t = text.toLowerCase();
    if (!/\b(template|pipeline|graph|flow)\b/.test(t)) return null;
    if (!/\b(build|create|make|load|use|start)\b/.test(t)) return null;
    if (/\bapproval|approve\b/.test(t)) return 'approval-pipeline';
    if (/\bresearch|brief\b/.test(t)) return 'research-brief';
    if (/\bsupport|triage|refund|billing\b/.test(t)) return 'support-triage';
    return null;
  })();
  if (tpl) {
    return {
      calls: [{ tool: 'load_template', args: { id: tpl } }],
      note: 'Loading a template replaces the current graph; Undo restores the previous one.',
      missed: [],
    };
  }

  const parts = text
    .split(/\n+|;\s*|\s+then\s+|\s+and\s+(?=(?:add|create|insert|connect|wire|link|rename|delete|remove|set|pause|tidy|arrange|validate|check)\b)/i)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const part of parts) {
    let m;

    if ((m = part.match(new RegExp(`^(?:add|create|insert)\\s+(?:(?:a|an|the)\\s+)?${NODE_WORDS}\\b(?:\\s+node)?\\s*(.*)$`, 'i')))) {
      const type = m[1].toLowerCase();
      let rest = m[2].trim().replace(/^[\s"']+|[\s"']+$/g, '');
      let relation = null;
      let anchor = '';
      const rel = rest.match(/\b(after|before)\s+(.+)$/i);
      if (rel) {
        relation = rel[1].toLowerCase();
        anchor = rel[2].trim().replace(/^[\s"']+|[\s"']+$/g, '');
        rest = rest.slice(0, rel.index).trim();
      }
      rest = rest.replace(/^(?:called|named|titled)\s+/i, '').trim();
      const title = rest ? titleCaseName(rest) : NODE_TYPES[type].defaults.title;
      calls.push({ tool: 'add_node', args: { type, title, after: anchor || undefined } });
      if (anchor) {
        calls.push({
          tool: 'connect',
          args: relation === 'before' ? { from: '@new', to: anchor } : { from: anchor, to: '@new' },
        });
      }
      continue;
    }

    if ((m = part.match(/^(?:connect|wire|link)\s+(.+?)\s+(?:to|->|=>|into)\s+(.+)$/i) || part.match(/^(.+?)\s*->\s*(.+)$/))) {
      const kind = /\b(bind|binding|resource|as a tool|checkpoint)\b/i.test(part) ? 'resource' : undefined;
      calls.push({ tool: 'connect', args: { from: m[1].trim(), to: m[2].trim(), kind } });
      continue;
    }

    if ((m = part.match(/^rename\s+(?:the\s+)?(?:node\s+)?(.+?)\s+to\s+(.+)$/i))) {
      const target = m[1].trim().replace(/^["']|["']$/g, '');
      const name = m[2].trim().replace(/^["']|["']$/g, '');
      if (/^(?:the\s+)?(?:graph|project|flow)$/i.test(target)) calls.push({ tool: 'rename_graph', args: { name } });
      else calls.push({ tool: 'rename_node', args: { node: target, name } });
      continue;
    }

    if ((m = part.match(/^(?:remove|clear|delete)\s+(?:the\s+)?breakpoint\s+(?:before\s+)?(.+)$/i))) {
      calls.push({ tool: 'set_breakpoint', args: { node: m[1].trim(), on: false } });
      continue;
    }
    if ((m = part.match(/^(?:add|set|put)\s+(?:a\s+)?breakpoint\s+(?:before\s+)?(.+)$/i)) || (m = part.match(/^pause\s+(?:the\s+graph\s+)?(?:before|at)\s+(.+)$/i))) {
      calls.push({ tool: 'set_breakpoint', args: { node: m[1].trim(), on: true } });
      continue;
    }

    if ((m = part.match(/^(?:add|create)\s+(?:a\s+|an\s+)?(?:state\s+)?(?:channel|field|key)\s+(?:called\s+|named\s+)?([A-Za-z_]\w*)(.*)$/i))) {
      const tail = m[2] || '';
      const typeM = tail.match(/\b(?:as|of type|type)\s+(str|string|int|integer|float|bool|boolean|list|dict|any|messages)\b/i);
      const redM = tail.match(/\b(?:with|using|reducer)\s+(add_messages|add|none)\b/i);
      calls.push({
        tool: 'add_channel',
        args: {
          key: m[1],
          type: typeM ? normalizeTypeWord(typeM[1]) : 'str',
          reducer: redM && redM[1] !== 'none' ? redM[1] : undefined,
        },
      });
      continue;
    }

    if ((m = part.match(/^(?:delete|remove)\s+(?:the\s+)?(?:node\s+)?(.+)$/i))) {
      const target = m[1].trim().replace(/^["']|["']$/g, '');
      calls.push({ tool: 'delete_node', args: { node: target } });
      continue;
    }

    if (/\b(tidy|arrange|auto.?arrange|layout)\b/i.test(part)) {
      calls.push({ tool: 'tidy', args: {} });
      continue;
    }

    if (/\b(validate|check)\b/i.test(part)) {
      calls.push({ tool: 'validate', args: {} });
      continue;
    }

    missed.push(part);
  }

  if (!calls.length) {
    note = `${COPILOT_CAPS}${missed.length ? `\n\nI could not parse: ${missed.join(' / ')}` : ''}`;
  } else if (missed.length) {
    note = `Not parsed: ${missed.join(' / ')}`;
  }
  return { calls, note, missed };
}

/* ---------------- copilot UI ---------------- */
function cpScroll() {
  copilotLogEl.scrollTop = copilotLogEl.scrollHeight;
}

/* The local model replies in markdown and the drawer used to paste it raw.
   Escape first, then convert the small subset models actually emit: bold,
   italics, inline code, and - / 1. lists. User bubbles stay verbatim. */
function mdToHtml(text) {
  const inline = (s) =>
    String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  const html = [];
  let list = '';
  const close = () => {
    if (list) {
      html.push(`</${list}>`);
      list = '';
    }
  };
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      close();
      continue;
    }
    const item = line.match(/^([-*]|\d+\.)\s+(.*)$/);
    if (item) {
      const kind = item[1] === '-' || item[1] === '*' ? 'ul' : 'ol';
      if (list !== kind) {
        close();
        html.push(`<${kind}>`);
        list = kind;
      }
      html.push(`<li>${inline(item[2])}</li>`);
      continue;
    }
    close();
    html.push(`<p>${inline(line)}</p>`);
  }
  close();
  return html.join('');
}

function cpAdd(kind, text) {
  const el = document.createElement('div');
  el.className = `cp-msg ${kind}`;
  if (kind === 'assistant') {
    el.classList.add('md');
    el.innerHTML = mdToHtml(text);
  } else {
    el.textContent = text;
  }
  copilotLogEl.appendChild(el);
  cpScroll();
  return el;
}

/* Dry-run the proposed calls the same way Apply would run them: mutate, capture,
   then restore. The preview's per-call lines are the executor's own messages, so
   the preview cannot drift from what Apply does. */
function previewProposal(calls) {
  const before = snapshotGraph();
  const chatBackup = clone(state.chat);
  const realLog = log;
  const realToast = toast;
  log = () => {};
  toast = () => {};
  copilotLastNew = null;
  const results = [];
  for (const call of calls) {
    const res = runCopilotTool(call.tool, call.args);
    results.push({ tool: call.tool, ok: res.ok, message: res.message });
    if (!res.ok) break;
  }
  const after = snapshotGraph();
  log = realLog;
  toast = realToast;
  restoreSnapshot(before);
  state.chat = chatBackup;
  renderChat();
  copilotLastNew = null;
  return { results, after, before };
}

/* What would visibly differ, expressed in graph terms the drawer can list. */
function graphDiff(before, after) {
  const lines = [];
  const add = (text, rm) => lines.push(rm ? { text, rm: true } : { text });
  if (before.name !== after.name) add(`Rename graph "${before.name}" -> "${after.name}"`);
  const title = (g, id) => {
    const n = (g.nodes || []).find((x) => x.id === id);
    return n ? `"${n.config.title}"` : id;
  };
  const label = (n) => (NODE_TYPES[n.type] ? NODE_TYPES[n.type].label : n.type);
  const beforeNodes = new Map(before.nodes.map((n) => [n.id, n]));
  const afterNodes = new Map(after.nodes.map((n) => [n.id, n]));
  for (const n of after.nodes) if (!beforeNodes.has(n.id)) add(`Add ${label(n)} node "${n.config.title}"`);
  for (const n of before.nodes) if (!afterNodes.has(n.id)) add(`Remove ${label(n)} node "${n.config.title}"`);
  for (const n of after.nodes) {
    const b = beforeNodes.get(n.id);
    if (!b) continue;
    if (b.config.title !== n.config.title) add(`Rename "${b.config.title}" -> "${n.config.title}"`);
    if (b.config.model !== n.config.model) add(`Change model of "${n.config.title}" -> ${n.config.model}`);
  }
  const edgeKey = (e) => `${e.from}->${e.to}${e.fromPort ? `[${e.fromPort}]` : ''}`;
  const beforeEdges = new Set(before.edges.map(edgeKey));
  const afterEdges = new Set(after.edges.map(edgeKey));
  for (const e of after.edges) if (!beforeEdges.has(edgeKey(e))) add(`Connect ${title(after, e.from)} -> ${title(after, e.to)}`);
  for (const e of before.edges) if (!afterEdges.has(edgeKey(e))) add(`Disconnect ${title(before, e.from)} -> ${title(before, e.to)}`);
  const chanKey = (c) => `${c.key}:${c.type}:${c.reducer || ''}`;
  const beforeChan = new Set(before.schema.map(chanKey));
  for (const c of after.schema) if (!beforeChan.has(chanKey(c))) add(`Add state channel "${c.key}" (${c.type}${c.reducer ? `, ${c.reducer}` : ''})`);
  const bpSet = (g) => new Set((g.breakpoints || []).map((id) => title(g, id)));
  const beforeBp = bpSet(before);
  const afterBp = bpSet(after);
  for (const t of afterBp) if (!beforeBp.has(t)) add(`Set breakpoint before ${t}`);
  for (const t of beforeBp) if (!afterBp.has(t)) add(`Remove breakpoint from ${t}`);
  return lines;
}

function cpAddPlan(calls, note, onSettled) {
  let preview = null;
  if (!state.running) {
    try {
      preview = previewProposal(calls);
    } catch (err) {
      log(`Copilot preview failed (${err.message || err}); showing the raw plan`, 'warn');
    }
  }
  const failIdx = preview ? preview.results.findIndex((r) => !r.ok) : -1;

  const card = document.createElement('div');
  card.className = 'cp-plan';

  const head = document.createElement('div');
  head.className = 'cp-plan-head';
  const left = document.createElement('span');
  left.innerHTML = `Proposed <strong>${calls.length}</strong> tool call${calls.length === 1 ? '' : 's'}`;
  const right = document.createElement('span');
  right.textContent = 'nothing applied';
  head.append(left, right);
  card.appendChild(head);

  if (!preview) {
    const warn = document.createElement('div');
    warn.className = 'cp-note';
    warn.textContent = 'Dry-run preview unavailable: a run is in progress. The list below shows the raw plan.';
    card.appendChild(warn);
  } else {
    const diff = graphDiff(preview.before, preview.after);
    const box = document.createElement('div');
    box.className = 'cp-preview';
    const head2 = document.createElement('div');
    head2.className = 'cp-preview-head';
    head2.textContent = 'Dry-run of these calls (nothing applied yet)';
    box.appendChild(head2);
    const delta = document.createElement('div');
    delta.className = 'cp-preview-delta';
    delta.textContent = `${preview.before.nodes.length} nodes, ${preview.before.edges.length} edges -> ${preview.after.nodes.length} nodes, ${preview.after.edges.length} edges`;
    box.appendChild(delta);
    const list = document.createElement('ul');
    list.className = 'cp-preview-list';
    diff.slice(0, 10).forEach((item) => {
      const li = document.createElement('li');
      li.textContent = item.text;
      if (item.rm) li.className = 'rm';
      list.appendChild(li);
    });
    box.appendChild(list);
    if (diff.length > 10) {
      const more = document.createElement('div');
      more.className = 'cp-preview-more';
      more.textContent = `+ ${diff.length - 10} more changes`;
      box.appendChild(more);
    }
    card.appendChild(box);
  }

  const rows = calls.map((call, i) => {
    const row = document.createElement('div');
    row.className = 'cp-call';
    const tool = document.createElement('span');
    tool.className = 'cp-tool';
    tool.textContent = call.tool;
    row.appendChild(tool);
    if (preview) {
      const res = preview.results[i];
      const effect = document.createElement('div');
      effect.className = 'cp-effect';
      if (res) {
        effect.textContent = res.ok ? res.message : `fails: ${res.message}`;
        if (!res.ok) row.classList.add('err');
      } else {
        effect.textContent = 'would be skipped (an earlier call fails)';
        row.classList.add('skipped');
      }
      row.appendChild(effect);
    }
    const box = document.createElement('details');
    box.className = 'cp-args-box';
    const summary = document.createElement('summary');
    summary.textContent = 'args';
    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(call.args || {});
    box.append(summary, pre);
    row.appendChild(box);
    card.appendChild(row);
    return row;
  });

  if (note) {
    const n = document.createElement('div');
    n.className = 'cp-note';
    n.textContent = note;
    card.appendChild(n);
  }

  if (preview && failIdx !== -1) {
    const failing = document.createElement('div');
    failing.className = 'cp-note cp-note-err';
    failing.textContent = `This plan fails at call ${failIdx + 1}: ${preview.results[failIdx].message}. Apply is disabled - restate the request or fix the graph first.`;
    card.appendChild(failing);
  }

  const actions = document.createElement('div');
  actions.className = 'cp-plan-actions';
  const apply = document.createElement('button');
  apply.type = 'button';
  apply.className = 'btn primary sm';
  apply.textContent = 'Apply';
  const discard = document.createElement('button');
  discard.type = 'button';
  discard.className = 'btn ghost sm';
  discard.textContent = 'Discard';
  if (preview && failIdx !== -1) apply.disabled = true;
  actions.append(apply, discard);
  card.appendChild(actions);

  apply.addEventListener('click', () => {
    if (state.running) {
      toast('Stop the run before changing the graph', true);
      return;
    }
    apply.disabled = true;
    discard.disabled = true;
    copilotStack.push(snapshotGraph());
    if (copilotStack.length > SNAPSHOT_LIMIT) copilotStack.shift();
    copilotLastNew = null;
    let applied = 0;
    let failed = 0;
    let stop = false;
    calls.forEach((call, i) => {
      const row = rows[i];
      if (stop) {
        row.classList.add('skipped');
        row.querySelector('.cp-effect').textContent = 'skipped (an earlier call failed)';
        return;
      }
      const res = runCopilotTool(call.tool, call.args);
      row.classList.add(res.ok ? 'done' : 'err');
      row.querySelector('.cp-effect').textContent = res.ok ? res.message : `fails: ${res.message}`;
      if (res.ok) applied += 1;
      else {
        failed += 1;
        stop = true;
      }
    });
    card.classList.add('applied');
    right.textContent = failed ? `applied ${applied}/${calls.length}` : 'applied';
    if (preview) {
      const headEl = card.querySelector('.cp-preview-head');
      if (headEl) headEl.textContent = failed ? `Dry-run of these calls (applied ${applied}/${calls.length})` : 'Dry-run of these calls (now applied)';
    }
    if (onSettled) onSettled(failed ? `applied ${applied}/${calls.length}` : 'applied');
    apply.remove();
    discard.remove();
    updateCopilotUndo();
    saveState();
    if (failed) {
      log(`Copilot: ${applied} applied, ${failed} failed`, 'error');
      toast(`Copilot applied ${applied} of ${calls.length} calls`, true);
    } else {
      log(`Copilot applied ${applied} tool call${applied === 1 ? '' : 's'}`, 'ok');
      toast('Copilot changes applied');
    }
  });

  discard.addEventListener('click', () => {
    card.classList.add('discarded');
    right.textContent = 'discarded';
    if (onSettled) onSettled('discarded');
    apply.disabled = true;
    discard.disabled = true;
    apply.remove();
    discard.remove();
  });

  copilotLogEl.appendChild(card);
  cpScroll();
}

async function submitCopilot(raw) {
  const text = String(raw || '').trim();
  if (!text) return;
  if (copilotBusy) {
    toast('The copilot is still planning; wait for the current request', true);
    return;
  }
  openCopilot(false);
  cpAdd('user', text);

  if (copilotModelName === 'rules') {
    const plan = planCopilot(text);
    if (!plan.calls.length) {
      cpAdd('assistant', plan.note);
      return;
    }
    cpAddPlan(plan.calls, plan.note);
    return;
  }

  copilotBusy = true;
  const started = Date.now();
  const pending = cpAdd('assistant', `Planning with ${copilotModelName}... 0s`);
  const tick = setInterval(() => {
    pending.textContent = `Planning with ${copilotModelName}... ${Math.round((Date.now() - started) / 1000)}s`;
  }, 1000);
  try {
    const plan = await requestModelPlan(text, copilotModelName, copilotTranscript);
    pending.remove();
    if (!plan.calls.length) {
      cpAdd('assistant', plan.note);
      copilotTranscript.push({ role: 'user', content: text }, { role: 'assistant', content: plan.note });
      trimCopilotTranscript();
      log(`Copilot (${copilotModelName}) proposed no calls`, 'info');
      return;
    }
    const entry = { role: 'assistant', content: `Proposed ${plan.calls.length} tool call(s): ${callsSummary(plan.calls)} (awaiting apply or discard)` };
    copilotTranscript.push({ role: 'user', content: text }, entry);
    trimCopilotTranscript();
    cpAddPlan(plan.calls, plan.note, (status) => {
      entry.content = `Proposed ${plan.calls.length} tool call(s): ${callsSummary(plan.calls)} - ${status}.`;
      saveCopilotTranscript();
    });
    log(`Copilot (${copilotModelName}) proposed ${plan.calls.length} tool call${plan.calls.length === 1 ? '' : 's'}`, 'ok');
  } catch (err) {
    pending.remove();
    const msg = `Model planning failed: ${err.message || err}`;
    cpAdd('assistant', msg);
    copilotTranscript.push({ role: 'user', content: text }, { role: 'assistant', content: msg });
    trimCopilotTranscript();
    log(`Copilot model error: ${err.message || err}`, 'error');
  } finally {
    clearInterval(tick);
    copilotBusy = false;
  }
}

function openCopilot(focus = true) {
  copilotEl.hidden = false;
  if (focus) {
    const input = document.getElementById('copilot-input');
    setTimeout(() => input.focus(), 20);
  }
}

function closeCopilot() {
  copilotEl.hidden = true;
}

function bindCopilot() {
  document.getElementById('btn-copilot').addEventListener('click', () => {
    if (copilotEl.hidden) openCopilot();
    else closeCopilot();
  });
  document.getElementById('copilot-close').addEventListener('click', closeCopilot);
  const form = document.getElementById('copilot-form');
  const input = document.getElementById('copilot-input');
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const text = input.value;
    input.value = '';
    submitCopilot(text);
  });
  document.getElementById('copilot-chips').addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-cp-prompt]');
    if (btn) submitCopilot(btn.dataset.cpPrompt);
  });
  copilotUndoEl.addEventListener('click', () => {
    const snap = copilotStack.pop();
    if (!snap) return;
    restoreSnapshot(snap);
    updateCopilotUndo();
    cpAdd('assistant', 'Undid the last applied proposal.');
    copilotTranscript.push({ role: 'assistant', content: 'Undid the last applied proposal.' });
    trimCopilotTranscript();
    log('Copilot undid the last applied proposal', 'warn');
    toast('Undone');
  });
  const select = document.getElementById('copilot-model');
  select.addEventListener('change', () => {
    updateCopilotMode();
    const status = copilotModelName === 'rules' ? 'offline rules planner' : `using ${copilotModelName}`;
    setCopilotStatus(status, copilotModelName === 'rules' ? '' : 'ok');
  });
  updateCopilotUndo();
  loadCopilotTranscript();
  renderCopilotDiag();
  refreshCopilotModels();
}

window.GraphCopilot = {
  tools: COPILOT_TOOLS,
  plan: planCopilot,
  run: runCopilotTool,
  modelPlan: requestModelPlan,
  model: () => copilotModelName,
};

/* ============================================================
   boot
   ============================================================ */
async function init() {
  renderPalette();
  loadOutputTemplates();
  loadAgentComponents();
  loadSubgraphComponents();
  bindChrome();
  bindCopilot();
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
  else if (!LOCAL_MODELS.length) log('Model catalog: no installed local model declares chat; node model lists are empty.', 'warn');
  else log(`Model catalog: ${LOCAL_MODELS.length} installed local model${LOCAL_MODELS.length === 1 ? '' : 's'}${catalog.cached ? ' (cached from the last served session)' : ''}.`, 'ok');
  switchConsoleTab('log');
  applyView();
  updateEmpty();
  log('Agent Graph Studio ready: local studio, nothing leaves this machine.', 'head');
  log('Drag from the palette, drag a port to connect (shift for a binding), or press Run to walk the graph.', 'info');
  log('Templates loads a pre-wired pattern; Download emits JSON, a LangGraph skeleton, and run steps.', 'info');
}

init();
