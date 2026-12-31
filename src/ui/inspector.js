/* Selection state and inspector rendering/bindings. */
(function (AGS) {
  'use strict';

  AGS.ui = AGS.ui || {};

  const { esc, uid } = AGS.core.util;
  const { state, saveStateSoon } = AGS.core.store;
  const { NODE_TYPES, TOOLS, ACTIONS } = AGS.domain.vocabulary;
  const { SCHEMA_TYPES, SCHEMA_REDUCERS } = AGS.domain.schema;
  const { deleteNode, deleteEdge, duplicateNode, unbindTemplate } = AGS.domain.mutations;
  const { modelOptions, modelNote, decisionModelNote } = AGS.domain.models;
  const { toolBindingsFor } = AGS.domain.graph;
  const ICONS = AGS.ui.icons;
  const dom = AGS.core.dom;
  const { renderNodes, renderEdges, edgeLabel } = AGS.ui.canvas;
  const { fitView } = AGS.ui.view;
  const { renderAll } = AGS.ui.render;

  const nodeById = (id) => state.nodes.find((n) => n.id === id);

  let fx = {
    log() {},
    toast() {},
    agentComponentById() { return null; },
    templateBindRowsHtml() { return ''; },
  };
  function configure(effects = {}) { fx = { ...fx, ...effects }; }

  function setSelection(kind, id) {
    state.selection = { kind: kind || null, id: id || null };
    dom.nodesEl.querySelectorAll('.node').forEach((el) => {
      el.classList.toggle('selected', kind === 'node' && el.dataset.id === id);
    });
    /* Toggle classes instead of rebuilding the edge SVG: a rebuild replaces the
       element under the cursor mid-click, so the second click of a double-click
       targets a fresh node and the dblclick that deletes never pairs. */
    dom.edgesEl.querySelectorAll('.edge').forEach((el) => {
      el.classList.toggle('selected', kind === 'edge' && el.dataset.id === id);
    });
    renderInspector();
  }

  function renderInspector() {
    const sel = state.selection;
    if (sel.kind === 'node') {
      const node = nodeById(sel.id);
      if (!node) { state.selection = { kind: null, id: null }; return renderInspector(); }
      dom.inspectorEl.innerHTML = nodeInspectorHtml(node);
      bindNodeInspector(node);
      return;
    }
    if (sel.kind === 'state') {
      dom.inspectorEl.innerHTML = stateInspectorHtml();
      bindStateInspector();
      return;
    }
    if (sel.kind === 'edge') {
      const edge = state.edges.find((e) => e.id === sel.id);
      if (!edge) { state.selection = { kind: null, id: null }; return renderInspector(); }
      dom.inspectorEl.innerHTML = edgeInspectorHtml(edge);
      bindEdgeInspector(edge);
      return;
    }
    dom.inspectorEl.innerHTML = overviewHtml();
    const fitBtn = dom.inspectorEl.querySelector('#btn-fit');
    if (fitBtn) fitBtn.addEventListener('click', fitView);
    const stateBtn = dom.inspectorEl.querySelector('#btn-edit-state');
    if (stateBtn) stateBtn.addEventListener('click', () => setSelection('state', null));
    const addChBtn = dom.inspectorEl.querySelector('#btn-add-channel');
    if (addChBtn) addChBtn.addEventListener('click', () => {
      addChannel();
      setSelection('state', null);
      saveStateSoon();
    });
  }

  function addChannel() {
    let n = state.schema.length + 1;
    while (state.schema.some((c) => c.key === `field_${n}`)) n += 1;
    state.schema.push({ key: `field_${n}`, type: 'str', reducer: null });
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
    <div class="insp-section-head">
      <div class="insp-section-title">State channels</div>
      <button class="btn tiny ghost" id="btn-add-channel" type="button" title="Add a state channel and open its settings">+ Channel</button>
    </div>
    <div class="state-chips" style="margin-bottom:10px">${channels}</div>
    <div class="state-actions"><button class="btn tiny ghost" id="btn-edit-state" type="button">Edit schema</button></div>
    <details class="legend">
      <summary>Node types <span class="legend-count">${Object.keys(NODE_TYPES).length}</span></summary>
      <div class="legend-list">${legend}</div>
    </details>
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
        if (c.agentId) {
          const ref = fx.agentComponentById(c.agentId);
          parts.push(`<div class="field"><span class="field-label">Seeded from agent definition</span><div class="muted">${esc(ref && ref.name ? ref.name : c.agentId)}${ref && ref.parsed === false ? ' \u2014 file unreadable' : ''}</div>
          <span class="field-hint">Values were copied into this node at drop time; edits here are local and do not change the definition.</span></div>`);
        }
        parts.push(select('model', 'Model', modelOptions(c.model, 'llm')));
        const note = modelNote();
        if (note) parts.push(note);
        parts.push(select('inputSource', 'Input', ['state', 'chat', 'file']));
        if (c.inputSource === 'file') {
          parts.push(fieldWrap('Input file', `<input type="text" data-field="inputFile" value="${esc(c.inputFile ?? '')}" placeholder="data/agents/research/notes/input.md">
          <span class="field-hint">The file's contents are the prompt input for this call.</span>`));
        } else if (c.inputSource === 'chat') {
          parts.push(`<p class="state-note">Input: the user's chat message.</p>`);
        } else {
          parts.push(`<p class="state-note">Input: the previous node's output on the flow path.</p>`);
        }
        parts.push(select('systemSource', 'System prompt source', ['inline', 'file']));
        if (c.systemSource === 'file') {
          parts.push(fieldWrap('System prompt file', `<input type="text" data-field="systemFile" value="${esc(c.systemFile ?? '')}" placeholder="prompts/critic.md">
          <span class="field-hint">The file's contents become the static system prompt.</span>`));
        } else {
          parts.push(fieldWrap('System prompt', `<textarea data-field="system" rows="5">${esc(c.system)}</textarea>`));
        }
        parts.push(fieldWrap('Temperature', `<div class="range-row"><input type="range" data-field="temperature" min="0" max="1" step="0.05" value="${c.temperature}"><span class="range-val">${c.temperature}</span></div>`));
        parts.push(num('maxTokens', 'Max tokens', 1));
        parts.push(`<div class="insp-section-title">Tools</div>`);
        parts.push(chips('tools', 'Built-in tools', TOOLS));
        const bound = toolBindingsFor(node.id);
        if (bound.length) {
          parts.push(`<div class="field"><span class="field-label">Bound Tool nodes</span>${bound.map((e) => {
            const src = nodeById(e.from);
            return `<div class="tpl-bind-row"><span class="tpl-bind-id">${esc(src ? src.config.title : e.from)}</span><span class="tpl-bind-meta">${esc(src ? src.config.tool : '')}</span><button type="button" class="tpl-unbind" data-tool-unbind="${esc(e.id)}" title="Remove tool binding" aria-label="Remove tool binding">&times;</button></div>`;
          }).join('')}<span class="field-hint">Shift-drag a Tool node's port to this node's input port to bind it here.</span></div>`);
        }
        parts.push(fieldWrap('MCP services', `<input type="text" data-list="mcp" value="${esc((c.mcp || []).join(', '))}" placeholder="filesystem, github">
        <span class="field-hint">Comma-separated MCP server names whose tools this node may call.</span>`));
        parts.push(fieldWrap('Skills', `<input type="text" data-list="skills" value="${esc((c.skills || []).join(', '))}" placeholder="critique, source-registry">
        <span class="field-hint">Comma-separated skill ids the node may load; copied from the agent definition when seeded.</span>`));
        if (Array.isArray(c.files) && c.files.length) {
          parts.push(`<div class="field"><span class="field-label">Files</span>${c.files.map((f) => `<div class="tpl-bind-row"><span class="tpl-bind-id">${esc(f.path || '')}</span><span class="tpl-bind-meta">${esc(f.purpose || '')}</span></div>`).join('')}
          <span class="field-hint">Declared by the agent definition; edit the definition to change them.</span></div>`);
        }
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
      case 'recall':
        parts.push(fieldWrap('Key slots', `<input type="text" data-list="keys" value="${esc((c.keys || []).join(', '))}" placeholder="health.allergies, income.gross">`));
        parts.push(fieldWrap('Keywords', `<input type="text" data-list="keywords" value="${esc((c.keywords || []).join(', '))}" placeholder="allergy, medication, income, expense">`));
        break;
      case 'gap':
        parts.push(fieldWrap('Fields (JSON or comma list)', `<textarea data-gap-fields rows="5" placeholder='[{"field":"red_flags","text":"Any red flags?"},{"field":"annual_salary","text":"What is your gross annual income (before tax)?","why":"grounds income-based projections","durable":true,"kind":"income","key":"income.gross"}]'>${esc(JSON.stringify(c.fields || []))}</textarea>
        <span class="field-hint">Each entry needs field and text; durable answers may set kind and key.</span>`));
        parts.push(fieldWrap('Critical fields', `<input type="text" data-list="criticalFields" value="${esc((c.criticalFields || []).join(', '))}" placeholder="red_flags">`));
        parts.push(num('Max questions', 'Max questions', 1));
        parts.push(num('Max rounds', 'Max rounds', 1));
        break;
      case 'ask':
        parts.push(fieldWrap('Fallback questions (JSON)', `<textarea data-ask-questions rows="4" placeholder='[{"field":"duration","text":"How long has this lasted?"}]'>${esc(JSON.stringify(c.questions || []))}</textarea>
        <span class="field-hint">Used only when the preceding Gap check wrote no questions.</span>`));
        break;
      case 'memory':
        parts.push(select('backend', 'Backend', ['memory', 'sqlite', 'postgres']));
        parts.push(text('threadId', 'Thread id'));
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
    if (['llm', 'decider', 'tool', 'human', 'file', 'recall', 'gap', 'ask'].includes(node.type)) {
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
    dom.inspectorEl.querySelectorAll('[data-ch]').forEach((row) => {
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
    const add = dom.inspectorEl.querySelector('#add-channel');
    if (add) add.addEventListener('click', () => {
      addChannel();
      renderInspector();
      saveStateSoon();
    });
    const done = dom.inspectorEl.querySelector('#state-done');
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
      ${fx.templateBindRowsHtml(node)}
      <div class="insp-section-title">Execution</div>
      <label class="toggle-row"><input type="checkbox" id="bp-toggle"${bp ? ' checked' : ''}> Pause before this node</label>
      ${node.type === 'human' ? '<p class="state-note">Human nodes pause automatically, like a LangGraph <code>interrupt</code>; on pause, the review panel above the Continue button lists the incoming outputs and your configured actions.</p>' : ''}
      <div class="output-block">
        <div class="insp-section-title" style="margin-top:0">Last run output</div>
        ${output ? `<pre class="output-pre">${esc(JSON.stringify(output, null, 2))}</pre>` : '<div class="output-empty">Use the play button on the node card to test it in isolation.</div>'}
      </div>
      <div class="insp-foot insp-actions">
        <button class="btn ghost" id="dup-node" type="button">Duplicate</button>
        <button class="btn danger" id="del-node" type="button">Delete</button>
      </div>
    </div>`;
  }

  function bindNodeInspector(node) {
    dom.inspectorEl.querySelectorAll('[data-field]').forEach((el) => {
      el.addEventListener('change', () => {
        fx.log(`Edited ${el.dataset.field} of node "${node.config.title}"`);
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
          const nm = dom.inspectorEl.querySelector('.insp-name');
          if (nm) nm.textContent = value;
        }
        renderNodes();
        renderEdges();
        saveStateSoon();
        if (key === 'inputSource' || key === 'systemSource') renderInspector();
      });
    });

    dom.inspectorEl.querySelectorAll('[data-gap-fields], [data-ask-questions]').forEach((el) => {
      el.addEventListener('input', () => {
        try {
          const parsed = JSON.parse(el.value);
          if (Array.isArray(parsed)) {
            node.config[el.dataset.gapFields != null ? 'fields' : 'questions'] = parsed;
            renderNodes();
            saveStateSoon();
          }
        } catch { /* keep editing until the JSON parses */ }
      });
    });

    dom.inspectorEl.querySelectorAll('[data-list]').forEach((el) => {
      el.addEventListener('input', () => {
        node.config[el.dataset.list] = el.value.split(',').map((s) => s.trim()).filter(Boolean);
        renderNodes();
        saveStateSoon();
      });
    });

    dom.inspectorEl.querySelectorAll('[data-tool-unbind]').forEach((btn) => {
      btn.addEventListener('click', () => deleteEdge(btn.dataset.toolUnbind));
    });

    dom.inspectorEl.querySelectorAll('[data-array]').forEach((el) => {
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

    dom.inspectorEl.querySelectorAll('[data-route]').forEach((row) => {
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

    const addRoute = dom.inspectorEl.querySelector('#add-route');
    if (addRoute) {
      addRoute.addEventListener('click', () => {
        node.config.routes = node.config.routes || [];
        node.config.routes.push({ id: uid('r'), label: `route_${node.config.routes.length + 1}`, expr: 'True' });
        renderAll();
        saveStateSoon();
      });
    }

    const del = dom.inspectorEl.querySelector('#del-node');
    if (del) del.addEventListener('click', () => deleteNode(node.id));

    const dup = dom.inspectorEl.querySelector('#dup-node');
    if (dup) dup.addEventListener('click', () => duplicateNode(node));

    const writesEl = dom.inspectorEl.querySelector('[data-writes]');
    if (writesEl) writesEl.addEventListener('input', () => {
      node.config.writes = writesEl.value.split(',').map((s) => s.trim()).filter(Boolean);
      renderNodes();
      saveStateSoon();
    });
    const labelsEl = dom.inspectorEl.querySelector('[data-labels]');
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
    const docsEl = dom.inspectorEl.querySelector('[data-labeldocs]');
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

    const bp = dom.inspectorEl.querySelector('#bp-toggle');
    if (bp) bp.addEventListener('change', () => {
      if (bp.checked) state.breakpoints.add(node.id);
      else state.breakpoints.delete(node.id);
      saveStateSoon();
      fx.log(bp.checked ? `Set breakpoint before "${node.config.title}"` : `Removed breakpoint before "${node.config.title}"`);
      fx.toast(bp.checked ? `Breakpoint before ${node.config.title}` : 'Breakpoint removed');
    });

    dom.inspectorEl.querySelectorAll('[data-tpl-unbind]').forEach((btn) => {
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
      <div class="insp-foot"><button class="btn danger full" id="del-edge" type="button">Delete connection</button></div>
    </div>`;
  }

  function bindEdgeInspector(edge) {
    const del = dom.inspectorEl.querySelector('#del-edge');
    if (del) del.addEventListener('click', () => deleteEdge(edge.id));
  }

  AGS.ui.inspector = { configure, setSelection, renderInspector };
})(globalThis.AGS = globalThis.AGS || {});
