/* Human and decider review panels inside the pause bar. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { state } = AGS.core.store;
  const { NODE_TYPES } = AGS.domain.vocabulary;
  const { render: renderMarkdown } = AGS.core.markdown;
  let fx = {};
  let currentReviewId = null;

  function configure(effects) {
    fx = effects || {};
  }

  /* Both the pause-bar controls and the inline chat card submit through this
     wrapper so accepting in one place resolves the card shown in the other. */
  function submitHumanReview(action, note) {
    const text = note || '';
    if (currentReviewId && AGS.ui.chat && AGS.ui.chat.resolveReview) {
      AGS.ui.chat.resolveReview(currentReviewId, action, text, /reject|deny|refuse/i.test(action));
    }
    currentReviewId = null;
    fx.chooseReview(action, text);
  }

  function hidePause() {
    const bar = document.getElementById('pause-bar');
    if (bar) bar.hidden = true;
    const txt = document.getElementById('pause-text');
    if (txt) txt.textContent = 'Paused';
    toggleReview(false);
    if (AGS.ui.chat && AGS.ui.chat.closePendingReview) AGS.ui.chat.closePendingReview();
    currentReviewId = null;
  }

  function toggleReview(visible) {
    const body = document.getElementById('review-body');
    const actionsEl = document.getElementById('review-actions');
    if (body) {
      body.hidden = !visible;
      if (!visible) body.innerHTML = '';
    }
    if (actionsEl) {
      actionsEl.hidden = !visible;
      if (!visible) actionsEl.innerHTML = '';
    }
  }

  function contentText(value) {
    if (typeof value === 'string') return value.trim();
    if (Array.isArray(value)) return value.map(contentText).filter(Boolean).join('\n');
    if (value && typeof value === 'object') {
      if (typeof value.text === 'string' && value.text.trim()) return value.text.trim();
      if (typeof value.content === 'string' && value.content.trim()) return value.content.trim();
    }
    return '';
  }

  function readableValue(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    try { return JSON.stringify(value); } catch { return String(value); }
  }

  function payloadKey(key) {
    const words = String(key).replace(/[_-]+/g, ' ').trim();
    return words ? words[0].toUpperCase() + words.slice(1) : String(key);
  }

  /* Turn a structured output into readable key/value lines instead of raw
     JSON braces. Arrays become bullets and nested records are indented. */
  function formatPayload(value, depth = 0) {
    const pad = '  '.repeat(depth);
    if (Array.isArray(value)) {
      if (!value.length) return `${pad}(empty)`;
      return value.map((item) => {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const keys = Object.keys(item);
          if (!keys.length) return `${pad}- (empty)`;
          const head = `${payloadKey(keys[0])}: ${readableValue(item[keys[0]])}`;
          const rest = keys.slice(1).map((k) => {
            const v = item[k];
            if (v && typeof v === 'object') {
              return `${pad}  ${payloadKey(k)}:\n${formatPayload(v, depth + 2)}`;
            }
            return `${pad}  ${payloadKey(k)}: ${readableValue(v)}`;
          });
          return `${pad}- ${head}${rest.length ? `\n${rest.join('\n')}` : ''}`;
        }
        return `${pad}- ${readableValue(item)}`;
      }).join('\n');
    }
    if (value && typeof value === 'object') {
      const entries = Object.entries(value).filter(([, v]) => v !== null && v !== undefined);
      if (!entries.length) return `${pad}(empty)`;
      return entries.map(([k, v]) => {
        if (v && typeof v === 'object') {
          return `${pad}${payloadKey(k)}:\n${formatPayload(v, depth + 1)}`;
        }
        return `${pad}${payloadKey(k)}: ${readableValue(v)}`;
      }).join('\n');
    }
    return `${pad}${readableValue(value)}`;
  }

  /* The most readable part of an upstream output: model text (`content`,
     `text`, or the last message), else readable key/value lines. */
  function reviewPayloadText(out) {
    let s = '';
    if (typeof out === 'string') s = out;
    else if (Array.isArray(out)) s = formatPayload(out);
    else if (out && typeof out === 'object') {
      for (const key of ['text', 'content']) {
        const candidate = contentText(out[key]);
        if (candidate) { s = candidate; break; }
      }
      if (!s && Array.isArray(out.messages)) {
        for (let i = out.messages.length - 1; i >= 0 && !s; i -= 1) {
          const m = out.messages[i];
          s = m && typeof m === 'object'
            ? (contentText(m.content) || contentText(m.text))
            : contentText(m);
        }
      }
      if (!s) s = formatPayload(out);
      if (out.truncated) s += '\n\n(truncated)';
    } else if (out !== undefined && out !== null) {
      s = String(out);
    }
    s = (s || '').trim();
    return s.length > 1200 ? `${s.slice(0, 1197)}...` : s;
  }

  function reviewHeader(kicker, title) {
    const head = document.createElement('div');
    head.className = 'review-head';
    const badge = document.createElement('span');
    badge.className = 'review-kicker';
    badge.textContent = kicker;
    const name = document.createElement('div');
    name.className = 'review-title';
    name.textContent = title;
    head.append(badge, name);
    return head;
  }

  /* What the human at `node` is being asked to judge: the run input, then each
     wired-in node's captured output (or why it has none yet). */
  function reviewInputs(node, ctx = {}) {
    const hasSteps = Array.isArray(ctx.steps);
    const steps = hasSteps ? ctx.steps.slice(0, ctx.idx) : [];
    const executedIds = new Set(steps.map((s) => s.node.id));
    const items = [];
    const input = typeof ctx.input === 'string' ? ctx.input.trim() : '';
    if (input) items.push({ label: 'Run input', text: input, muted: false });
    for (const e of state.edges) {
      if (e.to !== node.id) continue;
      const src = state.nodes.find((n) => n.id === e.from);
      if (!src) continue;
      /* Start only emits {status: "started"}, which adds noise to a payload. */
      if (src.type === 'start') continue;
      const label = `${src.config.title} (${NODE_TYPES[src.type].label})`;
      const out = state.nodeOutput[src.id];
      if (out !== undefined) items.push({ label, text: reviewPayloadText(out), muted: false });
      else items.push({
        label,
        text: hasSteps
          ? (executedIds.has(src.id) ? 'ran, but produced no output to show' : 'not yet run (it executes after this pause)')
          : 'no output recorded from this node yet',
        muted: true,
      });
    }
    return items;
  }

  function appendReviewItems(body, items) {
    for (const item of items) {
      const wrap = document.createElement('div');
      wrap.className = 'review-item';
      const src = document.createElement('span');
      src.className = 'review-src';
      src.textContent = item.label;
      const out = document.createElement(item.muted ? 'pre' : 'div');
      if (item.muted) { out.className = 'review-muted'; out.textContent = item.text; }
      else { out.className = 'review-text review-md'; out.innerHTML = renderMarkdown(item.text); }
      wrap.append(src, out);
      body.append(wrap);
    }
  }

  /* Short instruction for the reviewer; a configured prompt wins, else name
     the incoming output they are about to inspect. */
  function reviewBrief(node, items = []) {
    const prompt = String(node.config.prompt || '').trim();
    if (prompt) return prompt;
    const from = items.filter((i) => !i.muted && i.label !== 'Run input').map((i) => i.label);
    return from.length
      ? `Review the output from ${from.join(', ')} before the run continues.`
      : 'Review the run input before the run continues.';
  }

  function renderHumanReview(node, ctx = {}) {
    const body = document.getElementById('review-body');
    const actionsEl = document.getElementById('review-actions');
    if (!body || !actionsEl) return;
    const put = (cls, text, tag = 'div') => {
      const el = document.createElement(tag);
      el.className = cls;
      el.textContent = text;
      return el;
    };
    body.hidden = false;
    actionsEl.hidden = false;
    body.innerHTML = '';
    actionsEl.innerHTML = '';
    body.append(reviewHeader('Human review', node.config.title || 'Review'));
    const items = reviewInputs(node, ctx);
    const brief = reviewBrief(node, items);
    const promptEl = put('review-prompt review-md', '');
    promptEl.innerHTML = renderMarkdown(brief);
    body.append(promptEl);
    currentReviewId = null;
    const actions = (node.config.actions || ['approve']).slice(0, 4);
    if (AGS.ui.chat && AGS.ui.chat.requestReview) {
      currentReviewId = AGS.ui.chat.requestReview({
        title: node.config.title || 'Human review',
        prompt: brief,
        items,
        actions,
        onAction: submitHumanReview,
      });
      if (AGS.ui.chat.switchConsoleTab) AGS.ui.chat.switchConsoleTab('chat');
    }
    if (!items.length) {
      body.append(put('state-note', 'Nothing is wired into this node yet: there is no payload to review.'));
    }
    appendReviewItems(body, items);
    if (node.config.writes && node.config.writes.length) {
      body.append(put('state-note', `The recorded decision is shown at the pause and written to this node's run output; declared writes: ${node.config.writes.join(', ')}.`));
    }
    const note = document.createElement('input');
    note.id = 'review-note';
    note.className = 'review-note-input';
    note.placeholder = 'Reviewer notes (optional)';
    note.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.isComposing) {
        ev.preventDefault();
        submitHumanReview('approve', note.value.trim());
      }
    });
    actionsEl.append(note);
    for (const a of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `btn sm ${a === 'approve' ? 'primary' : 'ghost'}`;
      b.textContent = a.charAt(0).toUpperCase() + a.slice(1);
      b.addEventListener('click', () => submitHumanReview(a, note.value.trim()));
      actionsEl.append(b);
    }
  }

  /* A breakpoint-paused Decider gets a review panel: the recorded decision as
     payload, a label select, and "Override & continue", which re-records the
     decision with overridden: true and re-walks only the remaining steps, so the
     graph continues on the new branch. A reviewer's override supersedes both the
     model's label and its min-confidence gate. */
  function renderDeciderReview(node, ctx) {
    const body = document.getElementById('review-body');
    const actionsEl = document.getElementById('review-actions');
    if (!body || !actionsEl) return;
    const put = (cls, text, tag = 'div') => {
      const el = document.createElement(tag);
      el.className = cls;
      el.textContent = text;
      return el;
    };
    body.hidden = false;
    actionsEl.hidden = false;
    body.innerHTML = '';
    actionsEl.innerHTML = '';
    body.append(reviewHeader('Decision review', node.config.title || 'Decider'));
    if (node.config.question) body.append(put('review-prompt', node.config.question));
    body.append(put('state-note', 'A breakpoint paused the run before this Decider. Continue accepts the recorded decision below; choose another label and click Override & continue to replace it and re-route the remaining graph.'));
    const chosen = ctx.plan ? ctx.plan.decisions[node.id] : null;
    const d = chosen && chosen.d ? chosen.d : { ok: false, reason: 'no recorded decision' };
    const shown = {
      source: chosen ? chosen.source : 'none',
      ms: chosen && chosen.ms != null ? chosen.ms : null,
      label: d.ok ? d.label : null,
      confidence: d.ok && typeof d.confidence === 'number' ? Number(d.confidence.toFixed(4)) : d.ok ? d.confidence : null,
      probabilities: d.ok ? (d.probabilities || null) : null,
    };
    if (!d.ok) shown.error = d.reason;
    if (chosen && !chosen.source) shown.mocked = chosen.reason;
    const gate = node.config.minConfidence || 0;
    if (d.ok && gate > 0 && typeof d.confidence === 'number') shown.below_gate = d.confidence < gate;
    const wrap = document.createElement('div');
    wrap.className = 'review-item';
    const src = document.createElement('span');
    src.className = 'review-src';
    src.textContent = 'Recorded decision';
    const out = document.createElement('pre');
    out.textContent = formatPayload(shown);
    wrap.append(src, out);
    body.append(wrap);
    if (node.config.writes && node.config.writes.length) {
      body.append(put('state-note', `Override re-records ${node.config.writes[0]} and re-routes the steps after this Decider. An overridden decision bypasses the min-confidence gate.`));
    }
    const sel = document.createElement('select');
    sel.id = 'decider-override';
    sel.className = 'review-note-input';
    for (const l of (node.config.labels || []).filter(Boolean)) {
      const o = document.createElement('option');
      o.value = l;
      o.textContent = l;
      if (d.ok && l === d.label) o.selected = true;
      sel.append(o);
    }
    actionsEl.append(sel);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn sm primary';
    btn.textContent = 'Override & continue';
    btn.addEventListener('click', () => fx.chooseDeciderOverride(node, ctx, sel.value));
    actionsEl.append(btn);
  }

  /* A breakpoint stops a run before the marked node without needing a human
     decision. Explain why it stopped, what Continue/Stop do, and show the
     payload waiting at the pause. */
  function renderBreakpointPause(node, ctx = {}) {
    const body = document.getElementById('review-body');
    const actionsEl = document.getElementById('review-actions');
    if (!body || !actionsEl) return;
    const put = (cls, text) => {
      const el = document.createElement('div');
      el.className = cls;
      el.textContent = text;
      return el;
    };
    const fact = (label, text, tone) => {
      const el = document.createElement('div');
      el.className = `bp-fact ${tone}`;
      const head = document.createElement('span');
      head.className = 'bp-fact-label';
      head.textContent = label;
      const detail = document.createElement('div');
      detail.className = 'bp-fact-text';
      detail.textContent = text;
      el.append(head, detail);
      return el;
    };
    const title = node.config.title || node.id;
    const def = NODE_TYPES[node.type] || { label: node.type, desc: '' };
    actionsEl.hidden = true;
    actionsEl.innerHTML = '';
    body.hidden = false;
    body.innerHTML = '';
    body.append(reviewHeader('Paused', `Breakpoint before "${title}"`));
    const explain = document.createElement('div');
    explain.className = 'bp-explain';
    explain.append(
      fact('Why it stopped', `Breakpoint set before the ${def.label} node "${title}".`, 'is-why'),
      fact('Continue', `Runs "${title}" and the rest of the graph.`, 'is-continue'),
      fact('Stop', 'Cancels the run.', 'is-stop'),
    );
    body.append(explain);
    const items = reviewInputs(node, ctx);
    if (!items.length) {
      body.append(put('state-note', 'No input is wired into this node.'));
    } else {
      body.append(put('review-section-label', 'Waiting at this pause'));
      appendReviewItems(body, items);
    }
  }

  function bind() {
    const cont = document.getElementById('pause-continue');
    if (cont) cont.addEventListener('click', () => fx.continueRun());
    const stop = document.getElementById('pause-stop');
    if (stop) stop.addEventListener('click', () => {
      if (state.resume) fx.cancelRun();
    });
  }

  AGS.ui.review = {
    configure,
    hidePause,
    toggleReview,
    reviewPayloadText,
    formatPayload,
    reviewInputs,
    renderHumanReview,
    renderDeciderReview,
    renderBreakpointPause,
    bind,
  };
})(globalThis.AGS = globalThis.AGS || {});
