/** Evidence and verdict rules shared by the Host and review panel. */
import type { Criterion, EvidenceKind, Run, Stage, StageResult, WorkflowNode, Verdict } from './types.ts'

/** Normalize incomplete or contradictory evidence without inferring success from prose.
 * @param criteria - Acceptance criteria at reservation.
 * @param report - Terminal submission, if any.
 * @returns Conservative business verdict.
 */
export function verdictFor(criteria: readonly Criterion[], report: StageResult | undefined): Verdict {
  if (!report) return 'unverified'
  if (report.verdict === 'fail' || report.criteria.some(value => value.verdict === 'fail')
    || report.tests.some(test => test.exitCode !== 0)) return 'fail'
  if (report.verdict === 'needs-info' || report.criteria.some(value => value.verdict === 'needs-info')) return 'needs-info'
  if (report.verdict !== 'pass' || !report.summary.trim() || report.criteria.length !== criteria.length) return 'unverified'
  const positions = new Set(report.criteria.map(value => value.index))
  if (positions.size !== criteria.length || !criteria.every((_, index) => positions.has(index + 1))) return 'unverified'
  return report.criteria.every(value => value.verdict === 'pass' && value.evidence.trim()) ? 'pass' : 'unverified'
}

/** Default review mode for a stage. Owner sign-off remains separate from the start trigger.
 * @param stage - Runtime role.
 * @returns Default approval policy.
 */
export function defaultApproval(stage: Stage): 'manual' | 'automatic' {
  return stage === 'design' || stage === 'audit' || stage === 'acceptance' ? 'manual' : 'automatic'
}

/** Resolve an omitted approval setting using the same policy in the inspector and dispatcher.
 * @param node - Workflow node with its role family.
 * @returns Automatic approval only on eligible nodes with a matching policy.
 */
export function approvalPolicy(node: WorkflowNode): 'manual' | 'automatic' {
  if (!node.stage || node.kind === 'human') return 'manual'
  return node.approval ?? defaultApproval(node.stage)
}

/** Check that no criterion changed after the role received the task.
 * @param run - Reviewed invocation.
 * @param criteria - Current criteria.
 * @returns Whether the exact ordered inputs still match.
 */
export function matchingCriteria(run: Run, criteria: readonly Criterion[]): boolean {
  return run.criteria?.length === criteria.length && run.criteria.every((value, index) =>
    value.title === criteria[index]?.title && value.criteria === criteria[index].criteria)
}

/** Check only the evidence requested by this version of the node, including an exact Forge head match.
 * @param run - Invocation and current verification records.
 * @param required - Evidence explicitly requested on the node.
 * @returns Missing, negative or inconclusive evidence types.
 */
export function missingEvidence(run: Run, required: readonly EvidenceKind[]): EvidenceKind[] {
  const repos = run.repositories ?? (run.repo ? [run.repo] : [])
  return required.filter((kind) => {
    if (kind === 'tests') {
      const tests = run.stageResult?.tests
      return !tests?.length || tests.some(test => test.exitCode !== 0 || !test.command.trim() || !test.output.trim())
    }
    return !repos.length || repos.some((repo) => {
      const evidence = run.delivery?.find(entry => entry.repo === repo)
      if (!evidence || evidence.stale || !evidence.after) return true
      if (evidence.changes.length) return true
      if (kind === 'commit') return evidence.before === evidence.after
      const request = evidence.forge
      if (!request || request.head !== evidence.after || request.draft || (request.state !== 'merged' && request.state !== 'open')) return true
      if (kind === 'pull-request') return false
      return request.checks !== 'success' || !request.jobs.length || request.jobs.some(check => check.state !== 'success')
    })
  })
}
