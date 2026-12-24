/* Graph-level clarification pause: collect answers, Unknown or Skip and resume. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { state } = AGS.core.store;
  let fx = { chooseAsk() {}, saveMemory: async () => {}, log() {}, toast() {} };
  function configure(effects = {}) { fx = { ...fx, ...effects }; }
  let bound = false;
  let activeNode = null;
  let activeQuestions = [];

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function normalizeQuestion(q, i) {
    if (typeof q === 'string') return { id: q, field: q, text: q, why: '', durable: false, kind: 'note', key: q };
    if (!q || typeof q !== 'object') return { id: `q${i}`, field: `q${i}`, text: `Question ${i + 1}`, why: '', durable: false, kind: 'note', key: `q${i}` };
    const field = q.field || q.id || `q${i}`;
    return {
      id: q.id || field,
      field,
      text: q.text || field.replace(/_/g, ' '),
      why: q.why || '',
      durable: !!q.durable,
      kind: q.kind || 'note',
      key: q.key || field,
    };
  }

  function visibleQuestions(node, ctx) {
    const raw = (ctx && Array.isArray(ctx.questions) && ctx.questions.length ? ctx.questions : null)
      || (node && node.config && Array.isArray(node.config.questions) ? node.config.questions : []);
    return raw.slice(0, 3).map(normalizeQuestion);
  }

  function render(node, ctx = {}) {
    const body = document.getElementById('review-body');
    const actions = document.getElementById('review-actions');
    if (!body || !actions) return;
    activeNode = node;
    body.hidden = false;
    actions.hidden = false;
    body.innerHTML = '';
    actions.innerHTML = '';
    const head = el('div', 'review-head');
    head.append(el('span', 'review-kicker', 'Clarification'), el('div', 'review-title', node.config.title || 'Ask user'));
    body.append(head);
    body.append(el('div', 'state-note', 'Answer what you can. Unknown and Skip are recorded for this run only. Nothing is saved to local memory unless you tick Remember and submit.'));
    const questions = visibleQuestions(node, ctx);
    activeQuestions = questions;
    if (!questions.length) {
      body.append(el('div', 'state-note', 'No questions were supplied; Continue records a skipped clarification.'));
    }
    const form = el('div', 'ask-form');
    questions.forEach((q, i) => {
      const card = el('div', 'ask-card');
      card.dataset.field = q.field;
      card.dataset.index = String(i);
      const label = el('label', 'ask-label', q.text);
      card.append(label);
      if (q.why) card.append(el('div', 'state-note', q.why));
      const input = el('textarea', 'ask-input');
      input.rows = 2;
      input.dataset.askValue = String(i);
      input.placeholder = 'Your answer';
      card.append(input);
      const row = el('div', 'ask-row');
      const sel = el('select', 'ask-status');
      sel.dataset.askStatus = String(i);
      sel.append(new Option('Answered', 'answered'), new Option("I don't know", 'unknown'), new Option('Skip', 'skipped'));
      sel.addEventListener('change', () => { input.disabled = sel.value !== 'answered'; });
      row.append(sel);
      if (q.durable) {
        const lab = el('label', 'ask-remember');
        const cb = el('input');
        cb.type = 'checkbox';
        cb.checked = false;
        cb.dataset.askRemember = String(i);
        lab.append(cb, document.createTextNode(' Remember this answer'));
        row.append(lab);
      }
      card.append(row);
      form.append(card);
    });
    body.append(form);
    const btn = el('button', 'btn primary sm', 'Submit answers');
    btn.id = 'ask-submit';
    btn.type = 'button';
    actions.append(btn);
    btn.addEventListener('click', () => submit());
    const cont = document.getElementById('pause-continue');
    if (cont) cont.textContent = 'Submit answers';
  }

  function submit() {
    const node = activeNode;
    if (!node) return;
    const body = document.getElementById('review-body');
    const questions = body ? [...body.querySelectorAll('.ask-card')].map((card) => {
      const i = Number(card.dataset.index);
      return activeQuestions[i] || { field: card.dataset.field, id: card.dataset.field, key: card.dataset.field, text: card.querySelector('.ask-label')?.textContent || '', durable: false };
    }) : [];
    const answers = {};
    const remember = [];
    if (body) {
      body.querySelectorAll('.ask-card').forEach((card) => {
        const i = Number(card.dataset.index);
        const q = questions[i] || { field: card.dataset.field, key: card.dataset.field, durable: false };
        const statusEl = card.querySelector('.ask-status');
        const input = card.querySelector('.ask-input');
        const status = statusEl ? statusEl.value : 'answered';
        const value = input ? input.value.trim() : '';
        const finalStatus = status === 'answered' && !value ? 'skipped' : status;
        answers[q.field || q.id || q.key] = finalStatus === 'answered'
          ? { status: 'answered', value }
          : { status: finalStatus };
        const cb = card.querySelector('[data-ask-remember]');
        if (cb && cb.checked && finalStatus === 'answered' && value) {
          remember.push({
            kind: q.kind || 'note',
            key: q.key || q.field || q.id,
            value,
            label: q.text || q.field || q.id,
            source: 'question_answer',
          });
        }
      });
    }
    fx.chooseAsk(answers, remember);
    if (remember.length) {
      Promise.resolve(fx.saveMemory(remember)).catch((err) => {
        fx.log(`Memory save failed: ${err && err.message ? err.message : err}`, 'error');
        fx.toast('Memory save failed', true);
      });
    }
    const cont = document.getElementById('pause-continue');
    if (cont) cont.textContent = 'Continue';
  }

  function bind() {
    if (bound) return;
    bound = true;
  }

  AGS.ui.ask = { configure, render, submit, bind };
})(globalThis.AGS = globalThis.AGS || {});
