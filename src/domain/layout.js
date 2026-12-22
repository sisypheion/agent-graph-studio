/* Tidy layout: Sugiyama-lite layered layout for the flow graph.
   Stages, in order: cycle removal (DFS back-edge reversal), longest-path
   layering per connected component, barycenter ordering sweeps (crossing
   minimisation), height-aware coordinate assignment with a light
   straightening relaxation, and a satellite band for tool/memory
   bindings below the flow graph. Resources never join the layering:
   they are bindings, not flow. Pure `computeLayout` takes plain node /
   edge arrays so it is testable without the DOM; `tidy` applies it to
   state, keeps a positions-only undo stack, and glides when the host
   supplies an animate effect. */
(function (AGS) {
  'use strict';

  AGS.domain = AGS.domain || {};

  let getState = () => ({ nodes: [], edges: [] });
  let fx = {};

  const NODE_W = 212;
  const COL_PITCH = 300; // 212px card + 88px of edge room
  const ROW_GAP = 44;
  const COMP_GAP = 160; // vertical gap between disconnected components
  const BAND_GAP = 64; // gap above the tool/memory satellite band
  const BAND_ROW_GAP = 44;
  const UNDO_LIMIT = 20;
  const SWEEP_PASSES = 4;

  function configure(opts = {}) {
    if (opts.getState) getState = opts.getState;
    if (opts.fx) fx = { ...fx, ...opts.fx };
  }

  function isFlow(e) {
    return e.kind !== 'resource';
  }

  /* Card height estimate from nodeHtml()/canvas.css: 25px padding, head
     ~26px, title + subtitle ~2 lines, ~30px per router route row, ~26px
     for a writes chip row. Layout must leave room for the tallest card
     in a layer, not a fixed pitch that overlaps a 3-route router. */
  function estimateNodeHeight(n) {
    let h = 96;
    if (n.type === 'router') h += 30 * (n.config?.routes || []).length;
    if ((n.config?.writes || []).filter(Boolean).length) h += 26;
    return h;
  }

  function indexOf(neighbours) {
    const pos = new Map();
    neighbours.forEach((id, i) => pos.set(id, i));
    return pos;
  }

  /* DFS in model order: an edge to a node still on the stack is a back
     edge. Reverse it for layering only (the model is never mutated) so
     loop graphs still get a topological order. */
  function breakCycles(ids, adj) {
    const state = new Map(ids.map((id) => [id, 0])); // 0 unvisited, 1 on stack, 2 done
    const reversed = new Set();
    const visit = (id) => {
      state.set(id, 1);
      for (const next of adj.get(id) || []) {
        if (state.get(next) === 1) reversed.add(`${id}\0${next}`);
        else if (state.get(next) === 0) visit(next);
      }
      state.set(id, 2);
    };
    for (const id of ids) if (state.get(id) === 0) visit(id);
    return reversed;
  }

  function undirectedComponents(ids, flowEdges) {
    const adj = new Map(ids.map((id) => [id, new Set()]));
    for (const e of flowEdges) {
      if (adj.has(e.from) && adj.has(e.to)) {
        adj.get(e.from).add(e.to);
        adj.get(e.to).add(e.from);
      }
    }
    const seen = new Set();
    const comps = [];
    for (const id of ids) {
      if (seen.has(id)) continue;
      const comp = [];
      const stack = [id];
      seen.add(id);
      while (stack.length) {
        const cur = stack.pop();
        comp.push(cur);
        for (const next of adj.get(cur)) if (!seen.has(next)) { seen.add(next); stack.push(next); }
      }
      comps.push(comp);
    }
    return comps;
  }

  /* Longest-path layering on the cycle-broken DAG: layer[v] = 1 + max
     layer of its predecessors (0 for sources). Kahn-style propagation. */
  function assignLayers(comp, edges) {
    const inComp = new Set(comp);
    const pred = new Map(comp.map((id) => [id, []]));
    const succ = new Map(comp.map((id) => [id, []]));
    for (const e of edges) {
      if (!inComp.has(e.from) || !inComp.has(e.to)) continue;
      pred.get(e.to).push(e.from);
      succ.get(e.from).push(e.to);
    }
    const layer = new Map(comp.map((id) => [id, 0]));
    const indeg = new Map(comp.map((id) => [id, pred.get(id).length]));
    const queue = comp.filter((id) => indeg.get(id) === 0);
    const order = [];
    while (queue.length) {
      const cur = queue.shift();
      order.push(cur);
      for (const next of succ.get(cur)) {
        layer.set(next, Math.max(layer.get(next), layer.get(cur) + 1));
        indeg.set(next, indeg.get(next) - 1);
        if (indeg.get(next) === 0) queue.push(next);
      }
    }
    // Cycle removal guarantees a full order; any straggler (should not
    // happen) stays at layer 0 rather than vanishing.
    return layer;
  }

  function buildLayers(comp, layer, initialY, modelIndex) {
    const max = Math.max(...comp.map((id) => layer.get(id)));
    const layers = Array.from({ length: max + 1 }, () => []);
    // Seed each layer by the node's current y so the first barycenter
    // sweep starts from the arrangement the user actually sees.
    const ordered = [...comp].sort(
      (a, b) => (initialY.get(a) || 0) - (initialY.get(b) || 0) || modelIndex.get(a) - modelIndex.get(b),
    );
    for (const id of ordered) layers[layer.get(id)].push(id);
    return layers;
  }

  /* Barycenter sweeps: reorder each layer by the mean position of its
     neighbours in the adjacent layer already ordered, alternating
     top-down and bottom-up. Ties keep the current y, then model order,
     so a tidy does not scramble nodes that are already well placed. */
  function barycenterSweeps(layers, neighbours, initialY, modelIndex) {
    const byId = new Map();
    const posInLayer = () => layers.forEach((l) => l.forEach((id, i) => byId.set(id, i)));
    posInLayer();
    const sortLayer = (idx, side) => {
      const ref = layers[idx + side];
      const refPos = indexOf(ref);
      layers[idx].sort((a, b) => {
        const avg = (id) => {
          const vals = (neighbours.get(id) || []).filter((n) => refPos.has(n)).map((n) => refPos.get(n));
          return vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : (initialY.get(id) || 0) / 1000;
        };
        const diff = avg(a) - avg(b);
        if (diff !== 0) return diff;
        const yDiff = (initialY.get(a) || 0) - (initialY.get(b) || 0);
        if (yDiff !== 0) return yDiff;
        return modelIndex.get(a) - modelIndex.get(b);
      });
      posInLayer();
    };
    for (let pass = 0; pass < SWEEP_PASSES; pass++) {
      for (let i = 1; i < layers.length; i++) sortLayer(i, -1); // down: successors follow predecessors
      for (let i = layers.length - 2; i >= 0; i--) sortLayer(i, 1); // up: predecessors follow successors
    }
    return layers;
  }

  /* Centre each layer vertically on the tallest card, then relax y
     toward the mean of flow neighbours while preserving within-layer
     order and the minimum pitch. Two passes is enough at this size. */
  function assignCoords(layers, heightOf, neighbours, originY) {
    const y = new Map();
    // Every layer starts from the same top, centred on the tallest
    // layer's span, so columns align instead of stacking vertically.
    const spans = layers.map((layerIds) => {
      const maxH = Math.max(...layerIds.map((id) => heightOf(id)));
      return { maxH, span: layerIds.length * (maxH + ROW_GAP) - ROW_GAP };
    });
    const globalSpan = Math.max(...spans.map((s) => s.span));
    layers.forEach((layerIds, li) => {
      const startY = originY + (globalSpan - spans[li].span) / 2;
      layerIds.forEach((id, i) => y.set(id, startY + i * (spans[li].maxH + ROW_GAP)));
    });
    const pitchFor = (layerIds) => Math.max(...layerIds.map((id) => heightOf(id))) + ROW_GAP;
    for (let pass = 0; pass < 2; pass++) {
      for (const layerIds of layers) {
        for (const id of layerIds) {
          const vals = (neighbours.get(id) || []).map((n) => y.get(n)).filter((v) => v !== undefined);
          if (vals.length) y.set(id, y.get(id) * 0.6 + (vals.reduce((s, v) => s + v, 0) / vals.length) * 0.4);
        }
        const pitch = pitchFor(layerIds);
        for (let i = 1; i < layerIds.length; i++) {
          const min = y.get(layerIds[i - 1]) + pitch;
          if (y.get(layerIds[i]) < min) y.set(layerIds[i], min);
        }
        for (let i = layerIds.length - 2; i >= 0; i--) {
          const max = y.get(layerIds[i + 1]) - pitch;
          if (y.get(layerIds[i]) > max) y.set(layerIds[i], max);
        }
      }
    }
    return y;
  }

  function computeLayout(nodes, edges) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const modelIndex = new Map(nodes.map((n, i) => [n.id, i]));
    const initialY = new Map(nodes.map((n) => [n.id, n.y || 0]));
    const heightOf = (id) => estimateNodeHeight(byId.get(id));

    const flowEdges = edges.filter(isFlow).filter((e) => byId.has(e.from) && byId.has(e.to));
    const flowIds = nodes.filter((n) => !['tool', 'memory'].includes(n.type)).map((n) => n.id);

    // Directed adjacency for cycle breaking, in edge-insertion order.
    const adj = new Map(flowIds.map((id) => [id, []]));
    for (const e of flowEdges) if (!adj.get(e.from).includes(e.to)) adj.get(e.from).push(e.to);
    const reversed = breakCycles(flowIds, adj);
    const effective = flowEdges.map((e) => (reversed.has(`${e.from}\0${e.to}`) ? { ...e, from: e.to, to: e.from } : e));

    // Neighbours for ordering/relaxation use the effective (DAG) direction
    // both ways: predecessors and successors alike pull a node into place.
    const neighbours = new Map(flowIds.map((id) => [id, new Set()]));
    for (const e of effective) {
      neighbours.get(e.from).add(e.to);
      neighbours.get(e.to).add(e.from);
    }
    const neighbourLists = new Map([...neighbours].map(([k, v]) => [k, [...v]]));

    const positions = new Map();
    let cursorY = 60;
    const comps = undirectedComponents(flowIds, effective)
      .sort((a, b) => b.length - a.length || modelIndex.get(a[0]) - modelIndex.get(b[0]));
    for (const comp of comps) {
      const layer = assignLayers(comp, effective);
      const layers = buildLayers(comp, layer, initialY, modelIndex);
      barycenterSweeps(layers, neighbourLists, initialY, modelIndex);
      const y = assignCoords(layers, heightOf, neighbourLists, cursorY);
      layers.forEach((layerIds, li) => {
        layerIds.forEach((id) => positions.set(id, { x: 60 + li * COL_PITCH, y: Math.round(y.get(id)) }));
      });
      const bottom = Math.max(...[...positions].filter(([cid]) => comp.includes(cid)).map(([bid, p]) => p.y + heightOf(bid)));
      cursorY = bottom + COMP_GAP;
    }

    /* Satellite band for tool/memory bindings: below the whole flow
       graph, sorted by their anchor's x, greedy row packing so two
       bindings on one anchor never share a coordinate. Unanchored
       bindings (template bindings included) append at the band's end. */
    const resources = nodes.filter((n) => ['tool', 'memory'].includes(n.type));
    const flowBottom = positions.size
      ? Math.max(...[...positions].map(([nid, p]) => p.y + heightOf(nid)))
      : 60;
    const anchored = [];
    const unanchored = [];
    for (const n of resources) {
      const binding = edges.find((e) => e.kind === 'resource' && e.to === n.id && positions.has(e.from));
      if (binding) anchored.push({ n, anchorX: positions.get(binding.from).x });
      else unanchored.push(n);
    }
    anchored.sort((a, b) => a.anchorX - b.anchorX || modelIndex.get(a.n.id) - modelIndex.get(b.n.id));
    const rows = []; // { xMin, xMax, y }
    const bandY = flowBottom + BAND_GAP;
    const place = (n, preferredX) => {
      const h = heightOf(n.id);
      for (const row of rows) {
        if (preferredX + NODE_W <= row.xMin - 24 || preferredX >= row.xMax + 24) {
          row.xMin = Math.min(row.xMin, preferredX);
          row.xMax = Math.max(row.xMax, preferredX + NODE_W);
          positions.set(n.id, { x: preferredX, y: row.y });
          return;
        }
      }
      const y = rows.length ? Math.max(...rows.map((r) => r.y + r.h)) + BAND_ROW_GAP : bandY;
      const row = { xMin: preferredX, xMax: preferredX + NODE_W, y, h };
      rows.push(row);
      positions.set(n.id, { x: preferredX, y });
    };
    let nextX = 60;
    for (const { n, anchorX } of anchored) {
      const x = Math.max(60, anchorX);
      place(n, x);
    }
    for (const n of unanchored) {
      const x = Math.max(nextX, 60);
      place(n, x);
      nextX = x + NODE_W + 24;
    }

    return {
      positions,
      stats: {
        layers: comps.length ? Math.max(...comps.map((c) => new Set([...assignLayers(c, effective).values()]).size)) : 0,
        components: comps.length,
        reversedEdges: reversed.size,
      },
    };
  }

  /* ---------------- application ---------------- */

  const undoStack = [];
  const snapshotPositions = (state) => state.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y }));
  const applyPositions = (state, positions) => {
    for (const n of state.nodes) {
      const p = positions instanceof Map ? positions.get(n.id) : positions.find((s) => s.id === n.id);
      if (p) { n.x = p.x; n.y = p.y; }
    }
  };
  const finish = (message) => {
    fx.renderAll?.();
    fx.scheduleFitView?.();
    fx.saveStateSoon?.();
    fx.log?.(message);
    fx.toast?.(message);
  };

  function tidy() {
    const state = getState();
    if (!state.nodes.length) return;
    const { positions, stats } = computeLayout(state.nodes, state.edges);
    const from = snapshotPositions(state);
    undoStack.push(from);
    if (undoStack.length > UNDO_LIMIT) undoStack.shift();
    const done = () => {
      applyPositions(state, positions);
      finish('Graph tidied' + (stats.reversedEdges ? ` (${stats.reversedEdges} loop edge${stats.reversedEdges > 1 ? 's' : ''} kept as back-edge${stats.reversedEdges > 1 ? 's' : ''})` : ''));
    };
    if (typeof fx.animate === 'function') fx.animate(from, positions, done);
    else done();
  }

  function undoTidy() {
    const state = getState();
    const previous = undoStack.pop();
    if (!previous) return false;
    applyPositions(state, previous);
    finish('Layout restored');
    return true;
  }

  function canUndo() {
    return undoStack.length > 0;
  }

  function freeSpot(anchor) {
    const { nodes } = getState();
    let x = anchor ? anchor.x + 260 : 60;
    let y = anchor ? anchor.y : 60;
    if (!anchor) {
      const maxX = nodes.reduce((m, n) => Math.max(m, n.x + 260), 60);
      x = maxX;
      y = 60;
    }
    for (let tries = 0; tries < 20; tries++) {
      const blocked = nodes.some((n) => Math.abs(n.x - x) < 220 && Math.abs(n.y - y) < 180);
      if (!blocked) return { x, y };
      y += 150;
    }
    return { x, y };
  }

  AGS.domain.layout = { configure, tidy, undoTidy, canUndo, computeLayout, estimateNodeHeight, freeSpot };
})(globalThis.AGS = globalThis.AGS || {});
