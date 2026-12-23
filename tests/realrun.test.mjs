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
    reviewInputs: () => [{ label: 'Run input', text: 'hello' }],
    openConsole: () => calls.push(['openConsole']),
    log: (message, level) => calls.push(['log', message, level]),
    toast: (message, isError) => calls.push(['toast', message, !!isError]),
    pushChat: (role, text) => calls.push(['pushChat', role, text]),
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
  globalThis.location = { protocol: 'http:' };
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
    pushChat: (role, text) => calls.push(['pushChat', role, text]),
    toggleReview: (open) => calls.push(['toggleReview', open]),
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
    });
    assert.equal(res.cancelled, false);
    assert.equal(res.status, 'completed');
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
    assert.match(calls.find((c) => c[0] === 'showPause')[1], /Draft/);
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
  });
});

test('isServed gates on http(s) protocol and fetch', () => {
  const previousLocation = globalThis.location;
  const previousFetch = globalThis.fetch;
  try {
    delete globalThis.location;
    assert.equal(realrun.isServed(), false);
    globalThis.location = { protocol: 'file:' };
    assert.equal(realrun.isServed(), false);
    globalThis.location = { protocol: 'http:' };
    globalThis.fetch = async () => ({ ok: true });
    assert.equal(realrun.isServed(), true);
  } finally {
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
    if (previousFetch === undefined) delete globalThis.fetch;
    else globalThis.fetch = previousFetch;
  }
});
