/* Cross-area shortcuts shown inside Chat and return navigation for other tabs. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { esc } = AGS.core.util;
  const { state } = AGS.core.store;

  const servedOnly = 'served mode only';
  const AREAS = [
    { tab: 'log', label: 'Execution' },
    { tab: 'documents', label: 'Documents' },
    { tab: 'runs', label: 'Runs' },
    { tab: 'reports', label: 'Reports' },
    { tab: 'trails', label: 'Production', needsServer: servedOnly },
  ];

  function docCount() {
    return Array.isArray(state.documents) ? state.documents.length : 0;
  }

  function sync(tab) {
    if (typeof document === 'undefined') return;
    const current = tab || state.consoleTab || 'log';
    const back = document.getElementById('btn-back-chat');
    if (back) back.hidden = current === 'chat';
    // The Production trail is not the builder's graph: mask its name while that tab is up.
    // Minimal fake documents (tests) may not carry querySelector: feature-detect it.
    const nameField = typeof document.querySelector === 'function' ? document.querySelector('.graph-field') : null;
    if (nameField) nameField.style.visibility = current === 'trails' ? 'hidden' : '';
  }

  /* Node tests load this module with no window.location; treat an absent
     location as served (Chrome tests with the real location decide the
     disabled state). */
  const atFileProtocol = () => typeof location !== 'undefined' && location.protocol === 'file:';
  function render() {
    if (typeof document === 'undefined') return;
    const nav = document.getElementById('chat-nav');
    if (nav) {
      nav.innerHTML = AREAS.map((area) => {
        const count = area.tab === 'documents' ? docCount() : 0;
        const badge = count ? ` <span class="chat-nav-count">${count}</span>` : '';
        const off = area.needsServer && atFileProtocol();
        if (off) {
          return `<button type="button" class="btn tiny ghost chat-nav-btn" data-goto-tab="${area.tab}" disabled `
            + `title="${esc(area.needsServer)}">` + `${esc(area.label)} <span class="chat-nav-note">${esc(area.needsServer)}</span></button>`;
        }
        return `<button type="button" class="btn tiny ghost chat-nav-btn" data-goto-tab="${area.tab}">`
          + `${esc(area.label)}${badge}</button>`;
      }).join('');
    }
    sync(state.consoleTab);
  }

  function openConsole() {
    if (AGS.core.dom && AGS.core.dom.consoleEl && AGS.ui.console && AGS.ui.console.openConsole) {
      AGS.ui.console.openConsole();
    }
  }

  function go(tab, docId) {
    if (tab === 'documents' && docId && AGS.ui.documents && AGS.ui.documents.select) {
      AGS.ui.documents.select(docId);
    }
    openConsole();
    if (AGS.ui.chat && AGS.ui.chat.switchConsoleTab) AGS.ui.chat.switchConsoleTab(tab);
  }

  function markDocs() {
    const list = Array.isArray(state.documents) ? state.documents : [];
    return new Set(list.map((doc) => doc && doc.id).filter(Boolean));
  }

  function docMeta(mark) {
    if (!(mark instanceof Set)) return undefined;
    const list = Array.isArray(state.documents) ? state.documents : [];
    const ids = list.filter((doc) => doc && doc.id && !mark.has(doc.id)).map((doc) => doc.id);
    return ids.length ? { docs: ids } : undefined;
  }

  function docsLink(message) {
    const ids = message && Array.isArray(message.docs) ? message.docs.filter(Boolean) : [];
    if (!ids.length) return '';
    const count = ids.length;
    const label = count === 1 ? 'View document' : `View ${count} documents`;
    return `<div class="chat-msg-links">`
      + `<button type="button" class="btn tiny ghost chat-doc-link" data-chat-doc="${esc(ids[ids.length - 1])}">`
      + `${esc(label)} &rarr;</button></div>`;
  }

  function onClick(ev) {
    const target = ev && ev.target;
    if (!target || typeof target.closest !== 'function') return;
    const navBtn = target.closest('[data-goto-tab]');
    if (navBtn && navBtn.dataset) {
      ev.preventDefault();
      go(navBtn.dataset.gotoTab);
      return;
    }
    const docBtn = target.closest('[data-chat-doc]');
    if (docBtn && docBtn.dataset) {
      ev.preventDefault();
      go('documents', docBtn.dataset.chatDoc);
    }
  }

  function bind() {
    if (typeof document === 'undefined') return;
    const nav = document.getElementById('chat-nav');
    if (nav && nav.addEventListener) nav.addEventListener('click', onClick);
    const log = document.getElementById('chat-log');
    if (log && log.addEventListener) log.addEventListener('click', onClick);
    const back = document.getElementById('btn-back-chat');
    if (back && back.addEventListener) back.addEventListener('click', (ev) => {
      if (ev && ev.preventDefault) ev.preventDefault();
      go('chat');
    });
  }

  AGS.ui.chatNav = { render, sync, go, markDocs, docMeta, docsLink, bind };
})(globalThis.AGS = globalThis.AGS || {});
