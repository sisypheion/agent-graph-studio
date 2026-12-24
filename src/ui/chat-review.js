/* Inline human approval cards shown in the Chat transcript. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { esc } = AGS.core.util;
  const { render: renderMarkdown } = AGS.core.markdown;
  const { state } = AGS.core.store;
  let reviewSeq = 0;
  let pendingReview = null;

  function actionLabel(action) {
    const key = String(action || '').toLowerCase();
    if (key === 'approve' || key === 'accept') return 'Approved';
    if (key === 'reject' || key === 'deny' || key === 'refuse') return 'Rejected';
    if (key === 'edit' || key === 'revise') return 'Edited';
    const s = String(action || '');
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Resolved';
  }

  function html(message) {
    const r = message.review || {};
    const title = esc(String(r.title || 'Human review'));
    const status = String(r.status || 'pending');
    if (status === 'pending') {
      const prompt = r.prompt
        ? `<div class="chat-review-prompt review-md">${renderMarkdown(String(r.prompt))}</div>` : '';
      const items = Array.isArray(r.items) && r.items.length
        ? `<div class="chat-review-items">` + r.items.map((item) => {
          const muted = item && item.muted ? ' muted' : '';
          const text = String((item && item.text) || '');
          const body = item && item.muted
            ? `<pre>${esc(text)}</pre>`
            : `<div class="chat-review-text review-md">${renderMarkdown(text)}</div>`;
          return `<div class="chat-review-item${muted}">`
            + `<span class="chat-review-src">${esc(String((item && item.label) || ''))}</span>`
            + body
            + `</div>`;
        }).join('') + `</div>`
        : '<div class="chat-review-prompt">Nothing is wired into this node yet: there is no payload to review.</div>';
      const actions = Array.isArray(r.actions) ? r.actions : [];
      const actionHtml = actions.map((a) => {
        const cls = a === 'approve' ? 'primary' : 'ghost';
        const label = String(a || '');
        const shown = label ? label.charAt(0).toUpperCase() + label.slice(1) : '';
        return `<button type="button" class="btn sm ${cls}" data-review-action="${esc(label)}">${esc(shown)}</button>`;
      }).join('');
      return `<div class="chat-msg review pending" data-review-id="${esc(String(r.id || ''))}">`
        + `<div class="chat-review-head"><span class="chat-review-kicker">Human approval required</span></div>`
        + `<div class="chat-review-title">${title}</div>`
        + prompt + items
        + `<input class="review-note-input chat-review-note" placeholder="Reviewer notes (optional)" aria-label="Reviewer notes">`
        + `<div class="chat-review-actions">${actionHtml}</div>`
        + `</div>`;
    }
    const rejected = r.rejected ? ' rejected' : '';
    const label = status === 'closed' ? 'Closed' : actionLabel(r.action);
    const note = r.note
      ? `<div class="chat-review-result-note">${esc(String(r.note))}</div>` : '';
    return `<div class="chat-msg review resolved${rejected}" data-review-id="${esc(String(r.id || ''))}">`
      + `<div class="chat-review-head">`
      + `<span class="chat-review-kicker">Human approval</span>`
      + `<span class="chat-review-status">${esc(label)}</span>`
      + `</div>`
      + `<div class="chat-review-title">${title}</div>`
      + note
      + `</div>`;
  }

  /* A paused human node asks for approval inline in the transcript. The
     pause bar keeps its own copy, but both resolve the same card. */
  function requestReview(request = {}, render) {
    if (pendingReview) closePendingReview(render);
    const actions = Array.isArray(request.actions) && request.actions.length
      ? request.actions.map(String) : ['approve'];
    const id = `review-${++reviewSeq}`;
    const message = {
      kind: 'review',
      text: `${request.title || 'Human review'} approval requested`,
      review: {
        id,
        title: String(request.title || 'Human review'),
        prompt: String(request.prompt || ''),
        items: Array.isArray(request.items) ? request.items.map((item) => ({
          label: String((item && item.label) || ''),
          text: String((item && item.text) || ''),
          muted: !!(item && item.muted),
        })) : [],
        actions,
        status: 'pending',
        action: '',
        note: '',
        rejected: false,
      },
      t: Date.now(),
    };
    state.chat.push(message);
    if (state.chat.length > 120) state.chat.shift();
    pendingReview = {
      id,
      onAction: typeof request.onAction === 'function' ? request.onAction : null,
      defaultAction: actions.includes('approve') ? 'approve' : actions[0],
    };
    if (typeof render === 'function') render();
    return id;
  }

  function resolveReview(id, action, note, rejected = false, render) {
    if (pendingReview && pendingReview.id === id) pendingReview = null;
    const message = state.chat.find((m) => m.kind === 'review' && m.review && m.review.id === id);
    if (!message || message.review.status !== 'pending') return false;
    message.review.status = 'resolved';
    message.review.action = String(action || '');
    message.review.note = String(note || '');
    message.review.rejected = !!rejected;
    if (typeof render === 'function') render();
    return true;
  }

  function closePendingReview(render) {
    if (!pendingReview) return false;
    const id = pendingReview.id;
    pendingReview = null;
    const message = state.chat.find((m) => m.kind === 'review' && m.review && m.review.id === id);
    if (!message || message.review.status !== 'pending') return false;
    message.review.status = 'closed';
    if (typeof render === 'function') render();
    return true;
  }

  function reset() {
    pendingReview = null;
  }

  function onClick(ev) {
    const btn = ev.target && typeof ev.target.closest === 'function'
      ? ev.target.closest('[data-review-action]') : null;
    if (!btn) return;
    const card = typeof btn.closest === 'function' ? btn.closest('[data-review-id]') : null;
    if (!card || !pendingReview || pendingReview.id !== card.dataset.reviewId) return;
    if (!pendingReview.onAction) return;
    const noteEl = typeof card.querySelector === 'function' ? card.querySelector('.chat-review-note') : null;
    const note = noteEl && typeof noteEl.value === 'string' ? noteEl.value.trim() : '';
    pendingReview.onAction(btn.dataset.reviewAction, note);
  }

  function onKeydown(ev) {
    if (ev.key !== 'Enter' || ev.isComposing) return;
    const target = ev.target;
    if (!target || !target.classList || !target.classList.contains('chat-review-note')) return;
    const card = typeof target.closest === 'function' ? target.closest('[data-review-id]') : null;
    if (!card || !pendingReview || pendingReview.id !== card.dataset.reviewId) return;
    if (!pendingReview.onAction) return;
    ev.preventDefault();
    const note = typeof target.value === 'string' ? target.value.trim() : '';
    pendingReview.onAction(pendingReview.defaultAction, note);
  }

  function bind(log) {
    if (!log || !log.addEventListener) return;
    log.addEventListener('click', onClick);
    log.addEventListener('keydown', onKeydown);
  }

  AGS.ui.chatReview = {
    html,
    requestReview,
    resolveReview,
    closePendingReview,
    reset,
    bind,
  };
})(globalThis.AGS = globalThis.AGS || {});
