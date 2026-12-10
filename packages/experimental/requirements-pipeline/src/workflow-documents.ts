/** Resolve workflow node filenames and select committed results for the detail view. */
import type { ActiveStage, Requirement, Run, WorkflowDiagram, WorkflowDocument } from './types.ts'

const defaultNames: Record<ActiveStage, string> = {
  analysis: 'analysis.md', design: 'design.md', development: 'implementation.md',
  audit: 'audit.md', acceptance: 'review.md', rework: 'rework.md',
}

/** Resolve document metadata for a stage using the node bindings saved in Settings.
 * @param diagram - Saved diagram, or undefined for the built-in nodes.
 * @param stage - Stage whose terminal result is being archived.
 * @returns Metadata for each bound node, with a default filename when the node omits one.
 */
export function documentsForStage(diagram: WorkflowDiagram | undefined, stage: ActiveStage): WorkflowDocument[] {
  if (diagram === undefined) return [{ nodeId: stage, name: '', fileName: defaultNames[stage] }]
  return diagram.nodes.flatMap(({ id, name, roleStages, documentName }) => roleStages.includes(stage)
    ? [{ nodeId: id, name, fileName: documentName ?? defaultNames[roleStages[0] ?? stage] }]
    : [])
}

/** Select the latest archived Markdown for each node. Older runs use the final successful result from a past visit.
 * @param item - Requirement whose records are selected.
 * @param runs - The requirement's invocations in reservation order.
 * @param diagram - Current node configuration, used for historical runs without archive metadata.
 * @returns The documents in the order each node first archived a result.
 */
export function archivedDocuments(item: Requirement, runs: readonly Run[], diagram: WorkflowDiagram | undefined):
(WorkflowDocument & { stage: ActiveStage; markdown: string })[] {
  const pastVisits = new Set<string>()
  let nextStage = item.stage
  let nextVisit = item.visit
  for (const run of runs.toReversed()) {
    if (run.visit >= nextVisit) continue
    if (run.stage !== nextStage) pastVisits.add(run.id)
    nextStage = run.stage
    nextVisit = run.visit
  }
  const documents = new Map<string, WorkflowDocument & { stage: ActiveStage; markdown: string }>()
  for (const run of runs) {
    if (run.status !== 'success' || !run.result.trim()) continue
    const archived = run.documents ?? (pastVisits.has(run.id) && run.trigger !== 'chat' ? documentsForStage(diagram, run.stage) : [])
    for (const document of archived) documents.set(document.nodeId, { ...document, stage: run.stage, markdown: run.result })
  }
  return [...documents.values()]
}
