/** Decode pre-v3 milestone settings without executing their simulation routes. */
import { starterWorkflows, standardWorkflow } from './graph.ts'
import { automaticMilestones, defaultAutomaticMilestones, primaryMilestones } from './milestones.ts'
import type { ActiveStage, Stage, WorkflowDiagram, WorkflowDiagramNode, WorkflowDiagramRoute, WorkflowDocument } from './types.ts'
import { defaultNames, isWorkflowDocumentName, workflowLimits } from './workflow-files.ts'

/** Validation failure and the milestone to focus when one can be identified. */
export interface WorkflowDiagramIssue {
  reason: 'nodes' | 'routes' | 'nodeId' | 'nodeName' | 'documentName' | 'roleStages' | 'position' | 'endpoints' | 'route' | 'duplicateRoute' | 'passCycle' | 'missingPass'
  nodeId?: string
}

/** Resolve the filename shown and used when no override is saved.
 * @param node - Node identity and ordered role bindings.
 * @returns The completion filename, the first role's filename, or a filename for an unbound node.
 */
export function defaultWorkflowDocumentName(node: Pick<WorkflowDiagramNode, 'id' | 'roleStages'>): string {
  if (node.id === 'done') return defaultNames.done
  const stage = node.roleStages[0] ?? automaticMilestones.find(stage => stage === node.id)
  return stage === undefined ? 'result.md' : defaultNames[stage]
}

/** Resolve document metadata for a stage using the old milestone bindings.
 * @param diagram - Saved diagram, or undefined for the built-in nodes.
 * @param stage - Stage whose terminal result is being archived, including a completion run.
 * @returns Metadata for each bound node. The Done node archives its own completion run.
 */
export function documentsForStage(diagram: WorkflowDiagram | undefined, stage: Stage): WorkflowDocument[] {
  const documents = diagram?.nodes.flatMap((node) => {
    if (node.id === 'done') {
      if (stage !== 'done' || !node.roleStages.length) return []
    } else if (stage === 'done' || !node.roleStages.includes(stage)) return []
    return [{ nodeId: node.id, name: node.name, fileName: node.documentName ?? defaultWorkflowDocumentName(node) }]
  }) ?? []
  if (documents.length || stage === 'done') return documents
  return [{ nodeId: stage, name: '', fileName: defaultNames[stage] }]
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
  const standard = starterWorkflows().find(workflow => workflow.id === standardWorkflow)
  for (const { source, target, port } of standard?.versions[0]?.definition.routes ?? []) {
    if (source !== 'start' && (port === 'pass' || port === 'return')) routes.push({ source, target, outcome: port })
  }
  return { nodes, start: 'analysis', end: 'done', routes }
}

function isCoordinate(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value) <= workflowLimits.maxCoordinate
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
  if (nodes.length < 2 || nodes.length > workflowLimits.maxNodes) return { reason: 'nodes' }
  if (routes.length > workflowLimits.maxRoutes) return { reason: 'routes' }

  const ids = new Set<string>()
  for (const { id, name, roleStages, x, y, documentName } of nodes) {
    if (id.length > workflowLimits.maxIdLength || !/^[\w-]+$/u.test(id) || ids.has(id)) return { reason: 'nodeId', nodeId: id }
    if (name.length > workflowLimits.maxNameLength || !name.trim()) return { reason: 'nodeName', nodeId: id }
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
