/* Persisted chat reports and per-agent outputs in the console. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { esc, formatTime } = AGS.core.util;
  const dom = AGS.core.dom;
  const REPORTS_KEY = 'agent-graph-studio:reports:v1';
  const REPORTS_MAX = 40;
  let fx = {};
  let reportsRows = [];
  let reportsSelected = '';

  function configure(effects) {
    fx = effects || {};
  }

  function loadReports() {
    try {
      const raw = localStorage.getItem(REPORTS_KEY);
      if (!raw) return [];
      const rows = JSON.parse(raw);
      return Array.isArray(rows) ? rows.filter((row) => row && typeof row === 'object' && row.reply) : [];
    } catch {
      return [];
    }
  }

  function writeReports(rows) {
    try {
      localStorage.setItem(REPORTS_KEY, JSON.stringify(rows.slice(-REPORTS_MAX)));
    } catch {
      /* file:// or private mode: report persistence is best-effort */
    }
  }

  function captureAgentOutputs() {
    const state = (fx.getState && fx.getState()) || {};
    const outputs = [];
    for (const node of state.nodes || []) {
      if (!node || (node.type !== 'llm' && node.type !== 'agent')) continue;
      const out = state.nodeOutput && state.nodeOutput[node.id];
      if (!out || typeof out !== 'object') continue;
      const text = out.content || out.text || out.output;
      if (typeof text !== 'string' || !text.trim()) continue;
      const config = node.config || {};
      outputs.push({
        nodeId: node.id,
        agentId: config.agentId || null,
        title: config.title || node.id,
        output: text,
      });
    }
    return outputs;
  }

  function save(prompt, reply) {
    const view = (fx.getView && fx.getView()) || {};
    const report = {
      id: `rep-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      ts: new Date().toISOString(),
      viewKind: view.kind || null,
      viewLabel: view.label || null,
      department: view.department || null,
      prompt,
      reply,
      outputs: captureAgentOutputs(),
    };
    const rows = loadReports();
    rows.push(report);
    writeReports(rows);
    reportsRows = loadReports();
    render();
  }

  function clear() {
    try {
      localStorage.removeItem(REPORTS_KEY);
    } catch {
      /* no browser storage available */
    }
    reportsRows = [];
    reportsSelected = '';
    render();
  }

  function renderDetail() {
    const detail = document.getElementById('reports-detail');
    if (!detail) return;
    const report = reportsRows.find((row) => row.id === reportsSelected);
    if (!report) {
      detail.innerHTML = '<div class="runs-empty">Select a report to view it.</div>';
      return;
    }
    const outputs = Array.isArray(report.outputs) ? report.outputs : [];
    const outputsHtml = outputs.length
      ? `<div class="report-section-title">Per-agent outputs</div>`
        + outputs.map((o) => `<div class="run-record">`
          + `<span class="run-title">${esc(o.title || o.nodeId || 'agent')}</span>`
          + `<span class="run-preview">${esc(String(o.output || ''))}</span>`
          + `</div>`).join('')
      : '';
    detail.innerHTML = `<div class="report-meta">${esc(report.viewLabel || report.viewKind || 'working graph')}`
      + `${report.department ? ` - ${esc(report.department)}` : ''} - ${esc(formatTime(report.ts))}</div>`
      + `<div class="report-section-title">Prompt</div>`
      + `<div class="run-record"><span class="run-preview">${esc(String(report.prompt || ''))}</span></div>`
      + `<div class="report-section-title">Reply</div>`
      + `<div class="run-record"><span class="run-preview">${esc(String(report.reply || ''))}</span></div>`
      + outputsHtml;
  }

  function renderList() {
    const list = document.getElementById('reports-list');
    if (!list) return;
    if (!reportsRows.length) {
      list.innerHTML = '<div class="runs-empty">No reports yet.</div>';
      return;
    }
    list.innerHTML = reportsRows.slice().reverse().map((row) => {
      const title = row.viewLabel || row.viewKind || 'working graph';
      const count = Array.isArray(row.outputs) ? row.outputs.length : 0;
      return `<button type="button" class="run-row${row.id === reportsSelected ? ' active' : ''}" data-report-id="${esc(row.id)}">`
        + `<span class="run-when">${esc(formatTime(row.ts))}</span>`
        + `<span class="run-graph">${esc(title)}</span>`
        + `<span class="run-nodes">${esc(count)} output${count === 1 ? '' : 's'}</span>`
        + `</button>`;
    }).join('');
  }

  function render() {
    const body = dom.reportsBodyEl;
    if (!body) return;
    if (!reportsRows.length) reportsRows = loadReports();
    if (reportsSelected && !reportsRows.some((row) => row.id === reportsSelected)) reportsSelected = '';
    body.innerHTML = '<div class="runs-list" id="reports-list"></div><div class="runs-detail" id="reports-detail"></div>';
    renderList();
    renderDetail();
  }

  function bind() {
    const body = dom.reportsBodyEl;
    if (!body) return;
    body.addEventListener('click', (ev) => {
      const row = ev.target && ev.target.closest ? ev.target.closest('.run-row') : null;
      if (!row || !row.dataset || !row.dataset.reportId) return;
      reportsSelected = row.dataset.reportId;
      renderList();
      renderDetail();
    });
  }

  AGS.ui.reports = { configure, save, clear, render, bind };
})(globalThis.AGS = globalThis.AGS || {});
