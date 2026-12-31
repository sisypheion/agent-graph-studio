/* Agent departments: pure grouping of agent components by declared department. */
(function (AGS) {
  'use strict';
  AGS.domain = AGS.domain || {};

  const UNASSIGNED_ID = 'unassigned';

  /* Slugs are lowercase dash-separated so "Research", "research" and
     "research-ops" land in stable groups while the label stays readable. */
  function departmentSlug(value) {
    if (typeof value !== 'string') return '';
    return value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  function departmentLabel(slug) {
    if (!slug) return 'Unassigned';
    return slug
      .split('-')
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  /* Named departments sort alphabetically; agents without a declared
     department (including unreadable files, which carry no fields) group
     last as Unassigned. Within a group, input order is preserved. */
  function groupAgentsByDepartment(agents) {
    const list = Array.isArray(agents) ? agents.filter((a) => a && typeof a === 'object') : [];
    const bySlug = new Map();
    for (const agent of list) {
      const slug = departmentSlug(agent.department);
      if (!bySlug.has(slug)) bySlug.set(slug, []);
      bySlug.get(slug).push(agent);
    }
    return [...bySlug.entries()]
      .map(([slug, members]) => ({
        id: slug || UNASSIGNED_ID,
        label: departmentLabel(slug),
        unassigned: !slug,
        agents: members,
      }))
      .sort((a, b) => {
        if (a.unassigned !== b.unassigned) return a.unassigned ? 1 : -1;
        return a.label < b.label ? -1 : a.label > b.label ? 1 : 0;
      });
  }

  /* One LLM seed representing a resolved agent definition in single-node
     views (department overview): first step's system/model, union of tools,
     skills and mcp across steps, largest maxIterations, resolved files. */
  function agentOverviewSeed(def, templates) {
    const graph = AGS.domain.graph;
    const resolved = graph.resolveAgentDef(def, templates);
    const steps = Array.isArray(resolved.steps) ? resolved.steps : [];
    const first = steps[0] || {};
    const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : []);
    const union = (key) => [...new Set(steps.flatMap((s) => list(s && s[key])))];
    const pick = (key, vals) => (vals.length ? vals : list(resolved[key]));
    const seed = graph.llmSeedFromDef({
      ...resolved,
      overviewSystem: '',
      system: resolved.overviewSystem || resolved.system || first.system || '',
      model: resolved.model || first.model || '',
      tools: pick('tools', union('tools')),
      skills: pick('skills', union('skills')),
      mcp: pick('mcp', union('mcp')),
      maxIterations: Math.max(1, resolved.maxIterations || 1, ...steps.map((s) => (s && Number.isFinite(s.maxIterations) ? s.maxIterations : 1))),
      maxTokens: Math.max(
        resolved.maxTokens || 0,
        ...steps.map((s) => (s && Number.isFinite(s.maxTokens) ? s.maxTokens : 0)),
      ),
    });
    seed.agentCard = true;
    seed.agentSteps = steps.length;
    return seed;
  }

  /* Overview layout for one department: Start -> one seeded LLM node per
     readable agent definition -> End, laid out in a grid, plus dashed
     coordination edges between agents that declare them (dispatchesTo,
     reportsTo, advises). Coordination is department structure, drawn as
     resource edges, not flow: it describes who works with whom, not a
     sequence. Relations to agents outside this group (or unknown ids) are
     dropped. Returns null when no agent in the group is readable. */
  function departmentOverviewGraph(group, templates) {
    const graph = AGS.domain.graph;
    if (!group || !Array.isArray(group.agents)) return null;
    const readable = group.agents.filter((a) => a && a.parsed !== false && a.id);
    if (!readable.length) return null;
    const nodeIdFor = (agentId) => `dept-${String(agentId).replace(/[^A-Za-z0-9_-]+/g, '-')}`;
    const inGroup = new Set(readable.map((a) => a.id));
    const cols = 3;
    const x0 = 360, y0 = 40, dx = 380, dy = 220;
    const rows = Math.ceil(readable.length / cols);
    const midY = y0 + ((rows - 1) * dy) / 2;
    const agentNodes = readable.map((agent, i) => graph.mkNode(
      'llm',
      x0 + (i % cols) * dx,
      y0 + Math.floor(i / cols) * dy,
      nodeIdFor(agent.id),
      agentOverviewSeed(agent, templates),
    ));
    const nodes = [
      graph.mkNode('start', 40, midY, 'dept-start', { title: 'Start' }),
      ...agentNodes,
      graph.mkNode('end', x0 + cols * dx, midY, 'dept-end', { title: 'End' }),
    ];
    /* A member that supervises others (def declares `supervises`) becomes
       the department's director: supervised agents each write their verdict
       to their own state key (never the shared thread, so nobody anchors on
       an earlier agent's prose), the director reads exactly those keys via
       its def's contextKeys, and the chat/End output is the director's brief
       alone. Full opinions stay in the documents store, not the chat. */
    const supervisorDef = readable
      .map((a) => ({ agent: a, def: graph.normalizeAgentDef(a) }))
      .find(({ def }) => def.supervises.length);
    const supervisedIds = supervisorDef
      ? supervisorDef.def.supervises.filter((id) => readable.some((a) => a.id === id))
      : [];
    const supervisorId = supervisorDef ? supervisorDef.agent.id : null;
    /* State keys are the agent ids themselves - the director def's
       contextKeys name agent ids, so a write channel and a read key are the
       same string and the wiring cannot drift. */
    const channelSchema = supervisedIds.map((id) => ({ key: id, type: 'str' }));
    for (const n of agentNodes) {
      if (supervisedIds.includes(n.config.agentId)) n.config.writes = [n.config.agentId];
    }
    /* The director may send requests back into the department: a def-level
       `dispatchesTo` names the members it can re-ask, and `maxDispatches`
       bounds how many times it may do so before answering the owner. */
    if (supervisorId && supervisedIds.length) {
      const directorNode = nodes.find((n) => n.id === 'dept-' + supervisorId);
      const entries = supervisorDef.def.dispatchesTo
        .filter((id) => supervisedIds.includes(id))
        .map((id) => ({
          agent: id,
          node: nodeIdFor(id),
          tool: 'ask_' + id.replace(/[^a-zA-Z0-9]/g, '_'),
        }));
      if (entries.length) directorNode.config.dispatches = entries;
      if (supervisorDef.def.maxDispatches) directorNode.config.maxDispatches = supervisorDef.def.maxDispatches;
    }
    const edges = [];
    const endNode = nodes[nodes.length - 1];
    const hasDirector = !!(supervisorId && supervisedIds.length);
    for (const n of agentNodes) {
      const isDirected = hasDirector && n.id !== 'dept-' + supervisorId && supervisedIds.includes(n.id.replace('dept-', ''));
      if (hasDirector && n.id === 'dept-' + supervisorId) {
        for (const t of supervisedIds) {
          edges.push({ id: `e-${t}-dir`, from: `dept-${t}`, to: n.id, fromPort: null, kind: 'flow' });
        }
        edges.push({ id: `e-${n.id}-end`, from: n.id, to: 'dept-end', fromPort: null, kind: 'flow' });
        continue;
      }
      if (isDirected) {
        edges.push({ id: `e-${n.id}-in`, from: 'dept-start', to: n.id, fromPort: null, kind: 'flow' });
        continue; // the supervised agent's out-edge lands on the director
      }
      edges.push({ id: `e-${n.id}-in`, from: 'dept-start', to: n.id, fromPort: null, kind: 'flow' });
      edges.push({ id: `e-${n.id}-out`, from: n.id, to: 'dept-end', fromPort: null, kind: 'flow' });
    }
    endNode.config.writes = [];
    const seen = new Set();
    const relate = (fromId, toId, label) => {
      if (!toId || toId === fromId || !inGroup.has(toId)) return;
      const key = `${fromId}->${toId}:${label}`;
      if (seen.has(key)) return;
      seen.add(key);
      edges.push({ id: `e-coord-${nodeIdFor(fromId)}-${nodeIdFor(toId)}-${label}`, from: nodeIdFor(fromId), to: nodeIdFor(toId), fromPort: null, kind: 'resource', label });
    };
    for (const agent of readable) {
      const coord = graph.normalizeAgentDef(agent).coordination;
      for (const to of coord.dispatchesTo) relate(agent.id, to, 'dispatches');
      if (coord.reportsTo) relate(agent.id, coord.reportsTo, 'reports');
      for (const to of coord.advises) relate(agent.id, to, 'advises');
    }
    return {
      name: `Department overview — ${group.label}`,
      schema: channelSchema,
      breakpoints: [],
      nodes,
      edges,
    };
  }

  /* An agent's own graph: Start -> the agent's LLM steps in sequence -> End,
     with its kit attached as resource nodes — a Checkpointer for memory, a
     Tool node per (step, tool), and a File node per declared file bound to
     the first step. Skills and MCP stay LLM config (they are loadable ids,
     not nodes). Flat definitions resolve to a single step, so every agent
     has a graph, template-built or not. Returns null for an unreadable or
     step-less definition. */
  function agentGraphFromDef(def, templates) {
    if (def && def.parsed === false) return null;
    const graph = AGS.domain.graph;
    const resolved = def && Array.isArray(def.steps) && def.steps.length ? def : graph.resolveAgentDef(def, templates);
    if (!resolved || !Array.isArray(resolved.steps) || !resolved.steps.length) return null;
    const slug = (value) => String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'agent';
    const prefix = `ag-${slug(resolved.id || resolved.name)}`;
    const x0 = 360, y0 = 40, dx = 380, dy = 220;
    const steps = resolved.steps;
    const midY = y0 + Math.floor((steps.length - 1) * dy / 2) + 30;
    const nodes = [graph.mkNode('start', 40, midY, `${prefix}-start`, { title: 'Start' })];
    const stepIds = steps.map((seed, i) => {
      const id = `${prefix}-step-${i}`;
      nodes.push(graph.mkNode('llm', x0 + i * dx, y0 + i * dy, id, { agentId: resolved.id, ...seed }));
      return id;
    });
    nodes.push(graph.mkNode('end', x0 + steps.length * dx, midY, `${prefix}-end`, { title: 'End' }));
    const edges = [{ id: `${prefix}-e-in`, from: `${prefix}-start`, to: stepIds[0], fromPort: null, kind: 'flow' }];
    for (let i = 0; i + 1 < stepIds.length; i++) {
      edges.push({ id: `${prefix}-e-${i}`, from: stepIds[i], to: stepIds[i + 1], fromPort: null, kind: 'flow' });
    }
    edges.push({ id: `${prefix}-e-out`, from: stepIds[stepIds.length - 1], to: `${prefix}-end`, fromPort: null, kind: 'flow' });
    if (resolved.memory) {
      const memId = `${prefix}-memory`;
      nodes.push(graph.mkNode('memory', x0 - 340, y0, memId, { title: `${resolved.name || resolved.id} memory`, backend: resolved.memory.backend, threadId: resolved.memory.threadId }));
      edges.push({ id: `${prefix}-e-memory`, from: memId, to: stepIds[0], fromPort: null, kind: 'resource', label: 'checkpoint' });
    }
    steps.forEach((seed, i) => {
      for (const tool of seed.tools || []) {
        const id = `${prefix}-tool-${i}-${slug(tool)}`;
        nodes.push(graph.mkNode('tool', x0 + i * dx, y0 + i * dy + dy, id, { title: tool, tool }));
        edges.push({ id: `${prefix}-e-${id}`, from: id, to: stepIds[i], fromPort: null, kind: 'resource', label: 'tools' });
      }
    });
    (resolved.files || []).forEach((file, i) => {
      const id = `${prefix}-file-${i}`;
      nodes.push(graph.mkNode('file', x0 + (i % 3) * dx, y0 + 2 * dy, id, { title: file.path, path: file.path }));
      edges.push({ id: `${prefix}-e-${id}`, from: id, to: stepIds[0], fromPort: null, kind: 'resource', label: 'binding' });
    });
    return {
      name: `Agent graph — ${resolved.name || resolved.id}`,
      schema: [],
      breakpoints: [],
      nodes,
      edges,
    };
  }

  AGS.domain.departments = { departmentSlug, departmentLabel, groupAgentsByDepartment, departmentOverviewGraph, agentGraphFromDef };
})(globalThis.AGS = globalThis.AGS || {});
