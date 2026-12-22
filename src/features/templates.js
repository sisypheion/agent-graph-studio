/* Pre-wired graph templates and the template picker modal. */
(function (AGS) {
  'use strict';
  AGS.features = AGS.features || {};

  const { esc } = AGS.core.util;
  const { state, saveStateSoon } = AGS.core.store;
  const { mkNode, seedGraph } = AGS.domain.graph;
  const consoleUi = AGS.ui.console;
  const modalUi = AGS.ui.modal;
  const overlayUi = AGS.ui.overlay;

  let fx = {
    applyGraph() {},
  };
  function configure(effects = {}) { fx = { ...fx, ...effects }; }

  function templateList() {
    return [
      {
        id: 'support-triage',
        title: 'Support triage',
        desc: 'Classifier routes to a billing or technical agent, drafts a reply, and pauses for human review.',
        meta: '10 nodes · router · human · checkpointer',
        graph: seedGraph,
      },
      {
        id: 'research-brief',
        title: 'Research brief',
        desc: 'A decision model picks quick synthesis or a deep search agent, then the brief is written and checkpointed.',
        meta: '9 nodes · decision model · agent + tool · checkpointer',
        graph: () => {
          const nodes = [
            mkNode('start', 40, 320, 'r_start', { title: 'Start', inputs: 'messages' }),
            mkNode('llm', 280, 320, 'planner', { title: 'Research planner', temperature: 0.2, maxTokens: 256, writes: ['messages', 'plan'] }),
            mkNode('decider', 560, 320, 'r_decide', {
              title: 'Depth', model: 'nimble:latest', minConfidence: 0,
              question: 'Should this turn get a quick synthesis or a deep search?',
              labels: ['quick', 'deep'],
              labelDocs: {
                quick: 'A short synthesis from what is already in the conversation is enough',
                deep: 'Multiple search passes and source reading are worth the latency',
              },
              writes: ['depth', 'confidence'],
            }),
            mkNode('router', 820, 320, 'r_router', {
              title: 'Depth branches',
              routes: [
                { id: 'r_quick', label: 'quick', expr: "depth == 'quick'" },
                { id: 'r_deep', label: 'deep', expr: "depth == 'deep'" },
              ],
            }),
            mkNode('agent', 1100, 160, 'search_agent', { title: 'Search agent', tools: ['web_search', 'http_request'], maxIterations: 6, writes: ['messages', 'research'] }),
            mkNode('tool', 840, 560, 'r_search', { title: 'Web search', tool: 'web_search', timeout: 30, writes: ['tool_result'] }),
            mkNode('llm', 1380, 320, 'synth', { title: 'Synthesize brief', temperature: 0.3, maxTokens: 1200, writes: ['messages'] }),
            mkNode('memory', 1380, 560, 'r_mem', { title: 'Memory saver', backend: 'memory', threadId: 'thread_id' }),
            mkNode('end', 1620, 320, 'r_end', { title: 'End', output: 'messages[-1]' }),
          ];
          const edges = [
            { id: 're1', from: 'r_start', to: 'planner', fromPort: null, kind: 'flow' },
            { id: 're2', from: 'planner', to: 'r_decide', fromPort: null, kind: 'flow' },
            { id: 're3', from: 'r_decide', to: 'r_router', fromPort: null, kind: 'flow' },
            { id: 're4', from: 'r_router', to: 'synth', fromPort: 'r_quick', kind: 'flow' },
            { id: 're5', from: 'r_router', to: 'search_agent', fromPort: 'r_deep', kind: 'flow' },
            { id: 're6', from: 'search_agent', to: 'synth', fromPort: null, kind: 'flow' },
            { id: 're7', from: 'synth', to: 'r_end', fromPort: null, kind: 'flow' },
            { id: 're8', from: 'r_search', to: 'search_agent', fromPort: null, kind: 'resource', label: 'tool' },
            { id: 're9', from: 'synth', to: 'r_mem', fromPort: null, kind: 'resource', label: 'checkpoint' },
          ];
          return {
            name: 'research-brief', nodes, edges,
            schema: [
              { key: 'messages', type: 'messages', reducer: 'add_messages' },
              { key: 'plan', type: 'str', reducer: null },
              { key: 'depth', type: 'str', reducer: null },
              { key: 'confidence', type: 'any', reducer: null },
              { key: 'research', type: 'any', reducer: null },
              { key: 'tool_result', type: 'any', reducer: null },
            ],
          };
        },
      },
      {
        id: 'approval-pipeline',
        title: 'Approval pipeline',
        desc: 'Draft, pause for a reviewer, then approve to finish or revise and loop back through the draft.',
        meta: '6 nodes · human interrupt · conditional loop',
        graph: () => {
          const nodes = [
            mkNode('start', 40, 320, 'a_start', { title: 'Start', inputs: 'messages' }),
            mkNode('agent', 280, 320, 'a_agent', { title: 'Draft agent', tools: ['web_search'], maxIterations: 6, writes: ['messages'] }),
            mkNode('human', 540, 320, 'a_review', { title: 'Reviewer', prompt: 'Approve the draft or send it back for revision.', actions: ['approve', 'revise'], writes: ['review_notes'] }),
            mkNode('router', 800, 320, 'a_router', {
              title: 'Decision',
              routes: [
                { id: 'a_approve', label: 'approve', expr: 'True' },
                { id: 'a_revise', label: 'revise', expr: "decision == 'revise'" },
              ],
            }),
            mkNode('llm', 1060, 320, 'a_revise_node', { title: 'Revise draft', temperature: 0.4, maxTokens: 900, writes: ['messages'] }),
            mkNode('end', 1320, 320, 'a_end', { title: 'End', output: 'messages[-1]' }),
          ];
          const edges = [
            { id: 'ae1', from: 'a_start', to: 'a_agent', fromPort: null, kind: 'flow' },
            { id: 'ae2', from: 'a_agent', to: 'a_review', fromPort: null, kind: 'flow' },
            { id: 'ae3', from: 'a_review', to: 'a_router', fromPort: null, kind: 'flow' },
            { id: 'ae4', from: 'a_router', to: 'a_end', fromPort: 'a_approve', kind: 'flow' },
            { id: 'ae5', from: 'a_router', to: 'a_revise_node', fromPort: 'a_revise', kind: 'flow' },
            { id: 'ae6', from: 'a_revise_node', to: 'a_end', fromPort: null, kind: 'flow' },
          ];
          return {
            name: 'approval-pipeline', nodes, edges,
            schema: [
              { key: 'messages', type: 'messages', reducer: 'add_messages' },
              { key: 'review_notes', type: 'str', reducer: null },
            ],
          };
        },
      },
      {
        id: 'health-triage',
        title: 'Health triage',
        desc: 'Intakes a health question, a decision model sorts urgency, urgent cases go to a clinician, sources are researched, a plain-language answer is drafted and paused for review. Model nodes point at medgemma2:26b, the decider at nimble.',
        meta: '12 nodes · decision model · router · agent + tool · human interrupts · checkpointer',
        graph: () => {
          const nodes = [
            mkNode('start', 40, 340, 'h_start', { title: 'Start', inputs: 'messages' }),
            mkNode('llm', 280, 340, 'h_intake', {
              title: 'Intake', model: 'medgemma2:26b', temperature: 0.1, maxTokens: 256,
              system: 'Write a short structured intake of the person\'s question: symptoms, current medications, allergies, and what they want to know.',
              writes: ['intake'],
            }),
            mkNode('decider', 540, 340, 'h_decide', {
              title: 'Urgency', model: 'nimble:latest', minConfidence: 0.7,
              question: 'Sort this health question by how it should be handled.',
              labels: ['urgent', 'lookup', 'general'],
              labelDocs: {
                urgent: 'Symptoms needing immediate clinical attention: breathing difficulty, chest pain, heavy bleeding, stroke signs, risk of self-harm',
                lookup: 'A specific medical or medication question worth researching with sources',
                general: 'General wellness guidance with no pressing concern',
              },
              writes: ['urgency', 'confidence'],
            }),
            mkNode('router', 820, 340, 'h_router', {
              title: 'Urgency',
              routes: [
                { id: 'hr_urgent', label: 'urgent', expr: "urgency == 'urgent'" },
                { id: 'hr_lookup', label: 'lookup', expr: "urgency == 'lookup'" },
                { id: 'hr_general', label: 'general', expr: 'True' },
              ],
            }),
            mkNode('human', 1100, 120, 'h_handoff', {
              title: 'Clinician hand-off',
              prompt: 'Red-flag triage: summarize the intake for a clinician and stop here.',
              actions: ['acknowledge'],
            }),
            mkNode('agent', 1100, 340, 'h_research', {
              title: 'Research assistant', model: 'medgemma2:26b', tools: ['web_search'],
              maxIterations: 6, writes: ['messages', 'research'],
            }),
            mkNode('tool', 1260, 600, 'h_web', { title: 'Web search', tool: 'web_search', timeout: 30, writes: ['tool_result'] }),
            mkNode('llm', 1360, 340, 'h_draft', {
              title: 'Plain-language draft', model: 'medgemma2:26b', temperature: 0.3, maxTokens: 900,
              system: 'Using the intake and the collected research, answer the question in plain language. Separate source-backed statements from general knowledge, name your sources, and end with a line that this is not a diagnosis.',
              writes: ['messages'],
            }),
            mkNode('memory', 1360, 600, 'h_log', { title: 'Visit log', backend: 'memory', threadId: 'thread_id' }),
            mkNode('human', 1620, 340, 'h_review', {
              title: 'Clinic reviewer',
              prompt: 'Review the draft for safety: no invented guidance, sources named, urgent hand-offs present. Approve or send it back.',
              actions: ['approve', 'send_back'], writes: ['review_notes'],
            }),
            mkNode('router', 1880, 340, 'h_decision', {
              title: 'Decision',
              routes: [
                { id: 'hr_approve', label: 'approve', expr: 'True' },
                { id: 'hr_sendback', label: 'send_back', expr: "decision == 'send_back'" },
              ],
            }),
            mkNode('end', 2120, 340, 'h_end', { title: 'End', output: 'messages[-1]' }),
          ];
          const edges = [
            { id: 'he1', from: 'h_start', to: 'h_intake', fromPort: null, kind: 'flow' },
            { id: 'he2', from: 'h_intake', to: 'h_decide', fromPort: null, kind: 'flow' },
            { id: 'he3', from: 'h_decide', to: 'h_router', fromPort: null, kind: 'flow' },
            { id: 'he4', from: 'h_router', to: 'h_handoff', fromPort: 'hr_urgent', kind: 'flow' },
            { id: 'he5', from: 'h_router', to: 'h_research', fromPort: 'hr_lookup', kind: 'flow' },
            { id: 'he6', from: 'h_router', to: 'h_draft', fromPort: 'hr_general', kind: 'flow' },
            { id: 'he7', from: 'h_web', to: 'h_research', fromPort: null, kind: 'resource', label: 'tool' },
            { id: 'he8', from: 'h_research', to: 'h_draft', fromPort: null, kind: 'flow' },
            { id: 'he9', from: 'h_draft', to: 'h_log', fromPort: null, kind: 'resource', label: 'checkpoint' },
            { id: 'he10', from: 'h_draft', to: 'h_review', fromPort: null, kind: 'flow' },
            { id: 'he11', from: 'h_review', to: 'h_decision', fromPort: null, kind: 'flow' },
            { id: 'he12', from: 'h_decision', to: 'h_end', fromPort: 'hr_approve', kind: 'flow' },
            { id: 'he13', from: 'h_decision', to: 'h_draft', fromPort: 'hr_sendback', kind: 'flow' },
            { id: 'he14', from: 'h_handoff', to: 'h_end', fromPort: null, kind: 'flow' },
          ];
          return {
            name: 'health-triage', nodes, edges,
            schema: [
              { key: 'messages', type: 'messages', reducer: 'add_messages' },
              { key: 'intake', type: 'str', reducer: null },
              { key: 'urgency', type: 'str', reducer: null },
              { key: 'confidence', type: 'any', reducer: null },
              { key: 'research', type: 'any', reducer: null },
              { key: 'tool_result', type: 'any', reducer: null },
              { key: 'review_notes', type: 'str', reducer: null },
            ],
          };
        },
      },
    ];
  }

  function templatesModal() {
    return document.getElementById('templates-modal');
  }

  function openTemplates() {
    const grid = document.getElementById('template-grid');
    grid.innerHTML = templateList().map((t) => `
      <button class="template-card" data-template="${esc(t.id)}" type="button">
        <div class="template-card-head"><h3>${esc(t.title)}</h3><span class="template-cta">Use template &rarr;</span></div>
        <p>${esc(t.desc)}</p>
        <div class="template-meta">${esc(t.meta)}</div>
      </button>`).join('');
    modalUi.open(templatesModal());
  }

  function closeTemplates() {
    modalUi.close(templatesModal());
  }

  function loadTemplate(id) {
    const tpl = templateList().find((t) => t.id === id);
    if (!tpl) return;
    if (state.nodes.length && !confirm(`Load "${tpl.title}"? This replaces the current graph (${state.nodes.length} node${state.nodes.length === 1 ? '' : 's'}).`)) return;
    fx.applyGraph(tpl.graph());
    closeTemplates();
    consoleUi.openConsole();
    consoleUi.log(`Template loaded: ${tpl.title}`, 'ok');
    consoleUi.toast(`Loaded ${tpl.title}`);
    saveStateSoon();
  }

  let bound = false;
  function bind() {
    if (bound) return;
    bound = true;
    document.getElementById('btn-templates').addEventListener('click', openTemplates);
    const modal = templatesModal();
    document.getElementById('templates-close').addEventListener('click', closeTemplates);
    modalUi.bindDismiss(modal, closeTemplates);
    document.getElementById('template-grid').addEventListener('click', (ev) => {
      const card = ev.target.closest('[data-template]');
      if (card) loadTemplate(card.dataset.template);
    });
    overlayUi.register({ isOpen: () => modalUi.isOpen(modal), close: closeTemplates });
  }

  AGS.features.templates = {
    configure,
    bind,
    templateList,
    openTemplates,
    closeTemplates,
    loadTemplate,
  };
})(globalThis.AGS = globalThis.AGS || {});
