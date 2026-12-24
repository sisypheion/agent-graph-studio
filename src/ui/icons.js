/* Palette/node icon markup, keyed by node type. */
(function (AGS) {
  'use strict';

  const ICONS = {
    start: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.3v13.4L18.5 12 8 5.3z"/></svg>',
    decider: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="7.6"/><path d="M12 12l4.2-3.2"/><path d="M7.8 9.4h.9M15.3 9.4h.9M12 16.2h.01"/></svg>',
    llm: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M12 3.2l1.85 4.5 4.5 1.85-4.5 1.85L12 15.9l-1.85-4.5-4.5-1.85 4.5-1.85L12 3.2z"/><path d="M18.2 15.4l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z"/></svg>',
    agent: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="4.6" y="7.2" width="14.8" height="11.6" rx="3"/><circle cx="9.7" cy="13" r="1.15" fill="currentColor" stroke="none"/><circle cx="14.3" cy="13" r="1.15" fill="currentColor" stroke="none"/><path d="M12 3.6v3.6"/></svg>',
    tool: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M13.2 3.2L5.4 13.1h4.8l-1 7.7 7.9-10h-5l1.1-7.6z"/></svg>',
    router: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="5.2" cy="12" r="1.7"/><circle cx="18.8" cy="6.2" r="1.7"/><circle cx="18.8" cy="17.8" r="1.7"/><path d="M6.8 11.2l10.4-4.2M6.8 12.8l10.4 4.2"/></svg>',
    human: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="12" cy="8" r="3.1"/><path d="M5.4 19.4a6.6 6.6 0 0113.2 0"/></svg>',
    memory: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><ellipse cx="12" cy="6.1" rx="6" ry="2.6"/><path d="M6 6.1v11.8c0 1.45 2.7 2.6 6 2.6s6-1.15 6-2.6V6.1"/><path d="M6 12c0 1.45 2.7 2.6 6 2.6s6-1.15 6-2.6"/></svg>',
    end: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="7.4"/><path d="M8.5 12.2l2.4 2.4 4.7-5.1"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3.4h7.2L18.6 8v12.6H7z"/><path d="M14 3.4V8h4.6"/><path d="M9.4 12.2h6"/><path d="M9.4 15.4h6"/><path d="M9.4 18.2h3.4"/></svg>',
    recall: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4.4 7.2h9.8a4 4 0 010 8H8.2"/><path d="M11.2 12.2l-3 3 3 3"/></svg>',
    gap: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="10.6" cy="10.6" r="5.8"/><path d="M15 15l4.4 4.4"/><path d="M10.6 8.2v3.5M10.6 13.5h.01"/></svg>',
    ask: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M5 6.5a2 2 0 012-2h10a2 2 0 012 2v7.8a2 2 0 01-2 2H11l-3.8 3v-3H7a2 2 0 01-2-2z"/><path d="M12 8.4a1.8 1.8 0 013.1 1.25c0 1.35-1.6 1.45-2.6 2.25"/><path d="M12.5 14.4h.01"/></svg>',
  };

  AGS.ui = AGS.ui || {};
  AGS.ui.icons = ICONS;
})(globalThis.AGS = globalThis.AGS || {});
