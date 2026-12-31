/* Console panel, log lines, and toasts. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { state } = AGS.core.store;
  const dom = AGS.core.dom;
  const HEIGHT_KEY = 'agent-graph-studio:console-height:v1';
  const MIN_HEIGHT = 140;
  let toastTimer = 0;
  let suppressed = false;

  function setSuppressed(on) {
    suppressed = !!on;
  }

  function openConsole() {
    dom.consoleEl.classList.remove('collapsed');
  }

  function consoleToggle() {
    return dom.consoleEl.classList.toggle('collapsed');
  }

  function setConsoleExpanded(on) {
    const el = dom.consoleEl;
    if (!el) return;
    el.classList.toggle('expanded', on);
    if (on) el.classList.remove('collapsed');
    const button = document.getElementById('btn-console-expand');
    if (button) {
      const label = on ? 'Restore console panel height' : 'Expand console panel';
      button.setAttribute('aria-pressed', String(on));
      button.title = label;
      button.setAttribute('aria-label', label);
    }
  }

  function consoleExpand() {
    const el = dom.consoleEl;
    if (!el) return;
    if (el.classList.contains('collapsed')) {
      el.classList.remove('collapsed');
      setConsoleExpanded(true);
      return;
    }
    setConsoleExpanded(!el.classList.contains('expanded'));
  }

  function activePanelBody() {
    const id = state.consoleTab === 'chat' ? 'chat-body'
      : state.consoleTab === 'runs' ? 'runs-body'
        : state.consoleTab === 'reports' ? 'reports-body'
          : state.consoleTab === 'documents' ? 'documents-body'
            : state.consoleTab === 'trails' ? 'trails-console-body'
              : 'console-body';
    return document.getElementById(id);
  }

  function clampPanelHeight(height) {
    const viewport = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 768;
    const max = Math.max(MIN_HEIGHT, Math.min(viewport * 0.8, 760));
    return Math.round(Math.min(max, Math.max(MIN_HEIGHT, Number(height) || 0)));
  }

  function readSavedHeight() {
    try {
      if (typeof localStorage === 'undefined') return null;
      const value = Number(localStorage.getItem(HEIGHT_KEY));
      return Number.isFinite(value) && value >= MIN_HEIGHT ? value : null;
    } catch {
      return null;
    }
  }

  function saveHeight(height) {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(HEIGHT_KEY, String(Math.round(height)));
    } catch {
      // Storage can be unavailable in private or restricted contexts; resize still works.
    }
  }

  function setPanelHeight(height, persist) {
    const el = dom.consoleEl;
    if (!el) return 0;
    const next = clampPanelHeight(height);
    if (el.classList.contains('expanded')) setConsoleExpanded(false);
    el.classList.add('resized');
    el.style.setProperty('--panel-h', `${next}px`);
    if (persist) saveHeight(next);
    return next;
  }

  function restorePanelHeight() {
    const saved = readSavedHeight();
    const el = dom.consoleEl;
    if (saved == null || !el) return;
    el.classList.add('resized');
    el.style.setProperty('--panel-h', `${clampPanelHeight(saved)}px`);
  }

  function bindResize(handle) {
    if (!handle) return;
    let dragging = false;
    let startY = 0;
    let startHeight = 0;
    let lastHeight = 0;

    handle.addEventListener('pointerdown', (ev) => {
      if (ev.button !== undefined && ev.button !== 0) return;
      const el = dom.consoleEl;
      if (!el) return;
      ev.preventDefault();
      if (el.classList.contains('collapsed')) el.classList.remove('collapsed');
      const body = activePanelBody();
      const measured = body ? body.getBoundingClientRect().height : 188;
      if (el.classList.contains('expanded')) setConsoleExpanded(false);
      el.classList.add('resized');
      el.style.setProperty('--panel-h', `${Math.round(measured)}px`);
      startY = ev.clientY;
      startHeight = measured;
      lastHeight = measured;
      dragging = true;
      handle.classList.add('dragging');
      document.body.classList.add('console-resizing');
      try { handle.setPointerCapture(ev.pointerId); } catch { /* optional pointer capture */ }
    });
    handle.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      lastHeight = setPanelHeight(startHeight + (startY - ev.clientY), false);
    });
    const finish = (ev) => {
      if (!dragging) return;
      dragging = false;
      handle.classList.remove('dragging');
      document.body.classList.remove('console-resizing');
      try { handle.releasePointerCapture(ev.pointerId); } catch { /* optional pointer capture */ }
      saveHeight(lastHeight);
    };
    handle.addEventListener('pointerup', finish);
    handle.addEventListener('pointercancel', finish);
    handle.addEventListener('keydown', (ev) => {
      const delta = ev.key === 'ArrowUp' ? 24 : ev.key === 'ArrowDown' ? -24 : 0;
      if (!delta) return;
      ev.preventDefault();
      const el = dom.consoleEl;
      if (!el) return;
      if (el.classList.contains('collapsed')) el.classList.remove('collapsed');
      const body = activePanelBody();
      const current = body ? body.getBoundingClientRect().height
        : (parseFloat(el.style.getPropertyValue('--panel-h')) || 188);
      setPanelHeight(current + delta, true);
    });
  }

  function log(text, level = 'info') {
    if (suppressed) return;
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
    dom.consoleBodyEl.appendChild(line);
    while (dom.consoleBodyEl.childElementCount > 250) dom.consoleBodyEl.firstElementChild.remove();
    dom.consoleBodyEl.scrollTop = dom.consoleBodyEl.scrollHeight;
    dom.consoleDotEl.classList.add('live');
  }

  function toast(message, isError = false) {
    if (suppressed) return;
    const el = document.createElement('div');
    el.className = `toast${isError ? ' error' : ''}`;
    el.textContent = message;
    dom.toastWrapEl.appendChild(el);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.style.transition = 'opacity .2s, transform .2s';
      el.style.opacity = '0';
      el.style.transform = 'translateY(4px)';
      setTimeout(() => el.remove(), 220);
    }, 2400);
  }

  function clearConsole() {
    if (state.consoleTab === 'runs') return;
    if (state.consoleTab === 'reports') {
      if (AGS.ui.reports && AGS.ui.reports.clear) AGS.ui.reports.clear();
      return;
    }
    if (state.consoleTab === 'documents') {
      if (AGS.ui.documents && AGS.ui.documents.clear) AGS.ui.documents.clear();
      return;
    }
    if (state.consoleTab === 'chat') {
      state.chat = [];
      if (AGS.ui.chat && AGS.ui.chat.clearChatHistory) AGS.ui.chat.clearChatHistory();
      AGS.ui.chat.renderChat();
      return;
    }
    dom.consoleBodyEl.innerHTML = '';
    dom.consoleDotEl.classList.remove('live');
  }

  function bind() {
    const toggle = document.getElementById('btn-console-toggle');
    if (toggle) toggle.addEventListener('click', consoleToggle);
    const expand = document.getElementById('btn-console-expand');
    if (expand) expand.addEventListener('click', consoleExpand);
    const clear = document.getElementById('btn-console-clear');
    if (clear) clear.addEventListener('click', clearConsole);
    restorePanelHeight();
    bindResize(document.getElementById('console-resize'));
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', () => {
        const el = dom.consoleEl;
        if (!el || !el.classList.contains('resized')) return;
        const body = activePanelBody();
        const current = body ? body.getBoundingClientRect().height
          : (parseFloat(el.style.getPropertyValue('--panel-h')) || 0);
        const next = clampPanelHeight(current);
        if (Math.abs(next - current) > 1) el.style.setProperty('--panel-h', `${next}px`);
      });
    }
  }

  AGS.ui.console = { openConsole, consoleToggle, consoleExpand, activePanelBody, log, toast, setSuppressed, bind };
})(globalThis.AGS = globalThis.AGS || {});
