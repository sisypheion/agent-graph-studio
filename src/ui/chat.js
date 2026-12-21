/* Chat panel and console tab state. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { esc } = AGS.core.util;
  const { state } = AGS.core.store;
  const dom = AGS.core.dom;
  const consoleUi = AGS.ui.console;
  let fx = {};

  function configure(effects) {
    fx = effects || {};
  }

  function pushChat(kind, text) {
    state.chat.push({ kind, text, t: Date.now() });
    if (state.chat.length > 120) state.chat.shift();
    renderChat();
  }

  function renderChat() {
    const log = document.getElementById('chat-log');
    if (!log) return;
    if (!state.chat.length) {
      log.innerHTML = '    <div class="chat-empty">Send a message. Decider nodes classify through the local System-One bridge when the pinned model is installed; the keyword table steps in when it is not.<br>The execution log records every step.</div>';
      return;
    }
    log.innerHTML = state.chat.map((m) => `<div class="chat-msg ${m.kind}">${esc(m.text)}</div>`).join('');
    log.scrollTop = log.scrollHeight;
  }

  async function sendChat() {
    if (state.running) { consoleUi.toast('A run is in progress', true); return; }
    const inputEl = document.getElementById('chat-input');
    const input = inputEl ? inputEl.value.trim() : '';
    if (!input) return;
    inputEl.value = '';
    state.lastMessage = input;
    switchConsoleTab('chat');
    pushChat('user', input);
    const plan = await fx.planRun(input);
    if (plan.error) { pushChat('system', plan.error); return; }
    pushChat('trace', `run: ${plan.steps.map((s) => s.node.config.title).join(' -> ')}`);
    const dec = Object.values(plan.decisions || {})[0];
    if (dec) {
      pushChat('trace', `decider: ${dec.source === 'systemone' ? `systemone (${dec.ms} ms)` : `keyword table (${dec.reason})`}`);
    }
    consoleUi.openConsole();
    const res = await fx.executePlan(plan, { input, chat: true, speed: 420 });
    fx.finishRun();
    if (res.cancelled) { pushChat('system', 'Run stopped.'); return; }
    const last = [...plan.steps].reverse().map((s) => state.nodeOutput[s.node.id]).find((o) => o && o.text);
    pushChat('assistant', (last && last.text) || fx.chatReply(input));
  }

  function switchConsoleTab(tab) {
    state.consoleTab = tab === 'chat' ? 'chat' : 'log';
    const logBody = dom.consoleBodyEl;
    const chatBody = document.getElementById('chat-body');
    document.querySelectorAll('.console-tab').forEach((b) => b.classList.toggle('active', b.dataset.ctab === state.consoleTab));
    if (logBody) logBody.hidden = state.consoleTab !== 'log';
    if (chatBody) chatBody.hidden = state.consoleTab !== 'chat';
    if (state.consoleTab === 'chat') renderChat();
  }

  function bind() {
    document.querySelectorAll('.console-tab').forEach((b) => {
      b.addEventListener('click', () => {
        consoleUi.openConsole();
        switchConsoleTab(b.dataset.ctab);
      });
    });
    const send = document.getElementById('chat-send');
    if (send) send.addEventListener('click', sendChat);
    const input = document.getElementById('chat-input');
    if (input) input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); sendChat(); }
    });
  }

  AGS.ui.chat = { configure, pushChat, renderChat, sendChat, switchConsoleTab, bind };
})(globalThis.AGS = globalThis.AGS || {});
