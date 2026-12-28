/** Starter layout, node automation policy, and graph validation shared by the editor and Host. */
import { advanceMilestones, automaticMilestones, defaultAutomaticMilestones, primaryMilestones, returnMilestones } from './milestones.ts'
import type { ActiveStage, PipelineState, Requirement, Stage, WorkflowDiagram, WorkflowDiagramNode, WorkflowDiagramRoute } from './types.ts'

export type { WorkflowDiagram, WorkflowDiagramNode, WorkflowDiagramRoute } from './types.ts'

/** Limits on saved diagrams and editable canvas values. */
export const workflowDiagramLimits = {
  maxNodes: 50, maxRoutes: 100, maxIdLength: 80, maxNameLength: 100, maxDocumentNameLength: 120, maxCoordinate: 100_000,
} as const

/** Validation failure and the milestone to focus when one can be identified. */
export interface WorkflowDiagramIssue {
  reason: 'nodes' | 'routes' | 'nodeId' | 'nodeName' | 'documentName' | 'roleStages' | 'position' | 'endpoints' | 'route' | 'duplicateRoute' | 'passCycle' | 'missingPass'
  nodeId?: string
}

/** Check that a document can be downloaded with a portable Markdown filename.
 * @param name - Saved filename, including its extension.
 * @returns Whether the name is a single supported Markdown filename.
 */
export function isWorkflowDocumentName(name: string): boolean {
  return name.length <= workflowDiagramLimits.maxDocumentNameLength && name === name.trim()
    && /^[\p{L}\p{N}_-][\p{L}\p{M}\p{N}_. -]*\.md$/iu.test(name)
    && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./iu.test(name)
}

/** Resolve the automation switch for one node.
 * @param node - Node being displayed or applied.
 * @returns Its explicit setting, or the default for its ID.
 */
export function nodeAutomationEnabled(node: Pick<WorkflowDiagramNode, 'id' | 'automatic'>): boolean {
  return node.automatic ?? defaultAutomaticMilestones.some(stage => stage === node.id)
}

/** Read the saved permission to start automatic work for a runtime stage.
 * @param diagram - Saved diagram. Absent diagrams and nodes without a setting use the built-in policy.
 * @param stage - Runtime stage to check.
 * @returns Whether automatic runs are allowed independently of the board and its schedules.
 */
export function allowsStageAutomation(diagram: WorkflowDiagram | undefined, stage: Stage): boolean {
  const node = diagram?.nodes.find(node => node.id === stage)
  if (node?.automatic !== undefined) return node.automatic
  if (stage !== 'done' && diagram?.nodes.some(node => node.automatic === true && node.roleStages.includes(stage)
    && !automaticMilestones.some(id => id === node.id))) return true
  return nodeAutomationEnabled({ id: stage })
}

/** Resolve the role used for a milestone invocation.
 * @param diagram - Saved diagram. A completed milestone needs a binding to run.
 * @param stage - Requirement stage.
 * @returns The stage role, or the first bound role for the completed milestone.
 */
export function milestoneRole(diagram: WorkflowDiagram | undefined, stage: Stage): ActiveStage | undefined {
  if (stage !== 'done') return stage
  return diagram?.nodes.find(node => node.id === 'done')?.roleStages[0]
}

/** Check whether the dispatcher may start a first analysis without an explicit run or retry.
 * @param state - Saved node and drain settings.
 * @param item - Requirement with a prepared analysis plan.
 * @returns Whether the node, drain state, and requirement permit an automatic claim.
 */
export function allowsAutomaticInitialAnalysis(
  state: Pick<PipelineState, 'workflowDiagram' | 'drainedStages' | 'paused' | 'stageAutomation'>,
  item: Pick<Requirement, 'autoExcluded' | 'manualResume' | 'registered'>,
): boolean {
  return !state.paused && !item.registered && state.stageAutomation?.includes('analysis') === true
    && allowsStageAutomation(state.workflowDiagram, 'analysis') && !state.drainedStages?.includes('analysis') && !item.autoExcluded && !item.manualResume
}

/** Create an editable starter layout from the production milestones and routes.
 * @returns A fresh draft with blank names for the Client to localize before saving.
 */
