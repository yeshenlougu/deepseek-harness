/** Resolve workflow node filenames and select committed results for the detail view. */
import { automaticMilestones } from './milestones.ts'
import type { Requirement, Run, Stage, WorkflowDiagram, WorkflowDiagramNode, WorkflowDocument } from './types.ts'

/** Maximum length of a saved, editable document. */
export const workflowDocumentLimit = 64_000

/** Archived Markdown and the run that owns it. */
export interface ArchivedDocument extends WorkflowDocument {
  stage: Stage
  runId: Run['id']
  markdown: string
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
  if (diagram === undefined) return stage === 'done' ? [] : [{ nodeId: stage, name: '', fileName: defaultNames[stage] }]
  return diagram.nodes.flatMap((node) => {
    if (node.id === 'done') {
      if (stage !== 'done' || !node.roleStages.length) return []
    } else if (stage === 'done' || !node.roleStages.includes(stage)) return []
    return [{ nodeId: node.id, name: node.name, fileName: node.documentName ?? defaultWorkflowDocumentName(node) }]
  })
}

/** Select the latest archived Markdown for each node. Older runs use the final successful result from a past visit.
 * @param item - Requirement whose records are selected.
 * @param runs - The requirement's invocations in reservation order.
 * @param diagram - Current node configuration, used for historical runs without archive metadata.
 * @returns The documents in the order each node first archived a result.
 */
export function archivedDocuments(item: Requirement, runs: readonly Run[], diagram: WorkflowDiagram | undefined): ArchivedDocument[] {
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
    if (run.status !== 'success' || !run.result.trim()) continue
    const archived = run.documents ?? (pastVisits.has(run.id) && run.trigger !== 'chat' ? documentsForStage(diagram, run.stage) : [])
    for (const document of archived) {
      const markdown = run.documentEdits?.find(edit => edit.nodeId === document.nodeId)?.markdown ?? run.result
      documents.set(document.nodeId, { ...document, stage: run.stage, runId: run.id, markdown })
    }
  }
  return [...documents.values()]
}
