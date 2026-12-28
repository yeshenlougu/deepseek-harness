/** Resolve node filenames and select committed archive references for the detail view. */
import type { Requirement, RevisionId, Run, Stage, WorkflowDocument } from './types.ts'

/** Maximum length of a saved, editable document. */
export const workflowDocumentLimit = 64_000

/** Archived Markdown and the run that owns it. */
export interface ArchivedDocument extends WorkflowDocument {
  stage: Stage
  runId: Run['id']
  revision?: RevisionId | undefined
}

/** Select the latest archive reference for each node.
 * @param item - Requirement whose records are selected.
 * @param runs - The requirement's invocations in reservation order.
 * @param activeOnly - Restrict context to earlier visits on the current path after a rollback.
 * @returns The documents in the order each node first archived a result.
 */
export function archivedDocuments(
  item: Requirement, runs: readonly Run[], activeOnly = false,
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
  const documents = new Map<string, ArchivedDocument>()
  for (const run of runs) {
    if (run.status !== 'success') continue
    if (cursor && activeOnly) {
      const node = visits.get(run.visit)
      if (!parents.has(run.visit) || node?.status === 'invalidated' || (node?.runId && node.runId !== run.id)) continue
    }
    for (const document of run.documents ?? []) {
      const revision = run.revisions?.findLast(value => value.nodeId === document.nodeId)?.id
      documents.set(document.nodeId, { ...document, stage: run.stage, runId: run.id, ...(revision ? { revision } : {}) })
    }
  }
  return [...documents.values()]
}
