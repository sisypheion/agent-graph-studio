/* Human review stays available in both the Chat card and the review panel. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

const AGS = loadStudio(sourceFilesForLayers(['core', 'domain', 'engine', 'ui']));
const { state } = AGS.core.store;
const chat = AGS.ui.chat;
const chatReview = AGS.ui.chatReview;
const review = AGS.ui.review;

class FakeEl {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.children = [];
    this.listeners = {};
    this.className = '';
    this.textContent = '';
    this.hidden = false;
    this.value = '';
    this._html = '';
  }
  set innerHTML(value) {
    this._html = String(value);
    if (!this._html) this.children = [];
  }
  get innerHTML() { return this._html; }
  append(...nodes) { this.children.push(...nodes); }
  addEventListener(type, fn) { this.listeners[type] = fn; }
}

const ids = [
  'review-body', 'review-actions', 'pause-bar', 'pause-text',
  'chat-body', 'chat-log', 'chat-queue', 'chat-nav', 'btn-back-chat',
  'console-body', 'runs-body', 'documents-body', 'reports-body', 'chat-send', 'chat-input',
];
const els = Object.fromEntries(ids.map((id) => [id, new FakeEl()]));
els.console = new FakeEl();

globalThis.document = {
  getElementById: (id) => els[id] || null,
  querySelectorAll: () => [],
  createElement: (tag) => new FakeEl(tag),
};

chatReview.bind(els['chat-log']);

function resetReviewState() {
  state.chat = [];
  state.nodes = [
    { id: 'draft', type: 'llm', config: { title: 'Draft' } },
    { id: 'review', type: 'human', config: { title: 'Review', prompt: 'Check the draft', actions: ['approve', 'edit', 'reject'] } },
  ];
  state.edges = [{ from: 'draft', to: 'review' }];
  state.nodeOutput = { draft: { text: 'Draft output' } };
  state.consoleTab = 'chat';
  state.resume = null;
  AGS.ui.chatReview.reset();
  els['review-body'].innerHTML = '';
  els['review-actions'].innerHTML = '';
}

test('Chat card and review panel expose approval actions and cross-resolve', () => {
  resetReviewState();
  const choices = [];
  review.configure({ chooseReview: (action, note) => choices.push({ action, note }) });
  const node = state.nodes[1];
  const ctx = { input: 'Show me the draft', steps: [{ node: state.nodes[0] }], idx: 1 };

  review.renderHumanReview(node, ctx);
  assert.equal(state.consoleTab, 'chat');
  const firstCard = state.chat.find((m) => m.kind === 'review');
  assert.equal(firstCard.review.status, 'pending');
  assert.equal(firstCard.review.title, 'Review');
  assert.deepEqual(
    els['review-actions'].children.filter((c) => c.tagName === 'button').map((c) => c.textContent),
    ['Approve', 'Edit', 'Reject'],
  );
  const firstHtml = chatReview.html(firstCard);
  assert.match(firstHtml, /data-review-action="approve"/);
  assert.match(firstHtml, /data-review-action="edit"/);
  assert.match(firstHtml, /data-review-action="reject"/);

  const cardId = firstCard.review.id;
  const card = {
    dataset: { reviewId: cardId },
    querySelector: (sel) => (sel === '.chat-review-note' ? { value: 'approve from chat' } : null),
  };
  const chatButton = {
    dataset: { reviewAction: 'approve' },
    closest: (sel) => {
      if (sel === '[data-review-action]') return chatButton;
      if (sel === '[data-review-id]') return card;
      return null;
    },
  };
  els['chat-log'].listeners.click({ target: chatButton });
  assert.equal(firstCard.review.status, 'resolved');
  assert.equal(firstCard.review.action, 'approve');
  assert.equal(firstCard.review.note, 'approve from chat');
  assert.deepEqual(choices, [{ action: 'approve', note: 'approve from chat' }]);

  review.renderHumanReview(node, ctx);
  const secondCard = state.chat.filter((m) => m.kind === 'review').at(-1);
  assert.equal(secondCard.review.status, 'pending');
  const reject = els['review-actions'].children.find((c) => c.textContent === 'Reject');
  els['review-actions'].children[0].value = 'reject from panel';
  reject.listeners.click({ preventDefault() {} });

  assert.equal(secondCard.review.status, 'resolved');
  assert.equal(secondCard.review.action, 'reject');
  assert.equal(secondCard.review.rejected, true);
  assert.equal(secondCard.review.note, 'reject from panel');
  assert.deepEqual(choices[1], { action: 'reject', note: 'reject from panel' });
});

test('review payloads show model text instead of raw JSON', () => {
  assert.equal(
    review.reviewPayloadText({ content: 'The drafted reply.', steps: 2 }),
    'The drafted reply.',
  );
  const truncated = review.reviewPayloadText({ content: 'Short.', truncated: true });
  assert.equal(truncated, 'Short.\n\n(truncated)');
  const structured = review.reviewPayloadText({
    file: 'data/inbox.txt',
    templates: ['research', 'policy'],
    status: 'ok',
  });
  assert.equal(structured, 'File: data/inbox.txt\nTemplates:\n  - research\n  - policy\nStatus: ok');
  assert.doesNotMatch(structured, /[{}]/);
});

test('review payload omits Start status and keeps upstream outputs', () => {
  resetReviewState();
  state.nodes = [
    { id: 'start', type: 'start', config: { title: 'Start' } },
    { id: 'draft', type: 'llm', config: { title: 'Draft' } },
    { id: 'review', type: 'human', config: { title: 'Review', prompt: 'Check', actions: ['approve'] } },
  ];
  state.edges = [
    { from: 'start', to: 'draft' },
    { from: 'draft', to: 'review' },
  ];
  state.nodeOutput = {
    start: { status: 'started' },
    draft: { content: 'Draft reply' },
  };
  const ctx = { input: 'Show me the draft', steps: [{ node: state.nodes[0] }, { node: state.nodes[1] }], idx: 1 };
  const items = review.reviewInputs(state.nodes[2], ctx);
  assert.deepEqual(items.map((i) => i.label), ['Run input', 'Draft (LLM)']);
  assert.equal(items[1].text, 'Draft reply');
});

test('human review renders markdown for prompt and payload in panel and chat card', () => {
  resetReviewState();
  state.nodes[1].config.prompt = 'Check **the draft**';
  state.nodeOutput.draft = { text: '## Draft\n\n- **safe** reply\n- `next step`' };
  const ctx = { input: 'Show me the draft', steps: [{ node: state.nodes[0] }], idx: 1 };
  review.renderHumanReview(state.nodes[1], ctx);
  const panel = els['review-body'].children.map((el) => flattenHtml(el)).join('\n');
  function flattenHtml(el) {
    return [el.className, el.innerHTML, ...(el.children || []).map(flattenHtml)].join(' ');
  }
  assert.match(panel, /review-prompt review-md/);
  assert.match(panel, /<strong>the draft<\/strong>/);
  assert.match(panel, /review-text review-md/);
  assert.match(panel, /<div class="md-h md-h2">Draft<\/div>/);
  assert.match(panel, /<strong>safe<\/strong> reply/);
  assert.match(panel, /<code>next step<\/code>/);
  assert.doesNotMatch(panel, /## Draft|\*\*safe\*\*/);
  const card = state.chat.find((m) => m.kind === 'review');
  const html = chatReview.html(card);
  assert.match(html, /chat-review-prompt review-md/);
  assert.match(html, /<strong>the draft<\/strong>/);
  assert.match(html, /chat-review-text review-md/);
  assert.match(html, /<strong>safe<\/strong> reply/);
  assert.doesNotMatch(html, /## Draft|\*\*safe\*\*|`next step`/);
});

