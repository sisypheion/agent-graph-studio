/* Readable documents for intermediate LLM/agent outputs (session-local). */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { esc, formatTime } = AGS.core.util;
  const { render: renderMarkdown } = AGS.core.markdown;
  const { state } = AGS.core.store;
  const dom = AGS.core.dom;
  const MAX_DOCUMENTS = 80;
  let selectedId = '';
  let seq = 0;

  function docs() {
    if (!Array.isArray(state.documents)) state.documents = [];
    return state.documents;
  }

  function add(doc) {
    if (!doc || typeof doc !== 'object') return null;
    const text = typeof doc.text === 'string' ? doc.text : String(doc.text == null ? '' : doc.text);
    if (!text.trim()) return null;
    const item = {
      id: `doc-${Date.now().toString(36)}-${++seq}`,
      nodeId: doc.nodeId == null ? '' : String(doc.nodeId),
      title: doc.title == null || doc.title === '' ? 'Untitled output' : String(doc.title),
      text,
      t: Date.now(),
    };
    const list = docs();
    list.push(item);
    if (list.length > MAX_DOCUMENTS) list.shift();
    selectedId = item.id;
    if (state.consoleTab === 'documents') render();
    notifyNav();
    return item;
  }

  function select(id) {
    const found = docs().find((doc) => doc.id === id);
    if (!found) return false;
    selectedId = found.id;
    if (state.consoleTab === 'documents') render();
    return true;
  }

  function notifyNav() {
    if (AGS.ui.chatNav && AGS.ui.chatNav.render) AGS.ui.chatNav.render();
  }

  function clear() {
    state.documents = [];
    selectedId = '';
    render();
    notifyNav();
  }

  function selectedDoc() {
    const list = docs();
    if (!list.length) return null;
    return list.find((doc) => doc.id === selectedId) || list[list.length - 1];
  }

  function renderList(list) {
    const current = selectedDoc();
    return list.map((doc) => {
      const when = doc.t ? formatTime(doc.t) : '';
      return `<button type="button" class="doc-row${current && current.id === doc.id ? ' active' : ''}" data-doc-id="${esc(doc.id)}">`
        + `<span class="doc-row-title">${esc(doc.title)}</span>`
        + `<span class="doc-row-meta">${esc(when)}${doc.nodeId ? ` | ${esc(doc.nodeId)}` : ''}</span>`
        + `</button>`;
    }).join('');
  }

  function renderDetail(doc) {
    if (!doc) {
      return '<div class="doc-empty">Select a document to read it.</div>';
    }
    const subtitle = doc.nodeId ? `<div class="doc-meta">Node: ${esc(doc.nodeId)}</div>` : '';
    return `<article class="doc-article">`
      + `<h2 class="doc-title">${esc(doc.title)}</h2>`
      + subtitle
      + `<div class="doc-content">${renderMarkdown(doc.text)}</div>`
      + `</article>`;
  }

  function render() {
    const body = dom.documentsBodyEl;
    if (!body) return;
    const list = docs();
    if (!list.length) {
      body.innerHTML = '    <div class="doc-empty">No documents yet. Agent and model outputs appear here during a run instead of in the chat.</div>';
      return;
    }
    const doc = selectedDoc();
    body.innerHTML = `<div class="doc-list" id="doc-list">${renderList(list)}</div>`
      + `<div class="doc-detail" id="doc-detail">${renderDetail(doc)}</div>`;
  }

  function onClick(ev) {
    const row = ev.target && typeof ev.target.closest === 'function'
      ? ev.target.closest('.doc-row') : null;
    if (!row || !row.dataset || !row.dataset.docId) return;
    selectedId = row.dataset.docId;
    render();
  }

  function bind() {
    const body = dom.documentsBodyEl;
    if (!body || !body.addEventListener) return;
    body.addEventListener('click', onClick);
  }

  AGS.ui.documents = { add, clear, select, render, bind };
})(globalThis.AGS = globalThis.AGS || {});
