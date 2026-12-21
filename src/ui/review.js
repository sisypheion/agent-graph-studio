/* Human and decider review panels inside the pause bar. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { state } = AGS.core.store;
  const { NODE_TYPES } = AGS.domain.vocabulary;
  let fx = {};

  function configure(effects) {
    fx = effects || {};
  }

  function hidePause() {
    const bar = document.getElementById('pause-bar');
    if (bar) bar.hidden = true;
    const txt = document.getElementById('pause-text');
    if (txt) txt.textContent = 'Paused';
    toggleReview(false);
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

  /* The most readable line of an upstream output: its text, else the last
     message's content, else pretty JSON. */
  function reviewPayloadText(out) {
    const msg = out && Array.isArray(out.messages) ? out.messages[out.messages.length - 1] : null;
    let s = '';
    if (out && typeof out.text === 'string' && out.text.trim()) s = out.text;
    else if (msg && typeof msg.content === 'string' && msg.content.trim()) s = msg.content;
    else {
      try { s = JSON.stringify(out, null, 1); } catch { s = String(out); }
    }
    s = (s || '').trim();
    return s.length > 420 ? `${s.slice(0, 417)}...` : s;
  }

  /* What the human at `node` is being asked to judge: the run input, then each
     wired-in node's captured output (or why it has none yet). */
  function reviewInputs(node, ctx = {}) {
    const steps = Array.isArray(ctx.steps) ? ctx.steps.slice(0, ctx.idx) : [];
    const executedIds = new Set(steps.map((s) => s.node.id));
    const items = [];
    const input = typeof ctx.input === 'string' ? ctx.input.trim() : '';
    if (input) items.push({ label: 'Run input', text: input, muted: false });
    for (const e of state.edges) {
      if (e.to !== node.id) continue;
      const src = state.nodes.find((n) => n.id === e.from);
      if (!src) continue;
      const label = `${src.config.title} (${NODE_TYPES[src.type].label})`;
      const out = state.nodeOutput[src.id];
      if (out !== undefined) items.push({ label, text: reviewPayloadText(out), muted: false });
      else items.push({
        label,
        text: executedIds.has(src.id) ? 'ran, but produced no output to show' : 'not yet run (it executes after this pause)',
        muted: true,
      });
    }
    return items;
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
    body.append(put('review-title', `Human review: ${node.config.title}`));
    if (node.config.prompt) body.append(put('review-prompt', node.config.prompt));
    const items = reviewInputs(node, ctx);
    if (!items.length) {
      body.append(put('state-note', 'Nothing is wired into this node yet: there is no payload to review.'));
    }
    for (const item of items) {
      const wrap = document.createElement('div');
      wrap.className = 'review-item';
      const src = document.createElement('span');
      src.className = 'review-src';
      src.textContent = item.label;
      const out = document.createElement('pre');
      out.textContent = item.text;
      if (item.muted) out.className = 'review-muted';
      wrap.append(src, out);
      body.append(wrap);
    }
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
        fx.chooseReview('approve', note.value.trim());
      }
    });
    actionsEl.append(note);
    for (const a of (node.config.actions || ['approve']).slice(0, 4)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `btn sm ${a === 'approve' ? 'primary' : 'ghost'}`;
      b.textContent = a.charAt(0).toUpperCase() + a.slice(1);
      b.addEventListener('click', () => fx.chooseReview(a, note.value.trim()));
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
    body.append(put('review-title', `Decision review: ${node.config.title}`));
    if (node.config.question) body.append(put('review-prompt', node.config.question));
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
    out.textContent = JSON.stringify(shown, null, 2);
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
    reviewInputs,
    renderHumanReview,
    renderDeciderReview,
    bind,
  };
})(globalThis.AGS = globalThis.AGS || {});
