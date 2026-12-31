/* Palette singleton: hover/keyboard tooltips for cards inside a clipped scroll
   container. The CSS-only [data-tip]::after pattern can't escape overflow on the
   palette (overflow-y:auto makes overflow-x auto too), so this one fixed div in
   <body> is positioned beside the card instead.
   Convention: no DOM at module load (Node test harness) — bind() is called
   from main.js init, like every other UI module. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  let box = null;
  let target = null;
  let attached = false;
  const SELECTOR = '.palette [data-tip]';

  function ensureBox() {
    if (!box) {
      box = document.createElement('div');
      box.className = 'palette-tipbox';
      box.setAttribute('role', 'tooltip');
      box.hidden = true;
      document.body.appendChild(box);
    }
    return box;
  }
  function show(el) {
    const tip = el.getAttribute('data-tip') || '';
    if (!tip) return;
    target = el;
    const b = ensureBox();
    b.textContent = tip;
    const r = el.getBoundingClientRect();
    b.style.left = `${Math.round(r.right + 8)}px`;
    b.style.top = `${Math.round(r.top + r.height / 2)}px`;
    b.hidden = false;
  }
  function hide(el) {
    if (el && target !== el) return;
    if (box) box.hidden = true;
    target = null;
  }
  function fromEvent(ev) {
    return ev.target && ev.target.closest ? ev.target.closest(SELECTOR) : null;
  }
  function bind() {
    if (attached || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return false;
    attached = true;
    document.addEventListener('mouseover', (ev) => {
      const el = fromEvent(ev);
      if (el) show(el);
    });
    document.addEventListener('mouseout', (ev) => {
      const el = fromEvent(ev);
      if (el) hide(el);
    });
    document.addEventListener('focusin', (ev) => {
      const el = fromEvent(ev);
      if (el) show(el);
    });
    document.addEventListener('focusout', (ev) => {
      const el = fromEvent(ev);
      if (el) hide(el);
    });
    return true;
  }

  AGS.ui.tips = { bind, show, hide };
})(globalThis.AGS = globalThis.AGS || {});
