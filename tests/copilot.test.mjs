import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio } from './load-studio.mjs';

const AGS = loadStudio();
const { state } = AGS.core.store;
const seed = AGS.domain.graph.seedGraph();
Object.assign(state, {
  name: seed.name,
  nodes: seed.nodes,
  edges: seed.edges,
  schema: seed.schema,
  breakpoints: new Set(),
  selection: { kind: null, id: null },
  nodeStatus: {},
  edgeStatus: {},
  nodeOutput: {},
  chat: [],
  running: false,
});
AGS.domain.graph.configure({ getState: () => state });

const rules = AGS.features.copilot.rules;
const planner = AGS.features.copilot.plannerModel;
const { COPILOT_SYSTEM_PROMPT } = AGS.features.copilot.prompt;

function tc(name, args) {
  return { function: { name, arguments: JSON.stringify(args) } };
}

function reply({ content = '', tool_calls = [] } = {}) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ message: { content, tool_calls } }),
  };
}

function scriptedFetch(replies) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    if (requests.length >= replies.length) {
      throw new Error(`unexpected fetch #${requests.length + 1}`);
    }
    const body = JSON.parse(init.body);
    requests.push({ url, init, body });
    return replies[requests.length - 1];
  };
  return { fetchImpl, requests };
}

function assertRequestShape(requests, model) {
  for (const req of requests) {
    assert.equal(req.url, '/ollama/api/chat');
    assert.equal(req.init.method, 'POST');
    assert.equal(req.init.headers['Content-Type'], 'application/json');
    assert.equal(req.body.model, model);
    assert.equal(req.body.stream, false);
    assert.equal(req.body.think, false);
    assert.deepEqual(req.body.options, { temperature: 0, num_predict: 512 });
    assert.deepEqual(req.body.tools.map((t) => t.function.name), [
      'add_node', 'connect', 'rename_node', 'rename_graph', 'delete_node',
      'add_channel', 'set_breakpoint', 'load_template', 'tidy', 'validate',
    ]);
  }
}

test('rules planner matches the pre-move goldens', () => {
  const cases = [
    ['Add a human review after Draft reply', {
      calls: [
        { tool: 'add_node', args: { type: 'human', title: 'Review', after: 'Draft reply', prompt: 'Review the output from Draft reply before continuing.' } },
        { tool: 'connect', args: { from: 'Draft reply', to: '@new' } },
      ],
      note: '',
      missed: [],
    }],
    ['Add a router after Classifier', {
      calls: [
        { tool: 'add_node', args: { type: 'router', title: 'Router', after: 'Classifier' } },
        { tool: 'connect', args: { from: 'Classifier', to: '@new' } },
      ],
      note: '',
      missed: [],
    }],
    ['Connect Technical agent to End', {
      calls: [{ tool: 'connect', args: { from: 'Technical agent', to: 'End', kind: undefined } }],
      note: '',
      missed: [],
    }],
    ['Add state channel summary as list with add', {
      calls: [{ tool: 'add_channel', args: { key: 'summary', type: 'list', reducer: 'add' } }],
      note: '',
      missed: [],
    }],
    ['Set breakpoint before Review', {
      calls: [{ tool: 'set_breakpoint', args: { node: 'Review', on: true } }],
      note: '',
      missed: [],
    }],
    ['Remove breakpoint Review', {
      calls: [{ tool: 'set_breakpoint', args: { node: 'Review', on: false } }],
      note: '',
      missed: [],
    }],
    ['Rename Draft reply to Compose', {
      calls: [{ tool: 'rename_node', args: { node: 'Draft reply', name: 'Compose' } }],
      note: '',
      missed: [],
    }],
    ['Rename the graph to Billing flow', {
      calls: [{ tool: 'rename_graph', args: { name: 'Billing flow' } }],
      note: '',
      missed: [],
    }],
    ['Delete Technical agent', {
      calls: [{ tool: 'delete_node', args: { node: 'Technical agent' } }],
      note: '',
      missed: [],
    }],
    ['Build the approval pipeline', {
      calls: [{ tool: 'load_template', args: { id: 'approval-pipeline' } }],
      note: 'Loading a template replaces the current graph; Undo restores the previous one.',
      missed: [],
    }],
    ['Tidy the layout', { calls: [{ tool: 'tidy', args: {} }], note: '', missed: [] }],
    ['Validate the graph', { calls: [{ tool: 'validate', args: {} }], note: '', missed: [] }],
  ];
  for (const [prompt, expected] of cases) {
    assert.deepEqual(rules.planCopilot(prompt), expected, prompt);
  }
});

