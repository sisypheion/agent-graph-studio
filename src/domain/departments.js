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

  /* Overview layout for one department: Start -> one seeded LLM node per
     readable agent definition -> End, laid out in a grid, plus dashed
     coordination edges between agents that declare them (dispatchesTo,
     reportsTo, advises). Coordination is department structure, drawn as
     resource edges, not flow: it describes who works with whom, not a
     sequence. Relations to agents outside this group (or unknown ids) are
     dropped. Returns null when no agent in the group is readable. */
  function departmentOverviewGraph(group) {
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
      graph.llmSeedFromDef(agent),
    ));
    const nodes = [
      graph.mkNode('start', 40, midY, 'dept-start', { title: 'Start' }),
      ...agentNodes,
      graph.mkNode('end', x0 + cols * dx, midY, 'dept-end', { title: 'End' }),
    ];
    const edges = [];
    for (const n of agentNodes) {
      edges.push({ id: `e-${n.id}-in`, from: 'dept-start', to: n.id, fromPort: null, kind: 'flow' });
      edges.push({ id: `e-${n.id}-out`, from: n.id, to: 'dept-end', fromPort: null, kind: 'flow' });
    }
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
      schema: [],
      breakpoints: [],
      nodes,
      edges,
    };
  }

  AGS.domain.departments = { departmentSlug, departmentLabel, groupAgentsByDepartment, departmentOverviewGraph };
})(globalThis.AGS = globalThis.AGS || {});
