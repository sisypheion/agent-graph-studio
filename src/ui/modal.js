/* Generic modal helpers. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  function open(el) {
    if (el) el.hidden = false;
  }

  function close(el) {
    if (el) el.hidden = true;
  }

  function isOpen(el) {
    return !!(el && !el.hidden);
  }

  function setActiveTab(container, tab) {
    if (!container) return;
    container.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  }

  function bindDismiss(el, closeFn) {
    if (!el) return;
    el.addEventListener('click', (ev) => {
      if (ev.target === el) closeFn();
    });
  }

  AGS.ui.modal = { open, close, isOpen, setActiveTab, bindDismiss };
})(globalThis.AGS = globalThis.AGS || {});
