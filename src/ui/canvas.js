/* Node cards, edge geometry, and SVG rendering. */
(function (AGS) {
  'use strict';

  AGS.ui = AGS.ui || {};

  const { esc } = AGS.core.util;
  const { state } = AGS.core.store;
  const { NODE_TYPES, AGENT_CARD, isAgentCard, hasInput, hasOutput } = AGS.domain.vocabulary;
  const { isTemplateBinding } = AGS.domain.graph;
  const ICONS = AGS.ui.icons;
  const dom = AGS.core.dom;

  const NODE_W = 212;
  const nodeById = (id) => state.nodes.find((n) => n.id === id);

  function nodeSummary(n) {
    const c = n.config;
    if (isAgentCard(n)) {
      const steps = Number.isFinite(c.agentSteps) && c.agentSteps > 0 ? c.agentSteps : null;
      const model = c.model || 'no model';
      return steps ? `${steps} step${steps === 1 ? '' : 's'} \u00b7 ${model}` : model;
    }
    switch (n.type) {
      case 'start': return `in: ${c.inputs || '\u2014'}`;
      case 'llm': {
        const attached = (c.tools || []).length + (c.mcp || []).length + (c.skills || []).length;
        return attached ? `${c.model} \u00b7 ${attached} attachment${attached === 1 ? '' : 's'}` : `${c.model} \u00b7 temp ${c.temperature}`;
      }
      case 'decider': return `${c.model} \u00b7 ${(c.labels || []).length} labels`;
      case 'tool': return `${c.tool} \u00b7 ${c.timeout}s timeout`;
      case 'router': return `${(c.routes || []).length} branches`;
      case 'human': return c.prompt || 'wait for approval';
      case 'recall': return `${(c.keys || []).length} key${(c.keys || []).length === 1 ? '' : 's'} remembered`;
      case 'gap': return `${(c.fields || []).length} field${(c.fields || []).length === 1 ? '' : 's'} checked`;
      case 'ask': return `${(c.questions || []).length || 'run'} question(s)`;
      case 'memory': return `${c.backend} \u00b7 ${c.threadId}`;
      case 'file': return c.path || '\u2014';
      case 'end': return `out: ${c.output || '\u2014'}`;
      default: return '';
    }
  }

  function nodeHtml(n) {
    const agentCard = isAgentCard(n);
    const def = agentCard ? AGENT_CARD : NODE_TYPES[n.type];
    const cardType = agentCard ? 'agent' : n.type;
    const cardClass = agentCard ? ' agent-card' : '';
    const cardTitle = agentCard ? ' title="Built agent - double-click to open its graph"' : '';
    const status = state.nodeStatus[n.id] || 'idle';
    const selected = state.selection.kind === 'node' && state.selection.id === n.id;
    const inPort = hasInput(n.type) ? `<span class="port" data-dir="in" data-node="${esc(n.id)}" title="Input"></span>` : '';
    const outPort = hasOutput(n.type) && n.type !== 'router'
      ? `<span class="port single" data-dir="out" data-node="${esc(n.id)}" title="Drag to connect"></span>` : '';
    const routes = n.type === 'router' ? `
    <div class="node-routes">${(n.config.routes || []).map((r) => `
      <div class="route-row" title="Route condition: ${esc(r.expr)}">
        <span class="route-label">${esc(r.label)}</span>
        <span class="route-expr">${esc(r.expr)}</span>
        <span class="port" data-dir="out" data-node="${esc(n.id)}" data-route="${esc(r.id)}" title="Drag to connect"></span>
      </div>`).join('')}
    </div>` : '';
    const writes = (n.config.writes || []).filter(Boolean);
    const writesHtml = writes.length ? `<div class="node-writes">${writes.slice(0, 3).map((w) => `<span>${esc(w)}</span>`).join('')}${writes.length > 3 ? `<span>+${writes.length - 3}</span>` : ''}</div>` : '';
    return `<div class="node type-${cardType}${cardClass}${selected ? ' selected' : ''}" data-id="${esc(n.id)}" data-status="${status}"${cardTitle} style="--c:${def.color};transform:translate(${n.x}px, ${n.y}px)">
    ${inPort}${outPort}
    <div class="node-head">
      <span class="node-glyph">${agentCard ? ICONS.agent : ICONS[n.type]}</span>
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
    dom.nodesEl.innerHTML = state.nodes.map(nodeHtml).join('');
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
    const el = dom.nodesEl.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: (r.left + r.width / 2 - cRect.left - state.view.x) / state.view.zoom,
      y: (r.top + r.height / 2 - cRect.top - state.view.y) / state.view.zoom,
    };
  }

  /* Right-edge anchor for a source node with no output port (Checkpointer
     nodes bind as resources but render no ports). */
  function nodeRightPoint(nodeId, cRect) {
    const el = dom.nodesEl.querySelector(`.node[data-id="${nodeId}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      x: (r.right - cRect.left - state.view.x) / state.view.zoom,
      y: (r.top + r.height / 2 - cRect.top - state.view.y) / state.view.zoom,
    };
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
    const cRect = dom.canvasEl.getBoundingClientRect();
    let html = SVG_DEFS;
    for (const e of state.edges) {
      if (!nodeById(e.to)) continue;
      const from = nodeById(e.from);
      if (!from && !isTemplateBinding(e)) continue;
      const b = portPos(e.to, 'in', null, cRect);
      if (!b) continue;
      /* A template binding has no canvas source port: the curve starts a short
         stub away from the input port so the binding chip still anchors there. */
      const a = from ? (portPos(e.from, 'out', e.fromPort || null, cRect) || nodeRightPoint(e.from, cRect) || { x: b.x - 132, y: b.y - 54 }) : { x: b.x - 132, y: b.y - 54 };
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
      html += `<g class="${cls}" data-id="${esc(e.id)}">
      <path class="edge-hit" d="${d}"></path>
      <path class="edge-line" d="${d}"${marker}></path>
      ${labelHtml}
    </g>`;
    }
    dom.edgesEl.innerHTML = html;
  }

  AGS.ui.canvas = { NODE_W, nodeHtml, renderNodes, renderEdges, scheduleEdges, edgeLabel, curve };
})(globalThis.AGS = globalThis.AGS || {});
