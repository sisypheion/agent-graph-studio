/* Shared chat transcript storage and legacy migration. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const HISTORY_KEY = 'agent-graph-studio:chat-history:v1';
  const LEGACY_HISTORY_KEYS = [
    'agent-graph-studio:overview-history:v1',
    'agent-graph-studio:agent-history:v1',
  ];
  const SHARE_CHAT_KEY = 'agent-graph-studio:share-chat:v1';
  const HISTORY_MAX_CHARS = 60000;
  const HISTORY_MAX_MESSAGES = 12;

  function isSharedEnabled() {
    try {
      return localStorage.getItem(SHARE_CHAT_KEY) !== '0';
    } catch {
      return true;
    }
  }

  function setSharedEnabled(enabled) {
    try {
      localStorage.setItem(SHARE_CHAT_KEY, enabled ? '1' : '0');
    } catch {
      /* no browser storage available */
    }
  }

  function readRows(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return [];
      const rows = JSON.parse(raw);
      if (!Array.isArray(rows)) return [];
      return rows.filter((row) => row
        && (row.role === 'user' || row.role === 'assistant')
        && typeof row.content === 'string'
        && row.content);
    } catch {
      return [];
    }
  }

  function capRows(rows) {
    const kept = [];
    let chars = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      if (kept.length >= HISTORY_MAX_MESSAGES) break;
      if (kept.length && chars + row.content.length > HISTORY_MAX_CHARS) break;
      kept.unshift(row);
      chars += row.content.length;
    }
    while (kept.length && kept[0].role !== 'user') kept.shift();
    return kept;
  }

  function writeRows(rows) {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(rows));
    } catch {
      /* file:// or private mode: shared memory is best-effort */
    }
  }

  function load() {
    const shared = readRows(HISTORY_KEY);
    if (shared.length) return shared;
    /* Carry the two pre-unification transcripts forward once, then retire them. */
    const legacy = LEGACY_HISTORY_KEYS.flatMap((key) => readRows(key));
    if (legacy.length) {
      writeRows(capRows(legacy));
      try {
        LEGACY_HISTORY_KEYS.forEach((key) => localStorage.removeItem(key));
      } catch {
        /* best-effort migration */
      }
    }
    return capRows(legacy);
  }

  function remember(userText, assistantText) {
    if (!isSharedEnabled()) return;
    const rows = load();
    rows.push(
      { role: 'user', content: userText },
      { role: 'assistant', content: assistantText },
    );
    writeRows(capRows(rows));
  }

  function clear() {
    try {
      [HISTORY_KEY, ...LEGACY_HISTORY_KEYS].forEach((key) => localStorage.removeItem(key));
    } catch {
      /* no browser storage available */
    }
  }

  AGS.ui.chatHistory = {
    isSharedEnabled,
    setSharedEnabled,
    load,
    remember,
    clear,
  };
})(globalThis.AGS = globalThis.AGS || {});
