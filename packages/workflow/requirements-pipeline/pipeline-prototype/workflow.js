import { initialWorkflowDiagram, validateWorkflowDiagram } from '../src/workflow-diagram.ts';

export const outcomes = { pass: '通过', return: '退回' };

export function initialWorkflow(names) {
  const { nodes, ...diagram } = initialWorkflowDiagram();
  return {
    ...diagram,
    nodes: nodes.map(({ id, roleStages, x, y }) => ({
      id,
      type: 'milestone',
      position: { x, y },
      data: { name: names[id], bindings: roleStages },
    })),
  };
}

export function hostDiagram({ nodes, ...diagram }) {
  return {
    ...diagram,
    nodes: nodes.map(({ id, position, data }) => ({
      id, name: data.name.trim(), roleStages: data.bindings, ...position,
      ...(data.promptBindings && { promptBindings: data.promptBindings }),
      ...(data.documentName?.trim() ? { documentName: data.documentName.trim() } : {}),
      ...(data.automatic === undefined ? {} : { automatic: data.automatic }),
    })),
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
  const issue = validateWorkflowDiagram(hostDiagram(draft));
  if (issue) return { id: issue.nodeId, message: messages[issue.reason] };
}

const messages = {
  nodes: '检查节点数量。', routes: '检查连线数量。',
  nodeId: '节点 ID 无效或重复。', nodeName: '请输入有效的里程碑名称。',
  documentName: '请输入有效的 Markdown 文件名。', roleStages: '请移除重复的角色节点。',
  position: '节点位置超出画布范围。', endpoints: '请选择不同的起点和终点。',
  route: '请选择有效的连线。', duplicateRoute: '每种流转结果只能连接一个目标。',
  passCycle: '通过连线不能形成循环。', missingPass: '请为可达的非终点节点连接通过去向。',
};
