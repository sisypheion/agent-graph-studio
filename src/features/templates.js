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
        desc: 'Classifier routes to a billing or technical LLM, drafts a reply, and pauses for human review.',
        meta: '10 nodes · router · human · checkpointer',
        graph: seedGraph,
      },
      {
        id: 'research-brief',
        title: 'Research brief',
        desc: 'A decision model picks quick synthesis or a deep search LLM, then the brief is written and checkpointed.',
        meta: '9 nodes · decision model · LLM + tool · checkpointer',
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
            mkNode('llm', 1100, 160, 'search_agent', { title: 'Search agent', tools: ['web_search', 'http_request'], maxIterations: 6, writes: ['messages', 'research'] }),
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
            { id: 're8', from: 'r_search', to: 'search_agent', fromPort: null, kind: 'resource', label: 'tools' },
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
            mkNode('llm', 280, 320, 'a_agent', { title: 'Draft agent', tools: ['web_search'], maxIterations: 6, writes: ['messages'] }),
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
        desc: 'Recalls local memory, intakes a health question, a decision model sorts urgency, urgent cases skip clarification and go to a clinician, other cases check for missing facts and pause to ask before researching or drafting a plain-language answer for review.',
        meta: '18 nodes · local memory · decision model · clarification gate · LLM + tool · human interrupts · checkpointer',
        graph: () => {
          const nodes = [
            mkNode('start', 40, 340, 'h_start', { title: 'Start', inputs: 'messages' }),
            mkNode('recall', 220, 340, 'h_recall', {
              title: 'Recall local memory',
              keys: ['health.allergies', 'health.medications'],
              keywords: ['allergy', 'allergies', 'medication', 'medications'],
              writes: ['user_memory', 'memory_used'],
            }),
            mkNode('llm', 400, 340, 'h_intake', {
              title: 'Intake', model: 'medgemma2:26b', temperature: 0.1, maxTokens: 1024,
              system: 'Write a short structured intake of the person\'s question: symptoms, current medications, allergies, and what they want to know.',
              writes: ['intake'],
            }),
            mkNode('decider', 620, 340, 'h_decide', {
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
            mkNode('router', 840, 340, 'h_router', {
              title: 'Urgency',
              routes: [
                { id: 'hr_urgent', label: 'urgent', expr: "urgency == 'urgent'" },
                { id: 'hr_lookup', label: 'lookup', expr: "urgency == 'lookup'" },
                { id: 'hr_general', label: 'general', expr: 'True' },
              ],
            }),
            mkNode('human', 1080, 120, 'h_handoff', {
              title: 'Clinician hand-off',
              prompt: 'Red-flag triage: summarize the intake for a clinician and stop here.',
              actions: ['acknowledge'],
            }),
            mkNode('gap', 1080, 400, 'h_gap', {
              title: 'Gap check',
              fields: [
                { field: 'red_flags', text: 'Are you having red-flag symptoms right now, such as trouble breathing, chest pain, heavy bleeding, weakness on one side, or thoughts of self-harm?', why: 'Red flags change the answer from general guidance to urgent care.', critical: true },
                { field: 'duration', text: 'How long has this been going on?', why: 'Duration changes how soon this should be checked.' },
                { field: 'severity', text: 'How severe is it, and is it getting worse?', why: 'Severity and direction guide the next step.' },
                { field: 'current_medications', text: 'What medications do you currently take?', why: 'Medications can interact with advice or treatment.', durable: true, kind: 'medication', key: 'health.medications' },
                { field: 'allergies', text: 'Do you have any known allergies?', why: 'Allergies affect safe options.', durable: true, kind: 'allergy', key: 'health.allergies' },
              ],
              criticalFields: ['red_flags'],
              maxQuestions: 3,
              maxRounds: 2,
              writes: ['info_status', 'missing_info', 'questions'],
            }),
            mkNode('router', 1300, 400, 'h_gap_router', {
              title: 'Information status',
              routes: [
                { id: 'hgr_need', label: 'needs_more', expr: "info_status == 'needs_more'" },
                { id: 'hgr_enough', label: 'sufficient', expr: "info_status == 'sufficient'" },
                { id: 'hgr_short', label: 'insufficient', expr: "info_status == 'insufficient'" },
                { id: 'hgr_else', label: 'sufficient', expr: 'True' },
              ],
            }),
            mkNode('ask', 1300, 620, 'h_ask', {
              title: 'Ask for missing facts',
              questions: [],
              writes: ['answers', 'asked_fields', 'clarify_round'],
            }),
            mkNode('router', 1540, 400, 'h_route2', {
              title: 'After clarification',
              routes: [
                { id: 'hr2_lookup', label: 'lookup', expr: "urgency == 'lookup'" },
                { id: 'hr2_general', label: 'general', expr: 'True' },
              ],
            }),
            mkNode('human', 1780, 680, 'h_insufficient', {
              title: 'Insufficient information hand-off',
              prompt: 'Information is still missing or a critical answer was unknown after clarification. Summarize what is missing and hand off for a clinician or the person to decide.',
              actions: ['acknowledge'],
            }),
            mkNode('llm', 1780, 400, 'h_research', {
              title: 'Research assistant', model: 'medgemma2:26b', tools: ['web_search'],
              maxIterations: 6, writes: ['messages', 'research'],
            }),
            mkNode('tool', 1960, 760, 'h_web', { title: 'Web search', tool: 'web_search', timeout: 30, writes: ['tool_result'] }),
            mkNode('llm', 2020, 400, 'h_draft', {
              title: 'Plain-language draft', model: 'medgemma2:26b', temperature: 0.3, maxTokens: 900,
              system: 'Using the intake, the collected answers and the collected research, answer the question in plain language. Separate source-backed statements from general knowledge, name your sources, and end with a line that this is not a diagnosis.',
              writes: ['messages'],
            }),
            mkNode('memory', 2020, 620, 'h_log', { title: 'Visit log', backend: 'memory', threadId: 'thread_id' }),
            mkNode('human', 2240, 400, 'h_review', {
              title: 'Clinic reviewer',
              prompt: 'Review the draft for safety: no invented guidance, sources named, urgent hand-offs present. Approve or send it back.',
              actions: ['approve', 'send_back'], writes: ['review_notes'],
            }),
            mkNode('router', 2480, 400, 'h_decision', {
              title: 'Decision',
              routes: [
                { id: 'hr_approve', label: 'approve', expr: 'True' },
                { id: 'hr_sendback', label: 'send_back', expr: "decision == 'send_back'" },
              ],
            }),
            mkNode('end', 2720, 400, 'h_end', { title: 'End', output: 'messages[-1]' }),
          ];
          const edges = [
            { id: 'he1', from: 'h_start', to: 'h_recall', fromPort: null, kind: 'flow' },
            { id: 'he2', from: 'h_recall', to: 'h_intake', fromPort: null, kind: 'flow' },
            { id: 'he3', from: 'h_intake', to: 'h_decide', fromPort: null, kind: 'flow' },
            { id: 'he4', from: 'h_decide', to: 'h_router', fromPort: null, kind: 'flow' },
            { id: 'he5', from: 'h_router', to: 'h_handoff', fromPort: 'hr_urgent', kind: 'flow' },
            { id: 'he6', from: 'h_router', to: 'h_gap', fromPort: 'hr_lookup', kind: 'flow' },
            { id: 'he7', from: 'h_router', to: 'h_gap', fromPort: 'hr_general', kind: 'flow' },
            { id: 'he8', from: 'h_handoff', to: 'h_end', fromPort: null, kind: 'flow' },
            { id: 'he9', from: 'h_gap', to: 'h_gap_router', fromPort: null, kind: 'flow' },
            { id: 'he10', from: 'h_gap_router', to: 'h_ask', fromPort: 'hgr_need', kind: 'flow' },
            { id: 'he11', from: 'h_gap_router', to: 'h_route2', fromPort: 'hgr_enough', kind: 'flow' },
            { id: 'he12', from: 'h_gap_router', to: 'h_insufficient', fromPort: 'hgr_short', kind: 'flow' },
            { id: 'he13', from: 'h_gap_router', to: 'h_route2', fromPort: 'hgr_else', kind: 'flow' },
            { id: 'he14', from: 'h_ask', to: 'h_gap', fromPort: null, kind: 'flow' },
            { id: 'he15', from: 'h_route2', to: 'h_research', fromPort: 'hr2_lookup', kind: 'flow' },
            { id: 'he16', from: 'h_route2', to: 'h_draft', fromPort: 'hr2_general', kind: 'flow' },
            { id: 'he17', from: 'h_web', to: 'h_research', fromPort: null, kind: 'resource', label: 'tools' },
            { id: 'he18', from: 'h_research', to: 'h_draft', fromPort: null, kind: 'flow' },
            { id: 'he19', from: 'h_draft', to: 'h_log', fromPort: null, kind: 'resource', label: 'checkpoint' },
            { id: 'he20', from: 'h_draft', to: 'h_review', fromPort: null, kind: 'flow' },
            { id: 'he21', from: 'h_review', to: 'h_decision', fromPort: null, kind: 'flow' },
            { id: 'he22', from: 'h_decision', to: 'h_end', fromPort: 'hr_approve', kind: 'flow' },
            { id: 'he23', from: 'h_decision', to: 'h_draft', fromPort: 'hr_sendback', kind: 'flow' },
            { id: 'he24', from: 'h_insufficient', to: 'h_end', fromPort: null, kind: 'flow' },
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
              { key: 'user_memory', type: 'dict', reducer: null },
              { key: 'memory_used', type: 'list', reducer: null },
              { key: 'info_status', type: 'str', reducer: null },
              { key: 'missing_info', type: 'list', reducer: null },
              { key: 'questions', type: 'list', reducer: null },
              { key: 'answers', type: 'dict', reducer: null },
              { key: 'asked_fields', type: 'list', reducer: 'add' },
              { key: 'clarify_round', type: 'int', reducer: null },
              { key: 'resume_target', type: 'str', reducer: null },
            ],
          };
        },
      },
      {
        id: 'finance-picture',
        title: 'Finance picture',
        desc: 'Recalls finance memory, asks for the money facts it needs (annual income, investable assets, monthly spending, debt, target horizon, risk tolerance), then drafts a grounded financial picture every number is labelled for review.',
        meta: '12 nodes · local memory · clarification gate · human interrupts · checkpointer',
        graph: () => {
          const nodes = [
            mkNode('start', 40, 340, 'f_start', { title: 'Start', inputs: 'messages' }),
            mkNode('recall', 240, 340, 'f_recall', {
              title: 'Recall finance memory',
              keys: ['income.gross', 'assets.investable'],
              keywords: ['income', 'pay', 'expense', 'assets', 'liability', 'goal'],
              writes: ['user_memory', 'memory_used'],
            }),
            mkNode('llm', 450, 340, 'f_intake', {
              title: 'Intake', model: 'qwen3.5:9b-mlx', temperature: 0.1, maxTokens: 512,
              system: 'Read the request and state in 2-4 sentences what financial picture the person wants (for example: can we reach a target, what does a typical month look like, how much room is there to invest). A grounding file, when present, carries the goals of the person; use it for targets, not as numbers. State the question; do not compute answers.',
              files: [{ name: 'Grounding file', path: '$AGS_GROUNDING_FILE', purpose: 'read' }],
              writes: ['intake'],
            }),
            mkNode('gap', 660, 340, 'f_gap', {
              title: 'Finance gap check',
              fields: [
                { field: 'annual_income', text: 'What is your gross annual income (before tax)?', why: 'Income grounds every projection: savings rate and years to a target.', durable: true, kind: 'income', key: 'income.gross' },
                { field: 'investable_assets', text: 'Roughly how much do you hold in investable savings today?', why: 'The starting balance drives the compounding math.', durable: true, kind: 'asset', key: 'assets.investable' },
                { field: 'monthly_expenses', text: 'What do you spend in a typical month?', why: 'Spending sets what can be saved and the size of the cushion.', durable: true, kind: 'expense', key: 'expenses.monthly' },
                { field: 'debts', text: 'Do you carry any debt (mortgage, car, cards), and roughly how much?', why: 'Debt changes whether the next dollar pays a balance or invests.', durable: true, kind: 'liability', key: 'debt.total' },
                { field: 'target_horizon', text: 'What target or horizon should the picture aim at (age, amount, timeframe)?', why: 'A projection without a target cannot tell whether it succeeded.', durable: true, kind: 'goal', key: 'goal.target_horizon' },
                { field: 'risk_tolerance', text: 'When the value drops 20 percent do you stay, or sell?', why: 'Risk tolerance decides whether the plan can run the investments it assumes.', durable: true, kind: 'preference', key: 'preference.risk_tolerance' },
              ],
              criticalFields: [],
              maxQuestions: 3,
              maxRounds: 2,
              writes: ['info_status', 'missing_info', 'questions'],
            }),
            mkNode('router', 900, 340, 'f_gap_router', {
              title: 'Information status',
              routes: [
                { id: 'fgr_need', label: 'needs_more', expr: "info_status == 'needs_more'" },
                { id: 'fgr_enough', label: 'sufficient', expr: "info_status == 'sufficient'" },
                { id: 'fgr_short', label: 'insufficient', expr: "info_status == 'insufficient'" },
                { id: 'fgr_else', label: 'sufficient', expr: 'True' },
              ],
            }),
            mkNode('ask', 900, 580, 'f_ask', {
              title: 'Ask for money facts',
              questions: [],
              writes: ['answers', 'asked_fields', 'clarify_round'],
            }),
            mkNode('human', 1140, 580, 'f_handoff', {
              title: 'Insufficient-information pause',
              prompt: 'Money facts are still missing after two rounds. Either answer the remaining questions here, or keep this a rough qualitative picture.',
              actions: ['acknowledge'],
            }),
            mkNode('llm', 1140, 340, 'f_draft', {
              title: 'Financial picture draft', model: 'qwen3.5:9b-mlx', temperature: 0.3, maxTokens: 900,
              system: 'Using the intake, the recalled memory and the collected answers, write the requested financial picture. A grounding file, when present, carries the goals of the person; frame the picture around them, but every number still comes from the person. Show any arithmetic the given numbers support, label which numbers the person supplied, keep unknown facts clearly unknown, and never present an unknown as a value.',
              files: [{ name: 'Grounding file', path: '$AGS_GROUNDING_FILE', purpose: 'read' }],
              writes: ['messages'],
            }),
            mkNode('memory', 1360, 540, 'f_log', { title: 'Visit log', backend: 'memory', threadId: 'thread_id' }),
            mkNode('human', 1360, 340, 'f_review', {
              title: 'Picture reviewer',
              prompt: 'Review the financial picture: every number is either from the person or labelled as an assumption, unknown stays unknown, and the target is stated. Approve or send it back.',
              actions: ['approve', 'send_back'], writes: ['review_notes'],
            }),
            mkNode('router', 1580, 340, 'f_decision', {
              title: 'Decision',
              routes: [
                { id: 'f_approve', label: 'approve', expr: 'True' },
                { id: 'f_sendback', label: 'send_back', expr: "decision == 'send_back'" },
              ],
            }),
            mkNode('end', 1800, 340, 'f_end', { title: 'End', output: 'messages[-1]' }),
          ];
          const edges = [
            { id: 'fe1', from: 'f_start', to: 'f_recall', fromPort: null, kind: 'flow' },
            { id: 'fe2', from: 'f_recall', to: 'f_intake', fromPort: null, kind: 'flow' },
            { id: 'fe3', from: 'f_intake', to: 'f_gap', fromPort: null, kind: 'flow' },
            { id: 'fe4', from: 'f_gap', to: 'f_gap_router', fromPort: null, kind: 'flow' },
            { id: 'fe5', from: 'f_gap_router', to: 'f_ask', fromPort: 'fgr_need', kind: 'flow' },
            { id: 'fe6', from: 'f_gap_router', to: 'f_draft', fromPort: 'fgr_enough', kind: 'flow' },
            { id: 'fe7', from: 'f_gap_router', to: 'f_handoff', fromPort: 'fgr_short', kind: 'flow' },
            { id: 'fe8', from: 'f_gap_router', to: 'f_draft', fromPort: 'fgr_else', kind: 'flow' },
            { id: 'fe9', from: 'f_ask', to: 'f_gap', fromPort: null, kind: 'flow' },
            { id: 'fe10', from: 'f_handoff', to: 'f_end', fromPort: null, kind: 'flow' },
            { id: 'fe11', from: 'f_draft', to: 'f_log', fromPort: null, kind: 'resource', label: 'checkpoint' },
            { id: 'fe12', from: 'f_draft', to: 'f_review', fromPort: null, kind: 'flow' },
            { id: 'fe13', from: 'f_review', to: 'f_decision', fromPort: null, kind: 'flow' },
            { id: 'fe14', from: 'f_decision', to: 'f_end', fromPort: 'f_approve', kind: 'flow' },
            { id: 'fe15', from: 'f_decision', to: 'f_draft', fromPort: 'f_sendback', kind: 'flow' },
          ];
          return {
            name: 'finance-picture', nodes, edges,
            schema: [
              { key: 'messages', type: 'messages', reducer: 'add_messages' },
              { key: 'intake', type: 'str', reducer: null },
              { key: 'review_notes', type: 'str', reducer: null },
              { key: 'user_memory', type: 'dict', reducer: null },
              { key: 'memory_used', type: 'list', reducer: null },
              { key: 'info_status', type: 'str', reducer: null },
              { key: 'missing_info', type: 'list', reducer: null },
              { key: 'questions', type: 'list', reducer: null },
              { key: 'answers', type: 'dict', reducer: null },
              { key: 'asked_fields', type: 'list', reducer: 'add' },
              { key: 'clarify_round', type: 'int', reducer: null },
              { key: 'resume_target', type: 'str', reducer: null },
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

  function migrateSavedGraph(graph) {
    if (!graph || !Array.isArray(graph.nodes)) return false;
    const intake = graph.nodes.find((node) => node && node.id === 'h_intake' && node.type === 'llm');
    if (!intake || !intake.config || Number(intake.config.maxTokens) !== 256) return false;
    intake.config.maxTokens = 1024;
    return true;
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
    migrateSavedGraph,
  };
})(globalThis.AGS = globalThis.AGS || {});
