/** Deterministic workflow validation, routing and preview shared by Host and Client. */
import { requireCondition } from './errors.ts'
import { nodeRole, nodeTriggers, selectablePrompts } from './role-bindings.ts'
import type {
  ActiveStage, NodeInstance, PipelineState, Requirement, RouteCondition, SimulationInput, SimulationResult, WorkflowDefinition,
  WorkflowId, WorkflowInstance, WorkflowIssue, WorkflowNode, WorkflowReference, WorkflowRoute, WorkflowTemplate, WorkflowVersion,
} from './types.ts'
import { defaultNames, isWorkflowDocumentName, nodeDocuments, workflowLimits } from './workflow-files.ts'

function required<T>(value: T | undefined): T {
  requireCondition(value !== undefined, 'invalid', 'The published workflow is incomplete. Restore the last valid version.')
  return value
}

/** Reserved identity of the seven-stage compatibility workflow. */
export const standardWorkflow = 'standard' as WorkflowId

function executable(stage: ActiveStage, options: Partial<WorkflowNode> = {}): WorkflowNode {
  const discussion = stage === 'design' || stage === 'acceptance'
  return {
    id: stage, name: stage, kind: discussion ? 'discussion' : 'agent', stage, automatic: !discussion,
    approval: discussion || stage === 'audit' ? 'manual' : 'automatic', documents: [defaultNames[stage]],
    workspace: stage === 'analysis' || stage === 'design' ? 'all' : 'primary', ...options,
  }
}

function edge(source: string, target: string, port: WorkflowRoute['port'] = 'pass'): WorkflowRoute {
  return { source, target, port }
}

function delivery(prefix: WorkflowNode[], extra: WorkflowRoute[] = []): WorkflowDefinition {
  const start: WorkflowNode = { id: 'start', name: 'start', kind: 'start' }
  const end: WorkflowNode = { id: 'done', name: 'done', kind: 'end' }
  const main = [start, ...prefix, executable('audit'), executable('acceptance'), end]
  const routes = main.slice(1).map((node, index) => edge(required(main[index]).id, node.id))
    .filter(route => !extra.some(other => other.source === route.source))
  return { purpose: 'code', nodes: [...main, executable('rework')], routes: [
    ...routes, ...extra, edge('audit', 'rework', 'return'), edge('acceptance', 'rework', 'return'), edge('rework', 'audit'),
  ] }
}

function starter(id: string, definition: WorkflowDefinition): WorkflowTemplate {
  return { id: id as WorkflowId, name: id, disabled: false, revision: 1, versions: [{ version: 1, publishedAt: 0, definition }] }
}

/** Four independent starter graphs. Customizations are published as additional versions or clones.
 * @returns Fresh graphs for the current profile.
 */
export function starterWorkflows(): WorkflowTemplate[] {
  const standard = delivery([executable('analysis'), executable('design'), executable('development')])
  const quick = delivery([executable('development')])
  const parallel = delivery([
    executable('design'), { id: 'split', name: 'split', kind: 'split', pair: 'join' },
    executable('development'), executable('development', { id: 'related', name: 'related', workspace: 'related', relatedIndex: 0 }),
    { id: 'join', name: 'join', kind: 'join', pair: 'split' },
  ], [edge('split', 'development', 'branch'), edge('split', 'related', 'branch'), edge('development', 'join')])
  const research: WorkflowDefinition = {
    purpose: 'research', nodes: [
      { id: 'start', name: 'start', kind: 'start' }, executable('analysis', { workspace: 'none' }),
      { id: 'review', name: 'review', kind: 'human', stage: 'acceptance' }, { id: 'done', name: 'done', kind: 'end' },
    ], routes: [edge('start', 'analysis'), edge('analysis', 'review'), edge('review', 'done'), edge('review', 'analysis', 'return')],
  }
  return [starter(standardWorkflow, standard), starter('quick-fix', quick), starter('multi-repo', parallel), starter('research', research)]
}

/** Resolve one immutable graph, including a disabled template already pinned by an item.
 * @param state - Profile containing published templates.
 * @param reference - Workflow version pinned to a requirement.
 * @returns The matching published version or undefined if the reference has no target.
 */