export function initialWorkflowDiagram(): WorkflowDiagram {
  const stages: readonly Stage[] = [...primaryMilestones, 'rework']
  const nodes: WorkflowDiagramNode[] = stages.map((stage, index) => ({
    id: stage, name: '', roleStages: stage === 'done' ? [] : [stage],
    x: stage === 'rework' ? 705 : index * 203, y: stage === 'rework' ? 243 : 34,
  }))
  const routes: WorkflowDiagramRoute[] = []
  for (const source of stages) {
    if (source === 'done') continue
    routes.push({ source, target: advanceMilestones[source], outcome: 'pass' })
    const target = returnMilestones[source]
    if (target !== undefined) routes.push({ source, target, outcome: 'return' })
  }
  return { nodes, start: 'analysis', end: 'done', routes }
}

function isCoordinate(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value) <= workflowDiagramLimits.maxCoordinate
}

function passCycle(nodes: Set<string>, passes: Map<string, string>): string | undefined {
  const checked = new Set<string>()
  for (const node of nodes) {
    const path = new Set<string>()
    for (let current: string | undefined = node; current !== undefined && !checked.has(current); current = passes.get(current)) {
      if (path.has(current)) return current
      path.add(current)
    }
    for (const step of path) checked.add(step)
  }
}

/** Check a diagram's bounds, milestone references and routing rules.
 * @param diagram - Draft to check. The Host decodes untyped inputs before calling this helper.
 * @returns The first issue, or undefined when the draft can be saved. Pass routes are acyclic, and every
 * milestone reachable by either outcome can reach the terminal milestone by following pass routes.
 */
export function validateWorkflowDiagram(diagram: WorkflowDiagram): WorkflowDiagramIssue | undefined {
  const { nodes, start, end, routes } = diagram
  if (nodes.length < 2 || nodes.length > workflowDiagramLimits.maxNodes) return { reason: 'nodes' }
  if (routes.length > workflowDiagramLimits.maxRoutes) return { reason: 'routes' }

  const ids = new Set<string>()
  for (const { id, name, roleStages, x, y, documentName } of nodes) {
    if (id.length > workflowDiagramLimits.maxIdLength || !/^[\w-]+$/u.test(id) || ids.has(id)) return { reason: 'nodeId', nodeId: id }
    if (name.length > workflowDiagramLimits.maxNameLength || !name.trim()) return { reason: 'nodeName', nodeId: id }
    if (documentName !== undefined && !isWorkflowDocumentName(documentName)) return { reason: 'documentName', nodeId: id }
    if (new Set<ActiveStage>(roleStages).size !== roleStages.length) return { reason: 'roleStages', nodeId: id }
    if (!isCoordinate(x) || !isCoordinate(y)) return { reason: 'position', nodeId: id }
    ids.add(id)
  }
  if (start === end || !ids.has(start) || !ids.has(end)) return { reason: 'endpoints' }

  const passes = new Map<string, string>()
  const returns = new Map<string, string>()
  for (const { source, target, outcome } of routes) {
    if (source === target || source === end || !ids.has(source) || !ids.has(target)) return { reason: 'route', nodeId: source }
    const destinations = outcome === 'pass' ? passes : returns
    if (destinations.has(source)) return { reason: 'duplicateRoute', nodeId: source }
    destinations.set(source, target)
  }

  const cycle = passCycle(ids, passes)
  if (cycle !== undefined) return { reason: 'passCycle', nodeId: cycle }

  const reachable = new Set([start])
  for (const node of reachable) {
    if (node === end) continue
    const pass = passes.get(node)
    if (pass === undefined) return { reason: 'missingPass', nodeId: node }
    reachable.add(pass)
    const returned = returns.get(node)
    if (returned !== undefined) reachable.add(returned)
  }
}

/** Determine whether any enabled or currently pinned version uses automatic starts in this lane.
 * @param state - Board, templates and running requirements.
 * @param stage - Role lane controlled by a switch.
 * @returns Whether the switch can affect the current profile.
 */
export function configurableStage(state: PipelineState, stage: Stage): boolean {
  if (allowsStageAutomation(state.workflowDiagram, stage)) return true
  return state.workflows?.some(template => template.versions.some((version) => {
    if (template.id === 'standard' && version.version === 1) return false
    if (template.disabled && !state.requirements.some(item =>
      item.workflow?.template === template.id && item.workflow.version === version.version)) return false
    return version.definition.nodes.some(node => node.stage === stage && node.automatic)
  })) === true
}