test('rules planner reports unparsed requests', () => {
  const plan = rules.planCopilot('Do a barrel roll');
  assert.deepEqual(plan.calls, []);
  assert.deepEqual(plan.missed, ['Do a barrel roll']);
  assert.equal(
    plan.note,
    `${rules.COPILOT_CAPS}\n\nI could not parse: Do a barrel roll`
  );
  const partial = rules.planCopilot('Tidy the layout; then make me a sandwich');
  assert.deepEqual(partial.calls, [{ tool: 'tidy', args: {} }]);
  assert.equal(partial.note, 'Not parsed: then make me a sandwich');
});

test('model planner accepts native tool calls and de-duplicates existing titles', async () => {
  const { fetchImpl, requests } = scriptedFetch([
    reply({ tool_calls: [tc('add_node', { type: 'human', title: 'Review', after: 'Draft reply' })] }),
  ]);
  const plan = await planner.requestModelPlan('Add a human review after Draft reply', 'fake-model', [], fetchImpl);
  assert.deepEqual(plan, {
    calls: [
      { tool: 'add_node', args: { type: 'human', title: 'Human review', after: 'Draft reply', prompt: 'Review the output from Draft reply before continuing.' } },
      { tool: 'connect', args: { from: 'Draft reply', to: '@new' } },
    ],
    note: '',
  });
  assert.equal(requests.length, 1);
  assertRequestShape(requests, 'fake-model');
  assert.equal(requests[0].body.messages[0].role, 'system');
  assert.equal(requests[0].body.messages[0].content, COPILOT_SYSTEM_PROMPT);
  assert.match(requests[0].body.messages[1].content, /Request: Add a human review after Draft reply$/);
});

test('model planner maps a requested new title used in connect onto @new', async () => {
  const { fetchImpl, requests } = scriptedFetch([
    reply({
      tool_calls: [
        tc('add_node', { type: 'human', title: 'Review', after: 'Draft reply' }),
        tc('connect', { from: 'Draft reply', to: 'Review' }),
      ],
    }),
  ]);
  const plan = await planner.requestModelPlan('Add a review after Draft reply and connect it', 'fake-model', [], fetchImpl);
  assert.deepEqual(plan, {
    calls: [
      { tool: 'add_node', args: { type: 'human', title: 'Human review', after: 'Draft reply', prompt: 'Review the output from Draft reply before continuing.' } },
      { tool: 'connect', args: { from: 'Draft reply', to: '@new' } },
    ],
    note: '',
  });
  assert.equal(requests.length, 1);
});

test('model planner keeps a human review prompt supplied by the model', async () => {
  const { fetchImpl } = scriptedFetch([
    reply({ tool_calls: [tc('add_node', { type: 'human', title: 'Review', prompt: 'Review the drafted reply for accuracy before sending.' })] }),
  ]);
  const plan = await planner.requestModelPlan('Add a human review', 'fake-model', [], fetchImpl);
  assert.equal(plan.calls[0].args.prompt, 'Review the drafted reply for accuracy before sending.');
});

test('model planner falls back to the type default title on a duplicate', async () => {
  const { fetchImpl } = scriptedFetch([
    reply({ tool_calls: [tc('add_node', { type: 'llm', title: 'Draft reply' })] }),
  ]);
  const plan = await planner.requestModelPlan('Add another llm call', 'fake-model', [], fetchImpl);
  assert.deepEqual(plan, {
    calls: [{ tool: 'add_node', args: { type: 'llm', title: 'LLM call' } }],
    note: '',
  });
});

test('model planner parses a fenced JSON content reply', async () => {
  const content = '```json\n{"calls":[{"tool":"add_node","args":{"type":"router","title":"Router","after":"Draft reply"}}]}\n```';
  const { fetchImpl, requests } = scriptedFetch([reply({ content })]);
  const plan = await planner.requestModelPlan('Add a router after Draft reply', 'fake-model', [], fetchImpl);
  assert.deepEqual(plan, {
    calls: [
      { tool: 'add_node', args: { type: 'router', title: 'Router', after: 'Draft reply' } },
      { tool: 'connect', args: { from: 'Draft reply', to: '@new' } },
    ],
    note: "planned from the model's JSON reply",
  });
  assert.equal(requests.length, 1);
});

