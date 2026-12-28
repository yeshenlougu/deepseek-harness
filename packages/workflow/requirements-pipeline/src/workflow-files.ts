/** Shared constraints and archive coordinates for versioned workflow nodes. */
import type { Stage, WorkflowDocument, WorkflowNode } from './types.ts'

/** Limits on workflow graphs, document names and canvas positions. */
export const workflowLimits = {
  maxNodes: 50, maxRoutes: 100, maxIdLength: 80, maxNameLength: 100, maxDocumentNameLength: 120, maxCoordinate: 100_000,
} as const

/** Default deliverables for starter roles and imported milestones. */
export const defaultNames: Record<Stage, string> = {
  analysis: 'analysis.md', design: 'design.md', development: 'implementation.md',
  audit: 'audit.md', acceptance: 'review.md', rework: 'rework.md', done: 'completion.md',
}

/** Check that a document can be downloaded with a portable Markdown filename.
 * @param name - Saved filename, including its extension.
 * @returns Whether the name is a single supported Markdown filename.
 */
export function isWorkflowDocumentName(name: string): boolean {
  return name.length <= workflowLimits.maxDocumentNameLength && name === name.trim()
    && /^[\p{L}\p{N}_-][\p{L}\p{M}\p{N}_. -]*\.md$/iu.test(name)
    && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./iu.test(name)
}

/** Resolve shorthand filenames and explicit output identities into the exact archive list.
 * @param node - Executable node or a terminal node with a completion role.
 * @returns Document IDs, labels and filenames to pin at dispatch.
 */
export function nodeDocuments(node: WorkflowNode): WorkflowDocument[] {
  return (node.documents ?? []).map((entry, index) => {
    if (typeof entry !== 'string') return { ...entry }
    return { nodeId: index === 0 ? node.id : `${node.id}-${index + 1}`, name: node.name, fileName: entry }
  })
}
