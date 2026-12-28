/** Resolve node filenames and select committed archive references for the detail view. */
import { nodeFor, standardWorkflow } from './graph.ts'
import { activeStagePath, automaticMilestones } from './milestones.ts'
import type { PipelineState, Requirement, RevisionId, Run, Stage, WorkflowDiagram, WorkflowDiagramNode, WorkflowDocument } from './types.ts'

/** Maximum length of a saved, editable document. */
export const workflowDocumentLimit = 64_000

/** Archived Markdown and the run that owns it. */
export interface ArchivedDocument extends WorkflowDocument {
  stage: Stage
  runId: Run['id']
  revision?: RevisionId | undefined
}

const defaultNames: Record<Stage, string> = {
  analysis: 'analysis.md', design: 'design.md', development: 'implementation.md',
  audit: 'audit.md', acceptance: 'review.md', rework: 'rework.md', done: 'completion.md',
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

/** Resolve document metadata for a stage using the node bindings saved in Settings.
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

/** Select the latest archive reference for each node, including legacy runs that lack recorded document metadata.
 * @param item - Requirement whose records are selected.
 * @param runs - The requirement's invocations in reservation order.
 * @param diagram - Current node configuration, used for historical runs without archive metadata.
 * @param activeOnly - Restrict context to earlier visits on the current path after a rollback.
 * @returns The documents in the order each node first archived a result.
 */
export function archivedDocuments(
  item: Requirement, runs: readonly Run[], diagram: WorkflowDiagram | undefined, activeOnly = false,
): ArchivedDocument[] {
  const cursor = item.workflow
  const parents = new Set<number>()
  const visits = new Map(cursor?.nodes.map(node => [node.visit, node]))
  if (cursor && activeOnly) {
    for (const parent of visits.get(item.visit)?.parents ?? []) parents.add(parent)
    for (const visit of parents) {
      for (const parent of visits.get(visit)?.parents ?? []) parents.add(parent)
    }
  }
  const path = !cursor && activeOnly && item.transitions?.some(transition => transition.rollback) ? activeStagePath(item) : undefined
  const pastVisits = new Set<string>()
  let nextStage = item.stage
  let nextVisit = item.visit
  for (const run of runs.toReversed()) {
    if (run.visit >= nextVisit) continue
    if (run.stage !== nextStage) pastVisits.add(run.id)
    nextStage = run.stage
    nextVisit = run.visit
  }
  const documents = new Map<string, ArchivedDocument>()
  for (const run of runs) {
    if (run.status !== 'success') continue
    if (cursor && activeOnly) {
      const node = visits.get(run.visit)
      if (!parents.has(run.visit) || node?.status === 'invalidated' || (node?.runId && node.runId !== run.id)) continue
    }
    if (path && !path.some(entry => entry.stage === run.stage && run.visit >= entry.visit
      && run.visit < (item.transitions?.find(next => next.visit > entry.visit)?.visit ?? item.visit))) continue
    const archived = run.documents ?? (pastVisits.has(run.id) && run.trigger !== 'chat' ? documentsForStage(diagram, run.stage) : [])
    for (const document of archived) {
      const revision = run.revisions?.findLast(value => value.nodeId === document.nodeId)?.id
      documents.set(document.nodeId, { ...document, stage: run.stage, runId: run.id, ...(revision ? { revision } : {}) })
    }
  }
  return [...documents.values()]
}

/** Resolve the immutable document list for a published visit, retaining legacy archive names.
 * @param state - Profile containing the workflow and legacy archive overrides.
 * @param item - Requirement at dispatch.
 * @returns Each expected document with unique archive coordinates.
 */
export function documentsForVisit(state: PipelineState, item: Requirement): WorkflowDocument[] {
  if (!item.workflow || (item.workflow.template === standardWorkflow && item.workflow.version === 1)) {
    return documentsForStage(state.workflowDiagram, item.stage)
  }
  const node = nodeFor(state, item)
  if (!node) return []
  return (node.documents ?? []).map((fileName, index) => ({
    nodeId: index === 0 ? node.id : `${node.id}-${index + 1}`, name: node.name, fileName,
  }))
}
