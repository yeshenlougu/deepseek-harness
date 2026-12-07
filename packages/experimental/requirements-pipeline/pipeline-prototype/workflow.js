export const outcomes = { pass: '通过', return: '退回' };

export function initialWorkflow(milestones) {
  const order = ['new', 'analyzed', 'designed', 'developed', 'ai-audited', 'done'];
  return {
    start: 'new',
    end: 'done',
    nodes: milestones.map(([id, name, bindings]) => ({
      id,
      type: 'milestone',
      position: id === 'rework' ? { x: 705, y: 243 } : { x: order.indexOf(id) * 203, y: 34 },
      data: { name, bindings },
    })).sort((a, b) => (a.id === 'rework' ? Infinity : a.position.x) - (b.id === 'rework' ? Infinity : b.position.x)),
    routes: [
      ...order.slice(0, -1).map((source, index) => ({ source, target: order[index + 1], outcome: 'pass' })),
      { source: 'rework', target: 'developed', outcome: 'pass' },
      { source: 'developed', target: 'rework', outcome: 'return' },
      { source: 'ai-audited', target: 'rework', outcome: 'return' },
    ],
  };
}

export function destination(routes, source, outcome) {
  return routes.find(route => route.source === source && route.outcome === outcome)?.target ?? '';
}

export function setDestination(draft, source, outcome, target) {
  if (destination(draft.routes, source, outcome) === target) return draft;
  const routes = draft.routes.filter(route => route.source !== source || route.outcome !== outcome);
  if (target) routes.push({ source, outcome, target });
  return { ...draft, routes };
}

export function validateWorkflow(draft) {
  const { start, end, nodes, routes } = draft;
  const missingName = nodes.find(node => !node.data.name.trim());
  if (missingName) return { id: missingName.id, message: '请输入里程碑名称。' };
  const names = new Map(nodes.map(node => [node.id, node.data.name.trim()]));
  const graph = new Map(nodes.map(node => [node.id, {}]));
  for (const { source, target, outcome } of routes) graph.get(source)[outcome] = target;
  const reachable = new Set([start]);
  for (const id of reachable) {
    if (id === end) continue;
    const route = graph.get(id);
    if (!route.pass) return { id, message: `请给「${names.get(id)}」连接通过后的目标。` };
    reachable.add(route.pass);
    if (route.return) reachable.add(route.return);
  }
  const canFinish = new Set([end]);
  for (const id of reachable) {
    const visited = new Set();
    let current = id;
    while (!canFinish.has(current)) {
      if (visited.has(current)) return { id: current, message: `从「${names.get(current)}」连续通过会循环。请调整通过连线。` };
      visited.add(current);
      current = graph.get(current).pass;
    }
    for (const step of visited) canFinish.add(step);
  }
}
