import test from 'node:test';
import assert from 'node:assert/strict';
import { loadStudio, sourceFilesForLayers } from './load-studio.mjs';

const AGS = loadStudio(sourceFilesForLayers(['core', 'domain', 'engine']));
const { state } = AGS.core.store;
const runEngine = AGS.engine.run;
const realrun = AGS.engine.realrun;

AGS.domain.graph.configure({ getState: () => state });
AGS.domain.exporter.configure({ getState: () => state });

function seedRealGraph() {
  state.name = 'real-test';
  state.schema = [
    { key: 'messages', type: 'messages', reducer: 'add_messages' },
    { key: 'review_notes', type: 'str', reducer: null },
  ];
  state.nodes = [
    { id: 'start', type: 'start', config: { title: 'Start', writes: [] } },
    { id: 'draft', type: 'llm', config: { title: 'Draft', model: 'local-test', writes: ['messages'] } },
    {
      id: 'review',
      type: 'human',
      config: { title: 'Review', actions: ['approve', 'edit', 'reject'], writes: ['review_notes'] },
    },
    { id: 'end', type: 'end', config: { title: 'End', output: 'messages[-1]', writes: [] } },
  ];
  state.edges = [
    { id: 'e1', from: 'start', to: 'draft', kind: 'flow' },
    { id: 'e2', from: 'draft', to: 'review', kind: 'flow' },
    { id: 'e3', from: 'review', to: 'end', kind: 'flow' },
  ];
  state.selection = { kind: null, id: null };
  state.nodeStatus = {};
  state.edgeStatus = {};
  state.nodeOutput = {};
  state.breakpoints = new Set();
  state.running = false;
  state.runId = 0;
  state.resume = null;
  state.lastMessage = 'hello';
  state.chat = [];
  state.reviewDecisions = {};
}

function stubHooks(calls, overrides = {}) {
  runEngine.configure({
    setNodeStatus: (id, status) => {
      calls.push(['setNodeStatus', id, status]);
      state.nodeStatus[id] = status;
    },
    setRunButton: (running) => calls.push(['setRunButton', running]),
    setConsoleLive: (live) => calls.push(['setConsoleLive', live]),
    showPause: (text) => calls.push(['showPause', text]),
    hidePause: () => calls.push(['hidePause']),
    toggleReview: (open) => calls.push(['toggleReview', open]),
    renderHumanReview: (node) => calls.push(['renderHumanReview', node.id]),
    renderDeciderReview: (node) => calls.push(['renderDeciderReview', node.id]),
    renderAsk: (node, ctx) => calls.push(['renderAsk', node.id, ctx.questions]),
    renderBreakpointPause: (node) => calls.push(['renderBreakpointPause', node.id]),
    reviewInputs: () => [{ label: 'Run input', text: 'hello' }],
    openConsole: () => calls.push(['openConsole']),
    log: (message, level) => calls.push(['log', message, level]),
    toast: (message, isError) => calls.push(['toast', message, !!isError]),
    pushChat: (role, text, meta) => calls.push(['pushChat', role, text, meta || null]),
    renderAll: () => calls.push(['renderAll']),
    renderEdges: () => calls.push(['renderEdges']),
    renderInspector: () => calls.push(['renderInspector']),
    setSelection: (kind, id) => {
      calls.push(['setSelection', kind, id]);
      state.selection = { kind, id };
    },
    ...overrides,
  });
}

function ndjson(lines) {
  const encoder = new TextEncoder();
  const chunks = lines.map((line) => encoder.encode(`${JSON.stringify(line)}\n`));
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return {
    ok: true,
    status: 200,
    headers: { get: (key) => (key === 'content-type' ? 'application/x-ndjson; charset=utf-8' : null) },
    body,
  };
}

