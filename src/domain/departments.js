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

  AGS.domain.departments = { departmentSlug, departmentLabel, groupAgentsByDepartment };
})(globalThis.AGS = globalThis.AGS || {});
