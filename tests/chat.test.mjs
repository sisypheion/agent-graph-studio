/* Chat panel rendering, queueing and document separation. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

const AGS = loadStudio(sourceFilesForLayers(['core', 'domain', 'engine', 'ui']));
const { state } = AGS.core.store;
const chat = AGS.ui.chat;
const chatNav = AGS.ui.chatNav;
const chatQueue = AGS.ui.chatQueue;

const elements = {
  'chat-log': {
    innerHTML: '', scrollTop: 0, scrollHeight: 12,
    addEventListener(type, fn) { this._listeners = this._listeners || {}; this._listeners[type] = fn; },
  },
  'chat-nav': { innerHTML: '', addEventListener(type, fn) { this._listener = fn; } },
  'btn-back-chat': { hidden: true, addEventListener(type, fn) { this._listener = fn; } },
  'chat-queue': { hidden: true, innerHTML: '', addEventListener() {} },
  'chat-send': { textContent: '' },
  'chat-input': { value: '' },
  'chat-body': { hidden: false },
  console: { classList: { remove() {}, toggle() {}, add() {} } },
  'console-body': { hidden: false },
  'runs-body': { hidden: true, addEventListener() {}, innerHTML: '' },
  'documents-body': { hidden: true, addEventListener() {}, innerHTML: '' },
  'reports-body': { hidden: true, innerHTML: '' },
};
globalThis.document = {
  getElementById: (id) => elements[id] || null,
  querySelectorAll: () => [],
};

let navBound = false;
function ensureNavBound() {
  if (navBound) return;
  chatNav.bind();
  navBound = true;
}

function resetDom() {
  elements['chat-log'].innerHTML = '';
  elements['chat-nav'].innerHTML = '';
  elements['btn-back-chat'].hidden = true;
  elements['chat-queue'].hidden = true;
  elements['chat-queue'].innerHTML = '';
  elements['chat-send'].textContent = '';
  elements['chat-input'].value = '';
  elements['chat-body'].hidden = false;
  elements['console-body'].hidden = false;
  elements['runs-body'].hidden = true;
  elements['documents-body'].hidden = true;
  elements['reports-body'].hidden = true;
}

function resetChatState() {
  resetDom();
  state.chat = [];
  state.queuedChat = [];
  state.running = false;
  state.runId = 0;
  state.resume = null;
  state.nodes = [];
  state.nodeOutput = {};
  state.reviewDecisions = {};
  state.consoleTab = 'chat';
  state.documents = [];
  AGS.ui.documents.clear();
  chatQueue.clear();
}

async function waitFor(predicate, label) {
  for (let i = 0; i < 1000; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error(`timed out waiting for ${label}`);
}

test('renderChat omits agent outputs and renders only user and final replies', () => {
  resetChatState();
  state.chat = [
    { kind: 'user', text: 'How is the FIRE plan?', t: 1 },
    { kind: 'agent', title: 'FIRE Critic', text: 'Keep six months of cash.', t: 2 },
    { kind: 'assistant', text: 'Final **answer**.', t: 3 },
  ];
  chat.renderChat();
  assert.doesNotMatch(elements['chat-log'].innerHTML, /chat-msg agent/);
  assert.doesNotMatch(elements['chat-log'].innerHTML, /FIRE Critic/);
  assert.match(elements['chat-log'].innerHTML, /chat-msg user/);
  assert.match(elements['chat-log'].innerHTML, /chat-msg assistant/);
  assert.match(elements['chat-log'].innerHTML, /<strong>answer<\/strong>/);
});

test('pushChat keeps agent titles stored but does not render a bubble', () => {
  resetChatState();
  chat.pushChat('agent', 'Rates look elevated.', { title: 'Portfolio Researcher' });
  assert.deepEqual(state.chat[0], {
    kind: 'agent', text: 'Rates look elevated.', title: 'Portfolio Researcher', t: state.chat[0].t,
  });
  assert.doesNotMatch(elements['chat-log'].innerHTML, /Portfolio Researcher/);
  assert.doesNotMatch(elements['chat-log'].innerHTML, /Rates look elevated/);
});

test('queue strip renders escaped items and Remove clears them', () => {
  resetChatState();
  chatQueue.enqueue('Check <unsafe> pricing');
  const box = elements['chat-queue'];
  assert.equal(box.hidden, false);
  assert.match(box.innerHTML, /Queued while the run finishes/);
  assert.match(box.innerHTML, /Interrupt &amp; send/);
  assert.match(box.innerHTML, /Check &lt;unsafe&gt; pricing/);
  assert.doesNotMatch(box.innerHTML, /<unsafe>/);
  chatQueue.remove(state.queuedChat[0].id);
  assert.equal(state.queuedChat.length, 0);
  assert.equal(box.hidden, true);
  assert.equal(box.innerHTML, '');
});

test('sendChat queues while a run is active and clears the composer', () => {
  resetChatState();
  state.running = true;
  elements['chat-input'].value = '  second thought  ';
  chat.sendChat();
  assert.equal(state.queuedChat.length, 1);
  assert.equal(state.queuedChat[0].text, 'second thought');
  assert.equal(elements['chat-input'].value, '');
  assert.equal(state.chat.length, 0);
  assert.equal(elements['chat-send'].textContent, 'Queue');
});

test('requestReview renders an inline approval card and escapes review content', () => {
  resetChatState();
  const id = chat.requestReview({
    title: 'Review <draft>',
    prompt: 'Check "payload" before delivery.',
    items: [
      { label: 'Draft reply', text: '<script>alert(1)</script>', muted: false },
      { label: 'Unwired step', text: 'not yet run', muted: true },
    ],
    actions: ['approve', 'edit', 'reject'],
    onAction: () => {},
  });
  const html = elements['chat-log'].innerHTML;
  assert.ok(id);
  assert.match(html, /Human approval required/);
  assert.match(html, /Review &lt;draft&gt;/);
  assert.match(html, /Check &quot;payload&quot; before delivery\./);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /data-review-action="approve"/);
  assert.match(html, /data-review-action="edit"/);
  assert.match(html, /data-review-action="reject"/);
  assert.match(html, /chat-review-note/);
  assert.ok(html.includes(`data-review-id="${id}"`));
});

test('resolveReview collapses the card to its decision, note and rejected state', () => {
  resetChatState();
  const id = chat.requestReview({
    title: 'Review',
    prompt: 'Check the draft.',
    items: [{ label: 'Draft reply', text: 'Hello', muted: false }],
    actions: ['approve', 'reject'],
    onAction: () => {},
  });
  assert.equal(chat.resolveReview(id, 'reject', 'not <ready>', true), true);
  const message = state.chat.find((m) => m.kind === 'review' && m.review.id === id);
  assert.equal(message.review.status, 'resolved');
  assert.equal(message.review.action, 'reject');
  assert.equal(message.review.note, 'not <ready>');
  assert.equal(message.review.rejected, true);
  const html = elements['chat-log'].innerHTML;
  assert.match(html, /chat-msg review resolved rejected/);
  assert.match(html, /Rejected/);
  assert.match(html, /not &lt;ready&gt;/);
  assert.doesNotMatch(html, /data-review-action/);
  assert.equal(chat.resolveReview(id, 'approve', '', false), false);
});

test('closePendingReview marks an unresolved card closed and clears pending state', () => {
  resetChatState();
  const id = chat.requestReview({
    title: 'Review',
    prompt: 'Check the draft.',
    items: [],
    actions: ['approve'],
    onAction: () => {},
  });
  assert.equal(chat.closePendingReview(), true);
  const message = state.chat.find((m) => m.kind === 'review' && m.review.id === id);
  assert.equal(message.review.status, 'closed');
  assert.match(elements['chat-log'].innerHTML, />Closed</);
  assert.doesNotMatch(elements['chat-log'].innerHTML, /data-review-action/);
  assert.equal(chat.closePendingReview(), false);
});

test('chat shortcuts open Documents and Back to chat returns with the transcript intact', () => {
  resetChatState();
  ensureNavBound();
  const first = AGS.ui.documents.add({ nodeId: 'draft', title: 'Draft answer', text: 'First output' });
  const second = AGS.ui.documents.add({ nodeId: 'end', title: 'Final answer', text: 'Second output' });
  state.chat = [
    { kind: 'user', text: 'Please draft this', t: 1 },
    { kind: 'assistant', text: 'Final answer', t: 3, docs: [first.id, second.id] },
  ];
  chat.renderChat();

  assert.match(elements['chat-nav'].innerHTML, /data-goto-tab="log">Execution</);
  assert.match(elements['chat-nav'].innerHTML, /data-goto-tab="documents">Documents <span class="chat-nav-count">2<\/span>/);
  assert.match(elements['chat-nav'].innerHTML, /data-goto-tab="runs">Runs</);
  assert.match(elements['chat-nav'].innerHTML, /data-goto-tab="reports">Reports</);
  assert.match(elements['chat-log'].innerHTML, /data-chat-doc="/);
  assert.match(elements['chat-log'].innerHTML, /View 2 documents/);

  elements['chat-nav']._listener({
    target: { closest: (sel) => (sel === '[data-goto-tab]' ? { dataset: { gotoTab: 'documents' } } : null) },
    preventDefault() {},
  });
  assert.equal(state.consoleTab, 'documents');
  assert.equal(elements['chat-body'].hidden, true);
  assert.equal(elements['documents-body'].hidden, false);
  assert.equal(elements['btn-back-chat'].hidden, false);
  assert.match(elements['documents-body'].innerHTML, /doc-title">Final answer/);

  elements['btn-back-chat']._listener({ preventDefault() {} });
  assert.equal(state.consoleTab, 'chat');
  assert.equal(elements['chat-body'].hidden, false);
  assert.equal(elements['btn-back-chat'].hidden, true);
  assert.match(elements['chat-log'].innerHTML, /chat-msg assistant/);
  assert.match(elements['chat-log'].innerHTML, /Final answer/);

  elements['chat-log']._listeners.click({
    target: { closest: (sel) => (sel === '[data-chat-doc]' ? { dataset: { chatDoc: second.id } } : null) },
    preventDefault() {},
  });
  assert.equal(state.consoleTab, 'documents');
  assert.equal(elements['documents-body'].hidden, false);
  assert.match(elements['documents-body'].innerHTML, /doc-title">Final answer/);
});

test('chat turn attaches its newly created documents and opens the selected one', async () => {
  resetChatState();
  ensureNavBound();
  const previousLocation = globalThis.location;
  const previousFetch = globalThis.fetch;
  globalThis.location = { protocol: 'http:', hostname: '127.0.0.1' };
  globalThis.fetch = async () => { throw new Error('unexpected fetch'); };
  const earlier = AGS.ui.documents.add({ title: 'Earlier', text: 'Old output' });
  let created = null;
  chat.configure({
    runGraph: async () => {
      created = AGS.ui.documents.add({ nodeId: 'draft', title: 'Draft from chat', text: 'Created during run' });
      state.nodes = [{ id: 'end', type: 'end', config: { title: 'End' } }];
      state.nodeOutput = { end: { text: 'Chat reply' } };
      return { cancelled: false };
    },
  });
  try {
    elements['chat-input'].value = 'Run the draft';
    await chat.sendChat();
    const reply = state.chat.find((m) => m.kind === 'assistant');
    assert.equal(reply.text, 'Chat reply');
    assert.deepEqual(reply.docs, [created.id]);
    assert.ok(!reply.docs.includes(earlier.id));
    assert.match(elements['chat-nav'].innerHTML, /chat-nav-count">2<\/span>/);
    assert.match(elements['chat-log'].innerHTML, new RegExp(`data-chat-doc="${created.id}"`));
    assert.match(elements['chat-log'].innerHTML, /View document/);

    chatNav.go('documents', created.id);
    assert.equal(state.consoleTab, 'documents');
    assert.equal(elements['btn-back-chat'].hidden, false);
    assert.match(elements['documents-body'].innerHTML, /doc-title">Draft from chat/);
  } finally {
    chat.configure({});
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});

test('interruptAndSend drops a stale turn and delivers the queued message', async () => {
  resetChatState();
  const previousLocation = globalThis.location;
  const previousFetch = globalThis.fetch;
  globalThis.location = { protocol: 'http:', hostname: '127.0.0.1' };
  globalThis.fetch = async () => { throw new Error('unexpected fetch'); };
  const runs = [];
  const interrupts = [];
  let resolveFirst = null;
  chat.configure({
    runGraph: (opts) => {
      runs.push(opts);
      if (runs.length === 1) {
        state.running = true;
        return new Promise((resolve) => { resolveFirst = resolve; });
      }
      state.running = false;
      state.nodes = [{ id: 'end', type: 'end', config: { title: 'End' }, output: 'Queued reply' }];
      state.nodeOutput = { end: { output: 'Queued reply' } };
      return Promise.resolve({ cancelled: false });
    },
    interruptRun: (quiet) => {
      interrupts.push(quiet);
      state.running = false;
      if (resolveFirst) resolveFirst({ cancelled: true });
    },
  });
  try {
    elements['chat-input'].value = 'first question';
    const firstTurn = chat.sendChat();
    assert.equal(runs.length, 1);
    elements['chat-input'].value = 'queued question';
    chat.sendChat();
    assert.equal(state.queuedChat.length, 1);
    assert.equal(elements['chat-send'].textContent, 'Queue');
    await chat.interruptAndSend();
    await waitFor(
      () => state.chat.some((m) => m.kind === 'assistant' && m.text === 'Queued reply'),
      'queued reply',
    );
    await firstTurn;
    assert.equal(runs.length, 2);
    assert.deepEqual(interrupts, [true]);
    assert.equal(state.queuedChat.length, 0);
    assert.equal(elements['chat-queue'].hidden, true);
    assert.equal(elements['chat-send'].textContent, 'Send');
    assert.deepEqual(
      state.chat.filter((m) => m.kind === 'user').map((m) => m.text),
      ['first question', 'queued question'],
    );
    assert.equal(state.chat.some((m) => m.kind === 'system'), false);
    assert.equal(state.chat.filter((m) => m.kind === 'assistant').length, 1);
  } finally {
    chat.configure({});
    state.running = false;
    state.queuedChat = [];
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});

test('onRunFinished drains queued chat after a run ends', async () => {
  resetChatState();
  const previousLocation = globalThis.location;
  delete globalThis.location;
  const planned = [];
  chat.configure({
    planRun: async (input) => {
      planned.push(input);
      return {
        steps: [{ node: { id: 'end', config: { title: 'End' } } }],
        decisions: {},
      };
    },
    executePlan: async () => {
      state.nodeOutput = { end: { text: 'Drained answer' } };
      return { cancelled: false };
    },
    finishRun: () => { state.running = false; },
    chatReply: () => 'fallback',
  });
  try {
    chatQueue.enqueue('queued after manual run');
    chat.onRunFinished();
    await waitFor(
      () => state.chat.some((m) => m.kind === 'assistant' && m.text === 'Drained answer'),
      'drained answer',
    );
    assert.deepEqual(planned, ['queued after manual run']);
    assert.equal(state.queuedChat.length, 0);
  } finally {
    chat.configure({});
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
});