export function publishedWorkflow(state: Pick<PipelineState, 'workflows'>, reference: WorkflowReference): WorkflowVersion | undefined {
  return state.workflows?.find(value => value.id === reference.template)?.versions.find(value => value.version === reference.version)
}

/** Resolve the executable node for a specific visit.
 * @param state - Profile holding published versions.
 * @param item - Requirement projected at a particular visit.
 * @returns Work or end node for this visit.
 */
export function nodeFor(state: Pick<PipelineState, 'workflows'>, item: Requirement): WorkflowNode | undefined {
  const instance = item.workflow
  if (!instance) return undefined
  const visit = instance.nodes.findLast(node => node.visit === item.visit)
  return publishedWorkflow(state, instance)?.definition.nodes.find(node => node.id === visit?.nodeId)
}

/** Only Agent, discussion and owner-review nodes consume a visit before the terminal marker.
 * @param node - Candidate graph node.
 * @returns True for a node that can await an action.
 */
export function workNode(node: WorkflowNode): boolean {
  return node.kind === 'agent' || node.kind === 'discussion' || node.kind === 'human'
}

type PromptContext = {
  state: Pick<PipelineState, 'roles' | 'roleProfiles' | 'templates'>
  source: 'draft' | 'published'
}

function validNodePrompts(node: WorkflowNode, context: PromptContext | undefined): boolean {
  const role = context && nodeRole(context.state, node)
  if (node.role !== undefined && !role) return false
  const selections = node.promptBindings
  if (!selections) return true
  if (!context || !role) return false
  const triggers = nodeTriggers(node)
  const keys = Object.keys(selections)
  if (!keys.length || keys.some(key => !triggers.some(trigger => trigger === key))) return false
  return triggers.every((trigger) => {
    const binding = selections[trigger]
    if (!binding) return true
    if (context.source === 'draft') {
      return selectablePrompts(context.state, role, trigger).some(entry =>
        entry.template === binding.template && entry.version === binding.version)
    }
    return context.state.templates.some(entry => entry.id === binding.template
      && entry.versions.some(version => version.version === binding.version))
  })
}

function nodeIssue(node: WorkflowNode, context: PromptContext | undefined): WorkflowIssue['reason'] | undefined {
  if (!/^[\w-]{1,80}$/u.test(node.id) || !node.name.trim() || node.name.length > 100) return 'identity'
  if (node.position && [node.position.x, node.position.y].some(value =>
    !Number.isFinite(value) || Math.abs(value) > workflowLimits.maxCoordinate)) return 'position'
  if (node.completionRole !== undefined && node.kind !== 'end') return 'binding'
  const completion = node.kind === 'end' && node.completionRole !== undefined
  if (workNode(node) && !node.stage) return 'binding'
  if (node.kind === 'discussion' && node.stage !== 'design' && node.stage !== 'acceptance') return 'binding'
  if (node.kind === 'agent' && (node.stage === 'design' || node.stage === 'acceptance')) return 'binding'
  if (!validNodePrompts(node, context)) return 'binding'
  if (!workNode(node) && (node.stage || node.autoRework || node.model || node.evidence?.length
    || (!completion && (node.automatic || node.documents?.length)))) return 'binding'
  if (node.kind === 'human' && (node.model || node.deniedTools?.length || node.automatic || node.approval === 'automatic' || node.autoRework || node.role
    || node.documents?.length || node.evidence?.length)) return 'binding'
  if (node.kind === 'condition' && !node.condition) return 'routing'
  if (node.workspace === 'related' && (!Number.isInteger(node.relatedIndex) || (node.relatedIndex ?? -1) < 0)) return 'workspace'
  if (node.workspace === 'none' && node.evidence?.some(kind => kind !== 'tests')) return 'workspace'
  if (node.kind === 'agent' || node.kind === 'discussion' || completion) {
    if (node.deniedTools?.some(name => ['submit_pipeline_result', 'save_pipeline_document'].includes(name))) return 'binding'
    const documents = nodeDocuments(node)
    const plainNames = node.documents?.filter(entry => typeof entry === 'string') ?? []
    if (!documents.length || documents.length > workflowLimits.maxNodes || documents.some(doc =>
      !isWorkflowDocumentName(doc.fileName) || !/^[\w-]{1,80}$/u.test(doc.nodeId) || doc.name.length > workflowLimits.maxNameLength)
      || new Set(documents.map(doc => doc.nodeId)).size !== documents.length
      || new Set(plainNames.map(name => name.toLowerCase())).size !== plainNames.length) return 'document'
  }
  if (node.reworkLimit !== undefined && (!Number.isInteger(node.reworkLimit) || node.reworkLimit < 1 || node.reworkLimit > 10)) return 'rework'
}