test('human review without a prompt shows a short brief naming what to review', () => {
  resetReviewState();
  state.nodes[1].config.prompt = '';
  state.nodeOutput.draft = { text: 'Draft output' };
  const ctx = { input: 'Show me the draft', steps: [{ node: state.nodes[0] }], idx: 1 };
  review.renderHumanReview(state.nodes[1], ctx);
  const brief = 'Review the output from Draft (LLM) before the run continues.';
  const panel = els['review-body'].children
    .map((el) => [el.className, el.innerHTML, ...(el.children || []).map((c) => c.innerHTML)].join(' '))
    .join('\n');
  assert.match(panel, /Review the output from Draft \(LLM\) before the run continues\./);
  const card = state.chat.find((m) => m.kind === 'review');
  assert.equal(card.review.prompt, brief);
  assert.match(chatReview.html(card), /Review the output from Draft \(LLM\) before the run continues\./);
});

test('breakpoint pause explains why it stopped and what Continue and Stop do', () => {
  resetReviewState();
  const node = state.nodes[0];
  review.renderBreakpointPause(node, { input: 'Show me the draft', steps: [{ node }], idx: 0 });
  assert.equal(els['review-body'].hidden, false);
  assert.equal(els['review-actions'].hidden, true);
  assert.equal(els['review-actions'].children.length, 0);
  const flatten = (el) => [el.className, el.textContent, el.innerHTML, ...(el.children || []).map(flatten)].join(' ');
  const text = els['review-body'].children.map(flatten).join('\n');
  assert.match(text, /review-kicker Paused/);
  assert.match(text, /Breakpoint before "Draft"/);
  assert.match(text, /Why it stopped/);
  assert.match(text, /Breakpoint set before the LLM node "Draft"\./);
  assert.match(text, /Continue/);
  assert.match(text, /Runs "Draft" and the rest of the graph\./);
  assert.match(text, /Stop/);
  assert.match(text, /Cancels the run\./);
  assert.doesNotMatch(text, /Pause before this node/);
  assert.doesNotMatch(text, /future runs/);
  assert.match(text, /Waiting at this pause/);
  assert.match(text, /Run input/);
  assert.match(text, /Show me the draft/);
});