async function waitFor(predicate, label) {
  for (let i = 0; i < 1000; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function withHooks(fetchImpl, fn) {
  const previousFetch = globalThis.fetch;
  const previousLocation = globalThis.location;
  globalThis.location = { protocol: 'http:', hostname: '127.0.0.1' };
  globalThis.fetch = fetchImpl;
  const calls = [];
  stubHooks(calls);
  try {
    return await fn(calls);
  } finally {
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
}

function fxOf(calls) {
  return {
    renderAll: () => calls.push(['renderAll']),
    renderEdges: () => calls.push(['renderEdges']),
    renderInspector: () => calls.push(['renderInspector']),
    setRunButton: (running) => calls.push(['setRunButton', running]),
    setConsoleLive: (live) => calls.push(['setConsoleLive', live]),
    setNodeStatus: (id, status) => {
      calls.push(['setNodeStatus', id, status]);
      state.nodeStatus[id] = status;
    },
    openConsole: () => calls.push(['openConsole']),
    log: (message, level) => calls.push(['log', message, level]),
    toast: (message, isError) => calls.push(['toast', message, !!isError]),
    pushChat: (role, text, meta) => calls.push(['pushChat', role, text, meta || null]),
    addDocument: (doc) => calls.push(['addDocument', doc]),
    toggleReview: (open) => calls.push(['toggleReview', open]),
    renderBreakpointPause: (node) => calls.push(['renderBreakpointPause', node.id]),
    showPause: (text) => calls.push(['showPause', text]),
    hidePause: () => calls.push(['hidePause']),
  };
}

test('realrun execute streams events into outputs and completes', async () => {
  seedRealGraph();
  const calls = [];
  let executeBody = null;
  await withHooks(async (url, init) => {
    if (url === '/run/execute') {
      executeBody = JSON.parse(init.body);
      return ndjson([
        { type: 'warnings', warnings: ['tools are not invoked'] },
        { type: 'event', node_id: 'start', status: 'running' },
        { type: 'event', node_id: 'start', status: 'done', output: { status: 'started' } },
        { type: 'event', node_id: 'draft', status: 'running' },
        { type: 'event', node_id: 'draft', status: 'done', output: { content: 'Real answer' } },
        { type: 'event', node_id: 'end', status: 'running' },
        { type: 'event', node_id: 'end', status: 'done', output: { output: 'Real answer' } },
        { type: 'result', status: 'completed', error: null, run_id: null },
      ]);
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  }, async (hookCalls) => {
    const res = await realrun.execute({
      input: 'hello', fx: fxOf(calls), pauseRun: runEngine.pauseRun, finishRun: runEngine.finishRun,
      chatOutputs: true,
    });
    assert.equal(res.cancelled, false);
    assert.equal(res.status, 'completed');
    assert.deepEqual(res.outputs, [{ nodeId: 'draft', title: 'Draft', text: 'Real answer' }]);
    assert.deepEqual(
      calls.find((c) => c[0] === 'addDocument'),
      ['addDocument', { nodeId: 'draft', title: 'Draft', text: 'Real answer' }],
    );
    assert.equal(calls.some((c) => c[0] === 'pushChat' && c[1] === 'agent'), false);
    assert.match(executeBody.client_id, /^[A-Za-z0-9_-]{1,128}$/);
    assert.equal(state.nodeOutput.draft.content, 'Real answer');
    assert.equal(state.nodeOutput.end.output, 'Real answer');
    assert.equal(state.running, false);
    assert.equal(state.nodeStatus.draft, 'done');
    assert.ok(calls.some((c) => c[0] === 'log' && c[1] === 'tools are not invoked' && c[2] === 'warn'));
    assert.ok(calls.some((c) => c[0] === 'log' && /Run complete in/.test(c[1]) && c[2] === 'ok'));
    assert.ok(hookCalls.some((c) => c[0] === 'setRunButton' && c[1] === false));
    assert.equal(executeBody.graph.nodes.length, 4);
    assert.equal(executeBody.input, 'hello');
  });
});

test('realrun Ask pause waits for answers and resumes with them', async () => {
  seedRealGraph();
  state.nodes.push({
    id: 'ask',
    type: 'ask',
    config: { title: 'Ask user', writes: ['questions'] },
  });
  const calls = [];
  const posts = [];
  const questions = [
    { id: 'duration', field: 'duration', text: 'How long have you had this?', why: 'context' },
    { id: 'red_flags', field: 'red_flags', text: 'Any red-flag symptoms?', why: 'safety' },
  ];
  const questions2 = [
    { id: 'current_medications', field: 'current_medications', text: 'What medications do you take?', why: 'medication safety', durable: true, kind: 'medication', key: 'health.medications' },
  ];
  let resumes = 0;
  await withHooks(async (url, init) => {
    posts.push({ url, body: init && init.body ? JSON.parse(init.body) : null });
    if (url === '/run/execute') {
      return ndjson([
        { type: 'warnings', warnings: [] },
        { type: 'event', node_id: 'draft', status: 'done', output: { content: 'Needs facts' } },
        { type: 'event', node_id: 'ask', status: 'waiting_ask', output: { questions } },
        { type: 'result', status: 'waiting_ask', pending_ask: 'ask', run_id: 'run-ask' },
      ]);
    }
    if (url === '/run/resume') {
      resumes += 1;
      if (resumes === 1) {
        return ndjson([
          {
            type: 'event',
            node_id: 'ask',
            status: 'done',
            output: { action: 'answer', answered: ['duration'], answered_count: 1, clarify_round: 1 },
          },
          { type: 'event', node_id: 'ask', status: 'waiting_ask', output: { questions: questions2 } },
          { type: 'result', status: 'waiting_ask', pending_ask: 'ask', run_id: 'run-ask-2' },
        ]);
      }
      return ndjson([
        {
          type: 'event',
          node_id: 'ask',
          status: 'done',
          output: { action: 'answer', answered: ['current_medications'], answered_count: 1, clarify_round: 2 },
        },
        { type: 'event', node_id: 'end', status: 'done', output: { output: 'Answered' } },
        { type: 'result', status: 'completed', error: null, run_id: null },
      ]);
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  }, async (hookCalls) => {
    const promise = realrun.execute({
      input: 'I have a headache', fx: fxOf(calls), pauseRun: runEngine.pauseRun, finishRun: runEngine.finishRun,
    });
    await waitFor(() => hookCalls.some((c) => c[0] === 'renderAsk'), 'ask pause');
    const askCall = hookCalls.find((c) => c[0] === 'renderAsk');
    assert.equal(askCall[1], 'ask');
    assert.deepEqual(askCall[2], questions);
    assert.ok(hookCalls.some((c) => c[0] === 'showPause'));
    runEngine.chooseAsk({
      duration: { status: 'answered', value: '2 days' },
      red_flags: { status: 'unknown', value: '' },
    }, []);
    await waitFor(() => hookCalls.filter((c) => c[0] === 'renderAsk').length === 2, 'second ask pause');
    const askCalls = hookCalls.filter((c) => c[0] === 'renderAsk');
    assert.deepEqual(askCalls[1][2], questions2);
    runEngine.chooseAsk({
      current_medications: { status: 'answered', value: 'none' },
    }, [{ kind: 'medication', key: 'health.medications', value: 'none' }]);
    const res = await promise;
    assert.equal(res.status, 'completed');
    const resume = posts.filter((p) => p.url === '/run/resume');
    assert.equal(resume.length, 2);
    assert.equal(resume[0].body.run_id, 'run-ask');
    assert.equal(resume[0].body.action, 'answer');
    assert.deepEqual(resume[0].body.answers, {
      duration: { status: 'answered', value: '2 days' },
      red_flags: { status: 'unknown', value: '' },
    });
    assert.equal(resume[1].body.run_id, 'run-ask-2');
    assert.deepEqual(resume[1].body.answers, {
      current_medications: { status: 'answered', value: 'none' },
    });
    assert.equal(state.nodeOutput.ask.action, 'answer');
    assert.equal(state.nodeOutput.end.output, 'Answered');
  });
});

test('realrun warns when a model node hits its token limit', async () => {
  seedRealGraph();
  const calls = [];
  await withHooks(async (url) => {
    if (url === '/run/execute') {
      return ndjson([
        { type: 'event', node_id: 'draft', status: 'running' },
        { type: 'event', node_id: 'draft', status: 'done', output: { content: 'Cut', truncated: true } },
        { type: 'result', status: 'completed', error: null, run_id: null },
      ]);
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  }, async () => {
    const res = await realrun.execute({
      input: 'hello', fx: fxOf(calls), pauseRun: runEngine.pauseRun, finishRun: runEngine.finishRun,
      chatOutputs: true,
    });
    assert.equal(res.status, 'completed');
    const notice = 'Draft output was cut off at its token limit. Raise Max tokens for that node.';
    assert.ok(calls.some((c) => c[0] === 'log' && c[1] === `  warning: ${notice}` && c[2] === 'warn'));
    assert.deepEqual(calls.find((c) => c[0] === 'pushChat' && c[1] === 'system'), ['pushChat', 'system', notice, null]);
  });
});

test('realrun node test warns when the output hits the token limit', async () => {
  seedRealGraph();
  const calls = [];
  const node = state.nodes.find((n) => n.id === 'draft');
  node.config.maxTokens = 12;
  await withHooks(async (url) => {
    if (url === '/run/execute') {
      return ndjson([
        { type: 'event', node_id: 'draft', status: 'done', output: { content: 'Cut', truncated: true } },
        { type: 'result', status: 'completed', error: null, run_id: null },
      ]);
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  }, async () => {
    const res = await realrun.testNode({ node, input: 'hello', fx: fxOf(calls) });
    assert.equal(res.output.content, 'Cut');
    const notice = 'Draft output was cut off at its token limit (12 tokens). Raise Max tokens for that node.';
    assert.ok(calls.some((c) => c[0] === 'log' && c[1] === `  warning: ${notice}` && c[2] === 'warn'));
  });
});

test('realrun human review pauses and resumes with approve notes', async () => {
  seedRealGraph();
  const calls = [];
  const posts = [];
  await withHooks(async (url, init) => {
    posts.push({ url, body: init && init.body ? JSON.parse(init.body) : null });
    if (url === '/run/execute') {
      return ndjson([
        { type: 'warnings', warnings: [] },
        { type: 'event', node_id: 'draft', status: 'done', output: { content: 'Real answer' } },
        { type: 'event', node_id: 'review', status: 'waiting_human' },
        { type: 'result', status: 'waiting_human', pending_human: 'review', run_id: 'run-1' },
      ]);
    }
    if (url === '/run/resume') {
      return ndjson([
        { type: 'event', node_id: 'review', status: 'done', output: { action: 'approve', notes: 'looks good' } },
        { type: 'event', node_id: 'end', status: 'done', output: { output: 'Real answer' } },
        { type: 'result', status: 'completed', error: null, run_id: null },
      ]);
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  }, async (hookCalls) => {
    const promise = realrun.execute({
      input: 'hello', fx: fxOf(calls), pauseRun: runEngine.pauseRun, finishRun: runEngine.finishRun,
    });
    await waitFor(() => hookCalls.some((c) => c[0] === 'renderHumanReview'), 'human pause');
    runEngine.chooseReview('approve', 'looks good');
    const res = await promise;
    assert.equal(res.status, 'completed');
    assert.equal(state.nodeOutput.review.action, 'approve');
    assert.equal(state.nodeOutput.end.output, 'Real answer');
    const resume = posts.find((p) => p.url === '/run/resume');
    assert.equal(resume.body.run_id, 'run-1');
    assert.equal(resume.body.action, 'approve');
    assert.equal(resume.body.notes, 'looks good');
  });
});

test('realrun breakpoint pauses until continueRun then resumes', async () => {
  seedRealGraph();
  const calls = [];
  const posts = [];
  await withHooks(async (url, init) => {
    posts.push({ url, body: init && init.body ? JSON.parse(init.body) : null });
    if (url === '/run/execute') {
      return ndjson([
        { type: 'warnings', warnings: [] },
        { type: 'event', node_id: 'draft', status: 'waiting_breakpoint' },
        { type: 'result', status: 'waiting_breakpoint', pending_breakpoint: 'draft', run_id: 'run-2' },
      ]);
    }
    if (url === '/run/resume') {
      return ndjson([
        { type: 'event', node_id: 'draft', status: 'done', output: { content: 'Real answer' } },
        { type: 'event', node_id: 'end', status: 'done', output: { output: 'Real answer' } },
        { type: 'result', status: 'completed', error: null, run_id: null },
      ]);
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  }, async (hookCalls) => {
    const promise = realrun.execute({
      input: 'hello', fx: fxOf(calls), pauseRun: runEngine.pauseRun, finishRun: runEngine.finishRun,
    });
    await waitFor(() => calls.some((c) => c[0] === 'showPause'), 'breakpoint pause');
    assert.deepEqual(calls.find((c) => c[0] === 'renderBreakpointPause'), ['renderBreakpointPause', 'draft']);
    assert.match(calls.find((c) => c[0] === 'showPause')[1], /Breakpoint before "Draft" - paused before it runs/);
    assert.match(calls.find((c) => c[0] === 'pushChat' && c[1] === 'system')[2], /Continue runs this node/);
    runEngine.continueRun();
    const res = await promise;
    assert.equal(res.status, 'completed');
    const resume = posts.find((p) => p.url === '/run/resume');
    assert.equal(resume.body.action, 'continue');
    assert.equal(state.nodeOutput.draft.content, 'Real answer');
  });
});

test('realrun surfaces HTTP JSON errors without leaving running state', async () => {
  seedRealGraph();
  const calls = [];
  await withHooks(async (url) => {
    if (url === '/run/execute') {
      return {
        ok: false,
        status: 400,
        headers: { get: () => 'application/json' },
        json: async () => ({ error: 'cloud model is not available' }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  }, async (hookCalls) => {
    const res = await realrun.execute({
      input: 'hello', fx: fxOf(calls), pauseRun: runEngine.pauseRun, finishRun: runEngine.finishRun,
    });
    assert.equal(res.error, 'cloud model is not available');
    assert.equal(state.running, false);
    assert.ok(calls.some((c) => c[0] === 'log' && /Run failed: cloud model/.test(c[1]) && c[2] === 'error'));
  });
});

test('realrun reject stops and best-effort resumes with reject action', async () => {
  seedRealGraph();
  const calls = [];
  const posts = [];
  await withHooks(async (url, init) => {
    posts.push({ url, body: init && init.body ? JSON.parse(init.body) : null });
    if (url === '/run/execute') {
      return ndjson([
        { type: 'warnings', warnings: [] },
        { type: 'event', node_id: 'review', status: 'waiting_human' },
        { type: 'result', status: 'waiting_human', pending_human: 'review', run_id: 'run-3' },
      ]);
    }
    return ndjson([{ type: 'result', status: 'rejected', error: null, run_id: null }]);
  }, async (hookCalls) => {
    const promise = realrun.execute({
      input: 'hello', fx: fxOf(calls), pauseRun: runEngine.pauseRun, finishRun: runEngine.finishRun,
    });
    await waitFor(() => hookCalls.some((c) => c[0] === 'renderHumanReview'), 'human pause');
    runEngine.chooseReview('reject', 'wrong');
    const res = await promise;
    assert.equal(res.cancelled, true);
    await waitFor(() => posts.some((p) => p.url === '/run/resume'), 'reject resume');
    const resume = posts.find((p) => p.url === '/run/resume');
    assert.equal(resume.body.action, 'reject');
    assert.equal(resume.body.notes, 'wrong');
    assert.equal(posts.some((p) => p.url === '/run/interrupt'), false);
  });
});

test('realrun interrupt aborts active stream and ignores late events', async () => {
  seedRealGraph();
  const calls = [];
  let executeBody = null;
  let interruptBody = null;
  let startedResolve;
  const started = new Promise((resolve) => { startedResolve = resolve; });
  let resolveExecute;
  await withHooks(async (url, init) => {
    if (url === '/run/execute') {
      executeBody = JSON.parse(init.body);
      startedResolve();
      return new Promise((resolve) => { resolveExecute = resolve; });
    }
    if (url === '/run/interrupt') {
      interruptBody = JSON.parse(init.body);
      return { ok: true, status: 200, json: async () => ({ ok: true, interrupted: 'active' }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  }, async () => {
    const promise = realrun.execute({
      input: 'hello', fx: fxOf(calls), pauseRun: runEngine.pauseRun, finishRun: runEngine.finishRun,
      chatOutputs: true,
    });
    await started;
    const interrupted = await realrun.interruptActive();
    assert.equal(interrupted, true);
    resolveExecute(ndjson([
      { type: 'event', node_id: 'draft', status: 'done', output: { content: 'Late answer' } },
      { type: 'result', status: 'completed', error: null, run_id: null },
    ]));
    const res = await promise;
    assert.equal(res.cancelled, true);
    assert.equal(state.running, false);
    assert.equal(interruptBody.client_id, executeBody.client_id);
    assert.equal(calls.some((c) => c[0] === 'addDocument'), false);
    assert.equal(calls.some((c) => c[0] === 'pushChat' && c[1] === 'agent'), false);
    assert.deepEqual(state.nodeOutput, {});
  });
});

test('realrun handles a server interrupted result as cancelled', async () => {
  seedRealGraph();
  const calls = [];
  await withHooks(async (url) => {
    if (url === '/run/execute') {
      return ndjson([{ type: 'result', status: 'interrupted', error: null, run_id: null }]);
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  }, async () => {
    const res = await realrun.execute({
      input: 'hello', fx: fxOf(calls), pauseRun: runEngine.pauseRun, finishRun: runEngine.finishRun,
    });
    assert.equal(res.cancelled, true);
    assert.equal(res.status, 'interrupted');
    assert.equal(state.running, false);
    assert.ok(calls.some((c) => c[0] === 'log' && c[1] === 'Run interrupted' && c[2] === 'warn'));
  });
});

test('realrun explicit interrupt during human pause skips reject resume', async () => {
  seedRealGraph();
  const calls = [];
  const posts = [];
  await withHooks(async (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null;
    posts.push({ url, body });
    if (url === '/run/execute') {
      return ndjson([
        { type: 'warnings', warnings: [] },
        { type: 'event', node_id: 'review', status: 'waiting_human' },
        { type: 'result', status: 'waiting_human', pending_human: 'review', run_id: 'run-5' },
      ]);
    }
    if (url === '/run/interrupt') {
      return { ok: true, status: 200, json: async () => ({ ok: true, interrupted: 'paused' }) };
    }
    return ndjson([{ type: 'result', status: 'rejected', error: null, run_id: null }]);
  }, async (hookCalls) => {
    const promise = realrun.execute({
      input: 'hello', fx: fxOf(calls), pauseRun: runEngine.pauseRun, finishRun: runEngine.finishRun,
    });
    await waitFor(() => hookCalls.some((c) => c[0] === 'renderHumanReview'), 'human pause');
    state.reviewDecisions = { review: { action: 'reject', note: 'stop' } };
    runEngine.cancelRun(true);
    const res = await promise;
    assert.equal(res.cancelled, true);
    await waitFor(() => posts.some((p) => p.url === '/run/interrupt'), 'interrupt post');
    const interrupt = posts.find((p) => p.url === '/run/interrupt');
    assert.equal(interrupt.body.client_id, posts.find((p) => p.url === '/run/execute').body.client_id);
    assert.equal(interrupt.body.run_id, 'run-5');
    assert.equal(posts.some((p) => p.url === '/run/resume'), false);
  });
});

test('runGraph refuses to start on a stale served page', async () => {
  seedRealGraph();
  const calls = [];
  let executed = false;
  const previousLocation = globalThis.location;
  const previousExecute = realrun.execute;
  globalThis.location = { protocol: 'http:', hostname: '127.0.0.1' };
  realrun.execute = async () => { executed = true; return { cancelled: false }; };
  stubHooks(calls);
  runEngine.configure({ isStalePage: () => true });
  try {
    const res = await runEngine.runGraph({});
    assert.match(res.error, /Studio files changed/);
    assert.equal(executed, false);
    assert.deepEqual(state.nodeStatus, {});
    assert.ok(calls.some((c) => c[0] === 'toast' && /Studio files changed/.test(c[1]) && c[2] === true));
  } finally {
    runEngine.configure({ isStalePage: () => false });
    realrun.execute = previousExecute;
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
});

test('runGraph fails loudly on a served page when realrun did not load', async () => {
  seedRealGraph();
  const calls = [];
  const previousLocation = globalThis.location;
  const previousRealrun = AGS.engine.realrun;
  const previousFetch = globalThis.fetch;
  globalThis.location = { protocol: 'http:', hostname: '127.0.0.1' };
  globalThis.fetch = async () => { throw new Error('no HTTP request expected'); };
  delete AGS.engine.realrun;
  stubHooks(calls);
  try {
    const res = await runEngine.runGraph({});
    assert.match(res.error, /Real execution module did not load/);
    assert.deepEqual(state.nodeStatus, {});
    assert.equal(state.running, false);
    assert.ok(calls.some((c) => c[0] === 'toast' && /Real execution module did not load/.test(c[1]) && c[2] === true));
  } finally {
    AGS.engine.realrun = previousRealrun;
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});

test('isServed gates on loopback serve origins and fetch', () => {
  const previousLocation = globalThis.location;
  const previousFetch = globalThis.fetch;
  try {
    delete globalThis.location;
    assert.equal(realrun.isServed(), false);
    globalThis.location = { protocol: 'file:' };
    assert.equal(realrun.isServed(), false);
    globalThis.location = { protocol: 'https:', hostname: 'sisypheion.dev' };
    globalThis.fetch = async () => ({ ok: true });
    assert.equal(realrun.isServed(), false);
    globalThis.location = { protocol: 'http:', hostname: 'localhost' };
    assert.equal(realrun.isServed(), true);
    globalThis.location = { protocol: 'http:', hostname: '127.0.0.1' };
    assert.equal(realrun.isServed(), true);
  } finally {
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});
