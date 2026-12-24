(function (AGS) {
  'use strict';
  AGS.domain = AGS.domain || {};
  const { simpleCond } = AGS.domain.exporter;

  let getState = () => null;
  let deciderFeedOf = () => null;
  let fx = { openConsole() {}, log() {}, toast() {} };

  function configure(effects = {}) {
    if (typeof effects.getState === 'function') getState = effects.getState;
    if (typeof effects.deciderFeedOf === 'function') deciderFeedOf = effects.deciderFeedOf;
    if (effects.fx) fx = { ...fx, ...effects.fx };
  }

  function cycleIncludesRouterExit(cycle, nodeById, flow) {
    const cycleNodes = new Set(cycle);
    const canExit = (id, seen) => {
      if (cycleNodes.has(id) || seen.has(id)) return false;
      const node = nodeById(id);
      if (!node) return false;
      if (node.type === 'end') return true;
      const nextSeen = new Set(seen);
      nextSeen.add(id);
      return flow.some((e) => e.from === id && canExit(e.to, nextSeen));
    };
    for (const id of cycleNodes) {
      if (nodeById(id)?.type !== 'router') continue;
      if (flow.some((e) => e.from === id && e.fromPort && canExit(e.to, new Set()))) {
        return true;
      }
    }
    return false;
  }

  function findCycle() {
    const state = getState();
    const nodeById = (id) => state.nodes.find((n) => n.id === id);
    const flow = state.edges.filter((e) => e.kind !== 'resource');
    const adj = new Map();
    for (const e of flow) {
      if (!adj.has(e.from)) adj.set(e.from, []);
      adj.get(e.from).push(e.to);
    }
    const color = new Map();
    const stack = [];
    let cycle = null;
    const dfs = (id) => {
      color.set(id, 1);
      stack.push(id);
      for (const next of adj.get(id) || []) {
        if (cycle) return;
        if (color.get(next) === 1) {
          cycle = stack.slice(stack.indexOf(next)).concat(next);
          return;
        }
        if (!color.get(next)) dfs(next);
        if (cycle) return;
      }
      stack.pop();
      color.set(id, 2);
    };
    for (const n of state.nodes) if (!color.get(n.id)) dfs(n.id);
    /* A loop with a router branch that can exit is the loop-back pattern
       LangGraph supports (e.g. send the draft back after review); flag it as a
       warning-shaped note. A cycle with no way out is a real error: the graph
       re-visits a node on every path. */
    const conditionalBack = Boolean(cycle && cycleIncludesRouterExit(cycle, nodeById, flow));
    return cycle ? { path: cycle, conditionalBack } : null;
  }

  function validateGraph() {
    const state = getState();
    const nodeById = (id) => state.nodes.find((n) => n.id === id);
    const models = AGS.domain.models;
    const issues = [];
    const nodes = state.nodes;
    const flow = state.edges.filter((e) => e.kind !== 'resource');
    const starts = nodes.filter((n) => n.type === 'start');

    if (!starts.length) issues.push({ level: 'error', text: 'No Start node: the graph has no entry point' });
    if (!nodes.some((n) => n.type === 'end')) issues.push({ level: 'warn', text: 'No End node: the run has no terminal state' });

    for (const n of nodes) {
      if (n.type !== 'router' || !deciderFeedOf(n)) continue;
      if (!(n.config.routes || []).some((r) => simpleCond(r.expr) === 'always')) {
        issues.push({ level: 'warn', text: `${n.config.title} is fed by a Decider but has no else (always) route: gate redirects and unmatched labels would ride the last route` });
      }
    }

    const cycle = findCycle();
    if (cycle) {
      if (cycle.conditionalBack) {
        issues.push({ level: 'warn', text: 'Conditional loop detected: ' + cycle.path.map((id) => nodeById(id)?.config.title || id).join(' -> ') + ' (the loop includes a router branch; intended pattern, check the route conditions)' });
      } else {
        issues.push({ level: 'error', text: 'Cycle detected: ' + cycle.path.map((id) => nodeById(id)?.config.title || id).join(' -> ') });
      }
    }

    /* A node bound as a resource (Tool, Checkpointer, File attached to an
       LLM) is attached, not orphaned: it never sits on the flow path. */
    const boundAsResource = new Set(state.edges.filter((e) => e.kind === 'resource').flatMap((e) => [e.from, e.to]));
    if (starts.length) {
      const reachable = new Set();
      const queue = [starts[0].id];
      while (queue.length) {
        const id = queue.shift();
        if (reachable.has(id)) continue;
        reachable.add(id);
        for (const e of flow) if (e.from === id) queue.push(e.to);
      }
      const unreachable = nodes.filter((n) => !reachable.has(n.id) && !boundAsResource.has(n.id));
      if (unreachable.length) issues.push({ level: 'warn', text: 'Unreachable from Start: ' + unreachable.map((n) => n.config.title).join(', ') });
    }

    const declared = new Set(state.schema.map((c) => c.key));
    for (const n of nodes) {
      if (n.type === 'router') {
        for (const r of n.config.routes || []) {
          if (!flow.some((e) => e.from === n.id && e.fromPort === r.id)) {
            issues.push({ level: 'warn', text: `Router "${n.config.title}": branch "${r.label}" has no outgoing edge` });
          }
        }
      }
      if (!['end', 'memory'].includes(n.type) && !boundAsResource.has(n.id) && !flow.some((e) => e.from === n.id)) {
        issues.push({ level: 'warn', text: `"${n.config.title}" has no outgoing flow edge` });
      }
      if (n.type === 'llm' && n.config.inputSource === 'file' && !String(n.config.inputFile || '').trim()) {
        issues.push({ level: 'warn', text: `LLM "${n.config.title}": input is from a file but none is named` });
      }
      if (n.type === 'llm' && n.config.systemSource === 'file' && !String(n.config.systemFile || '').trim()) {
        issues.push({ level: 'warn', text: `LLM "${n.config.title}": system prompt is from a file but none is named` });
      }
      for (const f of n.type === 'llm' && Array.isArray(n.config.files) ? n.config.files : []) {
        if (!f || typeof f.path !== 'string' || !f.path.trim() || !['read', 'write', 'reference'].includes(f.purpose)) {
          issues.push({ level: 'warn', text: `LLM "${n.config.title}": declared file ${JSON.stringify(f)} needs a path and a purpose (read, write, or reference)` });
        }
      }
      if (n.type === 'decider' && !(n.config.labels || []).filter(Boolean).length) {
        issues.push({ level: 'warn', text: `Decider "${n.config.title}": no labels to rank` });
      }
      for (const key of n.config.writes || []) {
        if (key && !declared.has(key)) {
          issues.push({ level: 'warn', text: `"${n.config.title}" writes "${key}", which is not declared in the state schema` });
        }
      }
      if ((n.type === 'llm' || n.type === 'decider') && models.modelsReady()) {
        const m = models.localModels().find((x) => x.name === n.config.model);
        const needed = n.type === 'decider' ? ['decision'] : n.type === 'llm' && AGS.domain.graph.llmHasAttachments(n) ? ['completion', 'tools'] : ['completion'];
        if (!m) {
          issues.push({ level: 'warn', text: `"${n.config.title}" pins model "${n.config.model}", which is not installed locally` });
        } else {
          const missing = needed.filter((c) => !models.hasCap(m, c));
          if (missing.length) {
            issues.push({ level: 'warn', text: `"${n.config.title}" pins model "${n.config.model}", which lacks ${missing.join(' + ')} for ${n.type} nodes` });
          }
        }
      }
    }

    fx.openConsole();
    if (!issues.length) {
      fx.log(`Graph is valid: ${nodes.length} nodes, ${flow.length} flow edges`, 'ok');
      fx.toast('Graph is valid');
    } else {
      issues.forEach((i) => fx.log(i.text, i.level === 'error' ? 'error' : 'warn'));
      const errors = issues.filter((i) => i.level === 'error').length;
      fx.log(`${issues.length} finding(s), ${errors} error(s)`, errors ? 'error' : 'warn');
      fx.toast(errors ? `${errors} error(s) \u2014 see execution log` : `${issues.length} warning(s) \u2014 see execution log`, errors > 0);
    }
    return issues;
  }

  AGS.domain.validate = { configure, findCycle, validateGraph };
})(globalThis.AGS = globalThis.AGS || {});
