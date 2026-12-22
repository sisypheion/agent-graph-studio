/* Console panel, log lines, and toasts. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { state } = AGS.core.store;
  const dom = AGS.core.dom;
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
    if (state.consoleTab === 'chat') {
      state.chat = [];
      AGS.ui.chat.renderChat();
      return;
    }
    dom.consoleBodyEl.innerHTML = '';
    dom.consoleDotEl.classList.remove('live');
  }

  function bind() {
    const toggle = document.getElementById('btn-console-toggle');
    if (toggle) toggle.addEventListener('click', consoleToggle);
    const clear = document.getElementById('btn-console-clear');
    if (clear) clear.addEventListener('click', clearConsole);
  }

  AGS.ui.console = { openConsole, consoleToggle, log, toast, setSuppressed, bind };
})(globalThis.AGS = globalThis.AGS || {});
