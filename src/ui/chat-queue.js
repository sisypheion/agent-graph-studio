/* Queue strip for messages composed while a run is active. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { esc } = AGS.core.util;
  const { state } = AGS.core.store;
  let seq = 0;

  function list() {
    if (!Array.isArray(state.queuedChat)) state.queuedChat = [];
    return state.queuedChat;
  }

  function enqueue(text) {
    const item = { id: `q-${Date.now().toString(36)}-${++seq}`, text, t: Date.now() };
    list().push(item);
    render();
    return item;
  }

  function remove(id) {
    state.queuedChat = list().filter((item) => item.id !== id);
    render();
  }

  function shift() {
    return list().shift() || null;
  }

  function clear() {
    state.queuedChat = [];
    render();
  }

  function render() {
    const box = document.getElementById('chat-queue');
    if (!box) return;
    const queue = list();
    if (!queue.length) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    const items = queue.map((item) => `<div class="chat-queue-item">`
      + `<span class="chat-queue-text" title="${esc(item.text)}">${esc(item.text)}</span>`
      + `<button type="button" class="btn ghost sm" data-queue-action="remove" data-queue-id="${esc(item.id)}">Remove</button>`
      + `</div>`).join('');
    box.hidden = false;
    box.innerHTML = `<div class="chat-queue-head"><span>Queued while the run finishes</span>`
      + `<button type="button" class="btn primary sm" data-queue-action="interrupt">Interrupt &amp; send</button></div>`
      + items;
  }

  function bind(onInterrupt) {
    const box = document.getElementById('chat-queue');
    if (!box || !box.addEventListener) return;
    box.addEventListener('click', (ev) => {
      const btn = ev.target && typeof ev.target.closest === 'function'
        ? ev.target.closest('[data-queue-action]') : null;
      if (!btn || !btn.dataset) return;
      const action = btn.dataset.queueAction;
      if (action === 'interrupt') {
        if (onInterrupt) onInterrupt();
        return;
      }
      if (action === 'remove') remove(btn.dataset.queueId || '');
    });
  }

  AGS.ui.chatQueue = { list, enqueue, remove, shift, clear, render, bind };
})(globalThis.AGS = globalThis.AGS || {});