function portsValid(node: WorkflowNode, routes: WorkflowRoute[]): boolean {
  const ports = routes.map(route => route.port).sort().join(',')
  if (node.kind === 'end') return !routes.length
  if (node.kind === 'split') return routes.length >= 2 && routes.every(route => route.port === 'branch')
    && new Set(routes.map(route => route.target)).size === routes.length
  if (node.kind === 'condition') return ports === 'no,yes'
  return ports === 'pass' || (workNode(node) && ports === 'pass,return')
}

/** Validate all graph paths before publication, including nesting and mandatory code reviews.
 * @param graph - Draft checked against the supported node and route limits.
 * @param context - Role catalog and whether choices must still be offered for publication.
 * @returns First invalid node or undefined.
 */
export function validateGraph(graph: WorkflowDefinition, context?: PromptContext): WorkflowIssue | undefined {
  const { nodes, routes } = graph
  const lookup = new Map(nodes.map(node => [node.id, node]))
  const start = nodes.find(node => node.kind === 'start')
  if (!start || nodes.filter(node => node.kind === 'start').length !== 1 || nodes.filter(node => node.kind === 'end').length !== 1
    || nodes.length > workflowLimits.maxNodes || routes.length > workflowLimits.maxRoutes || lookup.size !== nodes.length) return { reason: 'endpoints', nodeId: '' }
  for (const route of routes) {
    if (!lookup.has(route.source) || !lookup.has(route.target) || route.target === start.id || route.source === route.target) {
      return { reason: 'routing', nodeId: route.source }
    }
    if (route.port === 'return' && !workNode(required(lookup.get(route.target)))) return { reason: 'rework', nodeId: route.source }
  }
  for (const node of nodes) {
    const issue = nodeIssue(node, context)
    if (issue) return { reason: issue, nodeId: node.id }
    const outgoing = routes.filter(route => route.source === node.id)
    if (!portsValid(node, outgoing)) return { reason: 'routing', nodeId: node.id }
    if (node.autoRework && !outgoing.some(route => route.port === 'return')) return { reason: 'rework', nodeId: node.id }
    if (node.kind === 'split' || node.kind === 'join') {
      const pair = lookup.get(node.pair ?? '')
      if (pair?.kind !== (node.kind === 'split' ? 'join' : 'split') || pair.pair !== node.id) return { reason: 'pair', nodeId: node.id }
    }
  }
  // Only named outputs can deliberately update one archive from several stages.
  const files = new Map<string, boolean>()
  for (const node of nodes) {
    for (const [index, doc] of nodeDocuments(node).entries()) {
      const explicit = typeof node.documents?.[index] !== 'string'
      if (files.has(doc.nodeId) && (!explicit || !files.get(doc.nodeId))) return { reason: 'document', nodeId: node.id }
      files.set(doc.nodeId, explicit)
    }
  }
  const visited = new Set<string>()
  const checking = new Set<string>()
  const scopes = new Map<string, string>()
  const returnTargets: { target: string; stack: string[]; phase: number }[] = []
  function walk(id: string, stack: string[], phase: number): WorkflowIssue | undefined {
    const node = required(lookup.get(id))
    if (checking.has(id)) return { reason: 'cycle', nodeId: id }
    if (node.kind === 'join') {
      if (stack.at(-1)?.split(':')[0] !== node.pair) return { reason: 'pair', nodeId: id }
      stack = stack.slice(0, -1)
    }
    const scope = stack.join('/')
    if (scopes.has(id) && scopes.get(id) !== scope) return { reason: 'pair', nodeId: id }
    scopes.set(id, scope)
    const key = `${id}:${phase}`
    if (visited.has(key)) return undefined
    visited.add(key)
    if (node.kind === 'end') {
      if (stack.length) return { reason: 'pair', nodeId: id }
      if (graph.purpose === 'code' && phase !== 2) return { reason: 'delivery', nodeId: id }
      return undefined
    }
    if (workNode(node)) {
      if (node.stage === 'audit') phase = 1
      if (node.stage === 'acceptance' && phase === 1) phase = 2
      if (node.stage === 'development' || node.stage === 'rework') phase = 0
    }
    checking.add(id)
    for (const [index, route] of routes.filter(route => route.source === id).entries()) {
      if (route.port === 'return') {
        returnTargets.push({ target: route.target, stack, phase: 0 })
        continue
      }
      const child = node.kind === 'split' ? [...stack, `${id}:${index}`] : stack
      const issue = walk(route.target, child, phase)
      if (issue) return issue
    }
    checking.delete(id)
  }
  const issue = walk(start.id, [], 0)
  if (issue) return issue
  for (const entry of returnTargets) {
    const invalid = walk(entry.target, entry.stack, entry.phase)
    if (invalid) return invalid
  }
  const missing = nodes.find(node => !scopes.has(node.id))
  if (missing) return { reason: 'unreachable', nodeId: missing.id }
}

