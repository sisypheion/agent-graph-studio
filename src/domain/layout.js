(function (AGS) {
  'use strict';
  AGS.domain = AGS.domain || {};

  let getState = () => null;
  let fx = {
    renderAll() {},
    scheduleFitView() {},
    saveStateSoon() {},
    log() {},
    toast() {},
  };

  function configure(effects = {}) {
    if (typeof effects.getState === 'function') getState = effects.getState;
    if (effects.fx) fx = { ...fx, ...effects.fx };
  }

  /* ============================================================
     tidy layout
     ============================================================ */
  function tidy() {
    const state = getState();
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
      const link = state.edges.find((e) => e.kind === 'resource' && !AGS.domain.graph.isTemplateBinding(e) && (e.from === n.id || e.to === n.id));
      const anchor = link ? byId.get(link.from === n.id ? link.to : link.from) : null;
      if (anchor) {
        n.x = Math.round(anchor.x);
        n.y = Math.round(anchor.y + 200);
      } else {
        n.x = 60;
        n.y = 760;
      }
    }

    fx.renderAll();
    fx.scheduleFitView();
    fx.saveStateSoon();
    fx.log('Graph tidied');
    fx.toast('Graph tidied');
  }

  function freeSpot(anchor) {
    const state = getState();
    let x = anchor ? anchor.x + 260 : Math.max(140, ...state.nodes.map((n) => n.x + 260));
    let y = anchor ? anchor.y : 340;
    for (let i = 0; i < 20; i += 1) {
      if (!state.nodes.some((n) => Math.abs(n.x - x) < 180 && Math.abs(n.y - y) < 70)) break;
      y += 150;
    }
    return { x: Math.round(x), y: Math.round(y) };
  }

  AGS.domain.layout = { configure, tidy, freeSpot };
})(globalThis.AGS = globalThis.AGS || {});
