/** Evidence and verdict rules shared by the Host and review panel. */
import type { Criterion, Run, Stage, StageResult, Verdict } from './types.ts'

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

/** Check that no criterion changed after the role received the task.
 * @param run - Reviewed invocation.
 * @param criteria - Current criteria.
 * @returns Whether the exact ordered inputs still match.
 */
export function matchingCriteria(run: Run, criteria: readonly Criterion[]): boolean {
  return run.criteria?.length === criteria.length && run.criteria.every((value, index) =>
    value.title === criteria[index]?.title && value.criteria === criteria[index]?.criteria)
}