type Inputs = Pick<SimulationInput, 'repository' | 'related' | 'criteria' | 'priority'>

/** Evaluate a named condition without interpreting code or template text.
 * @param condition - Published route predicate.
 * @param values - Concrete input flags.
 * @returns Selected condition port.
 */
export function conditionPort(condition: RouteCondition, values: Inputs): 'yes' | 'no' {
  const tested: Record<RouteCondition, boolean> = {
    'has-repository': values.repository, 'has-related': values.related, 'has-criteria': values.criteria,
    'high-priority': values.priority === 'high' || values.priority === 'urgent',
  }
  return tested[condition] ? 'yes' : 'no'
}

/** Select the same route inputs for a claim and its preview.
 * @param item - Requirement at the transition.
 * @returns Conditions independent of model output.
 */
export function routeInputs(item: Requirement): Inputs {
  return { repository: item.repo !== null, related: !!item.relatedRepos?.length, criteria: !!item.tasks.length, priority: item.priority ?? 'normal' }
}

/** Expand deterministic routing until a human, Agent, discussion or terminal node owns each branch.
 * @param graph - Validated published definition.
 * @param cursor - Transaction-local instance.
 * @param id - Node to activate.
 * @param input - Declarative routing inputs.
 * @param parents - Predecessor visits whose approved outputs are visible here.
 * @param path - Open split groups and branch ordinals.
 */
export function activate(
  graph: WorkflowDefinition, cursor: WorkflowInstance, id: string, input: Inputs, parents: number[] = [], path: NodeInstance['path'] = [],
): void {
  const node = required(graph.nodes.find(value => value.id === id))
  const routes = graph.routes.filter(route => route.source === id)
  if (workNode(node) || node.kind === 'end') {
    cursor.nodes.push({ nodeId: id, visit: ++cursor.lastVisit, parents, path, status: 'active' })
    return
  }
  if (node.kind === 'split') {
    const group = { id: cursor.groups.length + 1, split: id, join: required(node.pair),
      expected: routes.length, arrivals: [], closed: false }
    cursor.groups.push(group)
    routes.forEach((route, branch) => {
      activate(graph, cursor, route.target, input, parents, [...path, { group: group.id, branch }])
    })
    return
  }
  if (node.kind === 'join') {
    const slot = required(path.at(-1))
    const group = required(cursor.groups.find(value => value.id === slot.group))
    if (group.closed || group.arrivals.some(value => value.branch === slot.branch)) return
    group.arrivals.push({ branch: slot.branch, parents })
    if (group.arrivals.length !== group.expected) return
    group.closed = true
    parents = [...new Set(group.arrivals.toSorted((a, b) => a.branch - b.branch).flatMap(value => value.parents))]
    path = path.slice(0, -1)
  }
  const port = node.kind === 'condition' ? conditionPort(required(node.condition), input) : 'pass'
  const next = required(routes.find(route => route.port === port))
  activate(graph, cursor, next.target, input, parents, path)
}

