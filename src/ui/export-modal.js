/* Export picker modal and download/copy helpers. */
(function (AGS) {
  'use strict';
  AGS.ui = AGS.ui || {};

  const { state } = AGS.core.store;
  const { graphJson } = AGS.domain.graph;
  const { toPython, useSnippet } = AGS.domain.exporter;
  const modalUi = AGS.ui.modal;
  const consoleUi = AGS.ui.console;
  const dom = AGS.core.dom;
  const exportState = { json: '', py: '', use: '', tab: 'json' };

  function activeText() {
    return exportState.tab === 'py' ? exportState.py : exportState.tab === 'use' ? exportState.use : exportState.json;
  }

  function openExport() {
    exportState.json = graphJson();
    exportState.py = toPython();
    exportState.use = useSnippet();
    modalUi.open(dom.modalEl);
    setModalTab('json');
  }

  function setModalTab(tab) {
    exportState.tab = tab;
    modalUi.setActiveTab(dom.modalEl, tab);
    dom.modalCodeEl.textContent = tab === 'py' ? exportState.py : tab === 'use' ? exportState.use : exportState.json;
    const flow = state.edges.filter((e) => e.kind !== 'resource').length;
    dom.modalNoteEl.textContent = tab === 'py'
      ? 'LangGraph skeleton: TypedDict from the state schema, wiring generated, node bodies are TODO stubs.'
      : tab === 'use'
        ? 'Run instructions. Download writes a README.md.'
        : `${state.nodes.length} nodes, ${flow} flow edges, ${state.edges.length - flow} bindings, ${state.schema.length} channels`;
  }

  function closeModal() {
    modalUi.close(dom.modalEl);
  }

  function isOpen() {
    return modalUi.isOpen(dom.modalEl);
  }

  function download(filename, text, type) {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
      return ok;
    }
  }

  function bind() {
    const modalEl = dom.modalEl;
    modalUi.bindDismiss(modalEl, closeModal);
    const closeBtn = document.getElementById('modal-close');
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    modalEl.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => setModalTab(b.dataset.tab)));

    const copyBtn = document.getElementById('modal-copy');
    if (copyBtn) copyBtn.addEventListener('click', async () => {
      const ok = await copyText(activeText());
      consoleUi.toast(ok ? 'Copied to clipboard' : 'Copy failed: select the text manually', !ok);
    });

    const dlBtn = document.getElementById('modal-download');
    if (dlBtn) dlBtn.addEventListener('click', () => {
      const name = state.name || 'graph';
      if (exportState.tab === 'py') {
        download(`${name}.py`, exportState.py, 'text/x-python');
        consoleUi.log('Downloaded graph as Python');
      } else if (exportState.tab === 'use') {
        download(`${name}-README.md`, exportState.use, 'text/markdown');
        consoleUi.log('Downloaded graph as README');
      } else {
        download(`${name}.json`, exportState.json, 'application/json');
        consoleUi.log('Downloaded graph as JSON');
      }
      AGS.features.dirty && AGS.features.dirty.markClean('export download');
    });

    const btnExport = document.getElementById('btn-export');
    if (btnExport) btnExport.addEventListener('click', openExport);
  }

  AGS.ui.exportModal = { openExport, setModalTab, closeModal, isOpen, download, copyText, bind };
})(globalThis.AGS = globalThis.AGS || {});
