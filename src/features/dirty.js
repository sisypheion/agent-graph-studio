/* Dirty-dot machine (topbar, step 3 of the 2026-12-25 topbar redesign).
   Amber: edited (any autosave write since the last deliberate durable write).
   Green: clean at the durable write itself. Hidden: untouched session.
   Durable writes are Library snapshots, library downloads, served save-back
   and export downloads. Autosave alone never clears the dot. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};

  let lastWrite = null; // { where, at } of the last deliberate durable write
  let dirty = false;

  function dot() { return document.getElementById('graph-dirtydot'); }

  function render() {
    const d = dot();
    if (!d) return;
    d.classList.toggle('on', dirty);
    d.classList.toggle('saved', !dirty && !!lastWrite);
    const when = lastWrite
      ? `${lastWrite.where}, ${new Date(lastWrite.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      : 'no durable write yet';
    d.setAttribute('data-tip', dirty
      ? `Edited since last durable write (${when}) — autosave is current`
      : `Autosave is current; last durable write: ${when}`);
  }

  function markDirty() {
    dirty = true;
    render();
  }

  function markClean(where) {
    dirty = false;
    lastWrite = { where: String(where || 'write'), at: Date.now() };
    render();
  }

  function bind() {
    AGS.core.store.setDirtyHook(() => markDirty());
    render();
  }

  AGS.features.dirty = { markDirty, markClean, bind };
})(globalThis.AGS = globalThis.AGS || {});
