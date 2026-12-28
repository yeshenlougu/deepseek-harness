/** Committed pipeline activity, cursor pagination and lightweight board projections. */
import { isDeepStrictEqual } from 'node:util'
import { holdsCheckout, openDiscussion } from './discussions.ts'
import { requireCondition } from './errors.ts'
import { boardState } from './workflow.ts'
import type { InvocationHistory, PipelineEvent, PipelineHistory, PipelineState, PipelineStatistics, RequirementId, Run, RunId } from './types.ts'

/** Capture the actor and affected identity in the same revision as the owner's mutation.
 * @param before - Previous committed state.
 * @param state - New profile draft after its revision increment.
 * @param operation - Owning command or Host lifecycle action.
 */
export function recordOperation(before: PipelineState, state: PipelineState, operation: string): void {
  const at = Date.now()
  const actor = operation === 'dispatchAutomatic' ? 'automatic' : 'owner'
  const event: PipelineEvent = { revision: state.revision, at, actor, operation }
  const lifecycle = ['complete', 'checkoutBaseline', 'workspaceReady', 'releaseTurn', 'claimTurn', 'load']
  if (lifecycle.includes(operation)) event.actor = 'host'
  const previous = new Map(before.runs.map(value => [value.id, value]))
  const changed = new Map<RequirementId, Run>()
  for (const run of state.runs) {
    const prior = previous.get(run.id)
    if (!prior || prior.status !== run.status || prior.reviewId !== run.reviewId || prior.approval !== run.approval
      || prior.turnActive !== run.turnActive || prior.discussionOpen !== run.discussionOpen
      || prior.revisions?.length !== run.revisions?.length || prior.baseline?.length !== run.baseline?.length
      || prior.turnIssue !== run.turnIssue || !isDeepStrictEqual(prior.drafts, run.drafts)) changed.set(run.item, run)
  }
  const items = new Map(before.requirements.map(item => [item.id, item]))
  const events = state.events ??= []
  const count = events.length
  for (const item of state.requirements) {
    const prior = items.get(item.id)
    items.delete(item.id)
    const run = changed.get(item.id)
    if (!run && prior && isDeepStrictEqual(item, prior)) continue
    const entry = { ...event, item: item.id, visit: run?.visit ?? item.visit }
    if (run) {
      entry.runId = run.id
      entry.result = run.stageResult?.verdict ?? run.status
      const decision = run.decisions?.at(-1)
      if (decision && previous.get(run.id)?.decisions?.length !== run.decisions?.length) {
        entry.actor = decision.actor
        entry.reason = decision.reason
        entry.result = decision.action
      }
    }
    if (prior?.block !== item.block && item.block) entry.reason = item.block
    if (item.visit !== prior?.visit && item.transitions?.at(-1)?.reason) entry.reason = item.transitions.at(-1)?.reason
    events.push(entry)
  }
  for (const id of items.keys()) events.push({ ...event, item: id })
  if (events.length === count) events.push(event)
}

/** Read the next page by immutable event sequence, preserving batch rows with identical revisions.
 * @param state - Committed activity.
 * @param id - Requirement filter or null for the entire profile.
 * @param before - Exclusive sequence or null for the latest page.
 * @param limit - Requested page size.
 * @returns Most recent matching entries and an optional continuation.
 */
export function activityPage(state: PipelineState, id: RequirementId | null, before: number | null, limit: number): PipelineHistory {
  const source = state.events ?? []
  requireCondition(Number.isSafeInteger(limit) && limit > 0 && limit <= 100 && (before === null
    || (Number.isSafeInteger(before) && before > 0 && before <= source.length)), 'invalid', 'Select a valid history page.')
  let cursor = before ?? source.length
  const events: PipelineEvent[] = []
  while (cursor > 0) {
    const entry = source[cursor - 1]
    if (entry && (!id || entry.item === id)) {
      if (events.length === limit) break
      events.push(entry)
    }
    cursor--
  }
  return { events: structuredClone(events), next: cursor || null }
}

/** Read complete invocation records outside the lightweight board stream.
 * @param state - Committed profile.
 * @param id - Requirement filter or null.
 * @param before - Last run of a previous page or null.
 * @param limit - Number of complete records to return.
 * @returns A detached page in reverse reservation order.
 */
export function runPage(state: PipelineState, id: RequirementId | null, before: RunId | null, limit: number): InvocationHistory {
  const end = before === null ? state.runs.length : state.runs.findIndex(run => run.id === before && (!id || id === run.item))
  requireCondition(end >= 0 && Number.isSafeInteger(limit) && limit > 0 && limit <= 50, 'invalid', 'Refresh the invocation history.')
  const runs: Run[] = []
  for (let i = end - 1; i >= 0; i--) {
    const run = state.runs[i]
    if (!run || (id && run.item !== id)) continue
    if (runs.length === limit) return { runs: structuredClone(runs), next: runs.at(-1)?.id ?? null }
    runs.push(run)
  }
  return { runs: structuredClone(runs), next: null }
}

function statistics(state: PipelineState): PipelineStatistics {
  const result: PipelineStatistics = { active: 0, pending: 0, blocked: 0, failed: 0, returned: 0, waived: 0,
    completed: 0, totalRuns: state.runs.length, averageMs: 0 }
  let elapsed = 0
  let settled = 0
  for (const item of state.requirements) {
    if (item.block) result.blocked++
    if (item.stage === 'done') result.completed++
    const reasons = item.branches?.map(entry => entry.waiting) ?? [item.waiting]
    result.pending += reasons.filter(value => value === 'review').length
    result.failed += reasons.filter(value => value === 'failed').length
  }
  for (const run of state.runs) {
    if (holdsCheckout(run)) result.active++
    if (run.ended !== null) {
      elapsed += Math.max(0, run.ended - run.started)
      settled++
    }
    for (const decision of run.decisions ?? []) {
      if (decision.action === 'return') result.returned++
      if (decision.action === 'waive') result.waived++
    }
  }
  result.averageMs = settled ? Math.round(elapsed / settled) : 0
  return result
}

/** Remove large settled bodies, detailed evidence and events from recurring board messages.
 * @param state - Immutable committed state.
 * @returns Detached board including summary metadata and open draft bodies.
 */
export function compactBoard(state: PipelineState): PipelineState {
  const board = boardState(state)
  const stats = statistics(board)
  const { events: _events, ...summary } = board
  const runs = board.runs.map((run): Run => {
    const { result: _result, input: _input, documentEdits: _edits, criteria: _criteria, inputs: _inputs, delivery,
      stageResult, drafts, revisions, ...record } = run
    const compact: Run = { ...record, input: '', result: '', compact: true }
    if (stageResult) compact.stageResult = { verdict: stageResult.verdict, summary: '', criteria: [], tests: [] }
    if (openDiscussion(run) && drafts) compact.drafts = drafts
    if (drafts?.length && !openDiscussion(run)) compact.drafts = drafts.map(entry => ({ nodeId: entry.nodeId, markdown: '' }))
    if (delivery) compact.delivery = delivery.map(({ repo, at, before, after, branch, stale, truncated }) =>
      ({ repo, at, before, after, branch, stale, truncated, files: [], changes: [] }))
    if (revisions) {
      const latest = new Map(revisions.map(value => [value.nodeId, value]))
      compact.revisions = [...latest.values()]
    }
    return compact
  })
  return structuredClone({ ...summary, statistics: stats, runs })
}