test('model planner repairs one unusable pass with the exact repair prompt', async () => {
  const { fetchImpl, requests } = scriptedFetch([
    reply({ tool_calls: [tc('do_magic', {})] }),
    reply({ tool_calls: [tc('add_node', { type: 'human', title: 'Review', after: 'Draft reply' })] }),
  ]);
  const plan = await planner.requestModelPlan('Add a human review after Draft reply', 'fake-model', [], fetchImpl);
  assert.deepEqual(plan, {
    calls: [
      { tool: 'add_node', args: { type: 'human', title: 'Human review', after: 'Draft reply', prompt: 'Review the output from Draft reply before continuing.' } },
      { tool: 'connect', args: { from: 'Draft reply', to: '@new' } },
    ],
    note: 'repaired on a second pass',
  });
  assert.equal(requests.length, 2);
  assertRequestShape(requests, 'fake-model');
  const repair = requests[1].body.messages;
  assert.equal(repair.length, 3);
  assert.equal(repair[0].role, 'system');
  assert.equal(repair[1].role, 'user');
  assert.equal(
    repair[2].content,
    'Your previous response could not be used (model proposed unknown tool(s): do_magic). Re-plan the same request now: call the provided tools, never answer in prose, and include EVERY required argument (add_node needs "type", one of start|llm|decider|tool|router|human|recall|gap|ask|memory|end|file).'
  );
});

test('model planner returns prose replies unchanged without repairing', async () => {
  const content = 'There are two agents on this graph. Which one do you mean?';
  const { fetchImpl, requests } = scriptedFetch([reply({ content })]);
  const plan = await planner.requestModelPlan('Connect the agent to End', 'fake-model', [], fetchImpl);
  assert.deepEqual(plan, { calls: [], note: content });
  assert.equal(requests.length, 1);
});

test('model planner repairs an empty first reply and returns a second-pass prose reply', async () => {
  const { fetchImpl, requests } = scriptedFetch([
    reply({}),
    reply({ content: 'Which agent did you mean?' }),
  ]);
  const plan = await planner.requestModelPlan('Connect it to the end', 'fake-model', [], fetchImpl);
  assert.deepEqual(plan, { calls: [], note: 'Which agent did you mean?' });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.messages[2].content,
    'Your previous response could not be used (your reply contained no tool calls and no text). Re-plan the same request now: call the provided tools, never answer in prose, and include EVERY required argument (add_node needs "type", one of start|llm|decider|tool|router|human|recall|gap|ask|memory|end|file).');
});

test('model planner reports persistent unusability after the repair pass', async () => {
  const { fetchImpl, requests } = scriptedFetch([
    reply({ tool_calls: [tc('do_magic', {})] }),
    reply({ tool_calls: [tc('still_wrong', {})] }),
  ]);
  await assert.rejects(
    planner.requestModelPlan('Add something', 'fake-model', [], fetchImpl),
    { message: 'still unusable after one repair pass (model proposed unknown tool(s): still_wrong; first pass: model proposed unknown tool(s): do_magic)' }
  );
  assert.equal(requests.length, 2);
});

test('model planner forwards conversation history and rejects file:// mode without fetching', async () => {
  const history = [
    { role: 'user', content: 'Earlier question' },
    { role: 'assistant', content: 'Earlier answer' },
  ];
  const { fetchImpl, requests } = scriptedFetch([
    reply({ content: 'Answer' }),
  ]);
  const plan = await planner.requestModelPlan('Follow up', 'fake-model', history, fetchImpl);
  assert.deepEqual(plan, { calls: [], note: 'Answer' });
  assert.equal(requests[0].body.messages.length, 4);
  assert.deepEqual(requests[0].body.messages.slice(1, 3), history);

  const previousLocation = globalThis.location;
  globalThis.location = { protocol: 'file:' };
  try {
    let called = false;
    await assert.rejects(
      planner.requestModelPlan('Add a node', 'fake-model', [], async () => {
        called = true;
        return reply({});
      }),
      { message: 'model mode needs `python3 serve.py`; reload from http://127.0.0.1:8770' }
    );
    assert.equal(called, false);
  } finally {
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
});

test('requestModelPlan records diagnostics capped at eight rows', async () => {
  const store = new Map();
  const stub = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: stub });
  try {
    for (let i = 0; i < 9; i += 1) {
      const { fetchImpl } = scriptedFetch([
        reply({ content: `reply ${i}` }),
      ]);
      const plan = await planner.requestModelPlan('Hi', `fake-model-${i}`, [], fetchImpl);
      assert.deepEqual(plan, { calls: [], note: `reply ${i}` });
    }
    const rows = JSON.parse(store.get(planner.COPILOT_DIAG_KEY));
    assert.equal(rows.length, 8);
    assert.equal(rows[7].model, 'fake-model-8');
    const last = rows[7];
    assert.deepEqual(Object.keys(last).sort(), [
      'at', 'calls', 'error', 'historyMsgs', 'model', 'responseChars', 'rounds', 'secs',
    ]);
    assert.equal(last.historyMsgs, 0);
    assert.equal(last.rounds, 1);
    assert.equal(last.calls, 0);
    assert.equal(last.responseChars, 'reply 8'.length);
    assert.equal(last.error, null);
    assert.ok(Math.abs(new Date(last.at).getTime() - Date.now()) < 60000);
    assert.ok(last.secs >= 0);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
});