/** Create a fresh execution cursor without invoking any agents or changing external state.
 * @param graph - Published graph.
 * @param reference - Pinned immutable version.
 * @param input - Input values to evaluate.
 * @param start - Optional compatible entry selected during migration.
 * @param lastVisit - Last assigned visit number before migration.
 * @returns New cursor with its first executable visits.
 */
export function beginWorkflow(
  graph: WorkflowDefinition, reference: WorkflowReference, input: Inputs, start?: string, lastVisit = 0,
): WorkflowInstance {
  const cursor: WorkflowInstance = { template: reference.template, version: reference.version,
    nodes: [], groups: [], reworks: [], lastVisit }
  activate(graph, cursor, start ?? required(graph.nodes.find(node => node.kind === 'start')).id, input)
  return cursor
}

/** Apply a reviewed decision once and activate successors that now have all required parents.
 * @param graph - Published definition.
 * @param cursor - Transaction-local workflow.
 * @param current - Current visit.
 * @param input - Requirement flags.
 * @param action - Selected port, or another attempt at the same node.
 * @returns Newly activated visits.
 */
export function routeDecision(
  graph: WorkflowDefinition, cursor: WorkflowInstance, current: NodeInstance, input: Inputs, action: 'pass' | 'return' | 'retry',
): NodeInstance[] {
  if (current.status !== 'active') return []
  const count = cursor.nodes.length
  current.status = action === 'pass' ? 'approved' : 'returned'
  const route = graph.routes.find(edge => edge.source === current.nodeId && edge.port === action)
  activate(graph, cursor, route?.target ?? current.nodeId, input, [current.visit], current.path)
  return cursor.nodes.slice(count)
}

/** Preview a decision on one live visit without consuming other branches or closing their joins.
 * @param graph - Definition pinned to the requirement.
 * @param item - Requirement projected at this visit.
 * @param action - Proposed pass or return.
 * @returns Nodes activated by the decision, or an empty list while the join waits for other inputs.
 */
export function previewDecision(graph: WorkflowDefinition, item: Requirement, action: 'pass' | 'return'): WorkflowNode[] {
  if (!item.workflow) return []
  const cursor = structuredClone(item.workflow)
  const current = cursor.nodes.find(node => node.visit === item.visit && node.status === 'active')
  if (!current || !graph.routes.some(edge => edge.source === current.nodeId && edge.port === action)) return []
  return routeDecision(graph, cursor, current, routeInputs(item), action)
    .map(visit => required(graph.nodes.find(node => node.id === visit.nodeId)))
}

/** Run a finite owner preview using exactly the same activation and join rules as execution.
 * @param graph - Editor draft.
 * @param input - Simulated decisions. Each named failed node returns once.
 * @param context - Current role choices for drafts or immutable selections for published versions.
 * @param start - Entry selected by the creation preferences for a published version.
 * @returns Executable nodes in activation order, or a validation issue.
 */
export function simulateWorkflow(
  graph: WorkflowDefinition, input: SimulationInput, context?: PromptContext, start?: string,
): SimulationResult {
  const issue = validateGraph(graph, context)
  if (issue) return { steps: [], completed: false, issue }
  const cursor = beginWorkflow(graph, { template: standardWorkflow, version: 1 }, input, start)
  const fail = new Set(input.fail)
  const steps: string[] = []
  for (const node of cursor.nodes) {
    steps.push(node.nodeId)
    const definition = required(graph.nodes.find(value => value.id === node.nodeId))
    if (definition.kind === 'end') return { steps, completed: true }
    if (fail.delete(node.nodeId)) {
      if (!graph.routes.some(route => route.source === node.nodeId && route.port === 'return')) return { steps, completed: false }
      routeDecision(graph, cursor, node, input, 'return')
    } else routeDecision(graph, cursor, node, input, 'pass')
  }
  return { steps, completed: false }
}
