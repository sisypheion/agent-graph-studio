/* Canvas pan/zoom/drop, node drag, and port connection interactions. */
(function (AGS) {
  'use strict';

  AGS.ui = AGS.ui || {};

  const { state, saveStateSoon } = AGS.core.store;
  const { NODE_TYPES } = AGS.domain.vocabulary;
  const { addNode, bindAgentDef, addEdge, bindTemplate, deleteEdge } = AGS.domain.mutations;
  const { NODE_W, curve, scheduleEdges } = AGS.ui.canvas;
  const { applyView, zoomAt } = AGS.ui.view;
  const { setSelection } = AGS.ui.inspector;
  const dom = AGS.core.dom;

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const nodeById = (id) => state.nodes.find((n) => n.id === id);

  let fx = {
    runNodeTest() {},
    addAgentNode() {},
    addSubgraphNode() {},
    toast() {},
  };
  function configure(effects = {}) { fx = { ...fx, ...effects }; }

  let bound = false;
  function bind() {
    if (bound) return;
    bound = true;
    const canvasEl = dom.canvasEl;
    const nodesEl = dom.nodesEl;
    const edgesEl = dom.edgesEl;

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
          fx.addAgentNode(agentId, at.x, at.y);
        }
        return;
      }
      const subRaw = ev.dataTransfer.getData('text/x-subgraph');
      if (subRaw) {
        let info = null;
        try { info = JSON.parse(subRaw); } catch { info = null; }
        if (!info || typeof info !== 'object') info = { graph: String(subRaw) };
        const at = dropAt();
        fx.addSubgraphNode(info, at.x, at.y);
        return;
      }
      const templateId = ev.dataTransfer.getData('text/x-template');
      if (templateId) {
        const nodeEl = ev.target && ev.target.closest ? ev.target.closest('.node') : null;
        if (!nodeEl) return fx.toast('Drop the template on a File component to bind it', true);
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
      if (node) fx.runNodeTest(node);
    });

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
  }

  function beginNodeDrag(ev, node, el) {
    const start = { x: ev.clientX, y: ev.clientY, nx: node.x, ny: node.y };
    let moved = false;
    dom.canvasEl.classList.add('dragging');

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
      dom.canvasEl.classList.remove('dragging');
      if (moved) saveStateSoon();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function portInfo(el) {
    return { dir: el.dataset.dir, nodeId: el.dataset.node, routeId: el.dataset.route || null };
  }

  function clientToWorld(clientX, clientY) {
    const rect = dom.canvasEl.getBoundingClientRect();
    return {
      x: (clientX - rect.left - state.view.x) / state.view.zoom,
      y: (clientY - rect.top - state.view.y) / state.view.zoom,
    };
  }

  function startConnect(portEl, ev) {
    const info = portInfo(portEl);
    const canvasRect = dom.canvasEl.getBoundingClientRect();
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
    dom.edgesEl.appendChild(temp);
    dom.canvasEl.classList.add('connecting');

    const onMove = (e) => {
      const end = clientToWorld(e.clientX, e.clientY);
      temp.setAttribute('d', info.dir === 'out' ? curve(start, end) : curve(end, start));
    };
    const finish = (e, cancelled) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('keydown', onKey);
      temp.remove();
      dom.canvasEl.classList.remove('connecting');
      if (cancelled || !e) return;
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      const target = hit && hit.closest ? hit.closest('.port') : null;
      if (!target) return;
      const other = portInfo(target);
      if (other.dir === info.dir) return fx.toast('Connect an output port to an input port', true);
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

  AGS.ui.drag = { configure, bind, clientToWorld };
})(globalThis.AGS = globalThis.AGS || {});
