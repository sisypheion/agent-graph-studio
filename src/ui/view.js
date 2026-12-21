/* Canvas camera transform, zoom controls, and fit-to-graph. */
(function (AGS) {
  'use strict';

  AGS.ui = AGS.ui || {};

  const { clamp } = AGS.core.util;
  const { state } = AGS.core.store;
  const dom = AGS.core.dom;
  const { NODE_W, renderEdges } = AGS.ui.canvas;

  function applyView() {
    const v = state.view;
    dom.worldEl.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.zoom})`;
    const size = 24 * v.zoom;
    dom.canvasEl.style.backgroundSize = `${size}px ${size}px`;
    dom.canvasEl.style.backgroundPosition = `${v.x % size}px ${v.y % size}px`;
    dom.zoomLabelEl.textContent = `${Math.round(v.zoom * 100)}%`;
  }

  function zoomAt(clientX, clientY, factor) {
    const rect = dom.canvasEl.getBoundingClientRect();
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
    const rect = dom.canvasEl.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  }

  function fitView() {
    if (!state.nodes.length) return;
    const elMap = new Map([...dom.nodesEl.querySelectorAll('.node')].map((el) => [el.dataset.id, el]));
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
    const rect = dom.canvasEl.getBoundingClientRect();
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

  AGS.ui.view = { applyView, zoomAt, zoomCenter, fitView };
})(globalThis.AGS = globalThis.AGS || {});
