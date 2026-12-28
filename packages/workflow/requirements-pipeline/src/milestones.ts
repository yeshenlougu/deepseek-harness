/** Stage routes and profile settings shared by the Host workflow and Client. */
import { holdsCheckout } from './discussions.ts'
import type { ActiveStage, PipelineConcurrency, PipelineDefaults, Requirement, Run, Stage, StageTransition } from './types.ts'

/** The primary path, with rework branching back into audit. */
export const primaryMilestones = ['analysis', 'design', 'development', 'audit', 'acceptance', 'done'] as const

/** Destination after confirming a stage. */
export const advanceMilestones: Readonly<Record<ActiveStage, Stage>> = {
  analysis: 'design', design: 'development', development: 'audit', rework: 'audit', audit: 'acceptance', acceptance: 'done',
}

/** Destination when returning an unblocked stage for changes. */
export const returnMilestones: Readonly<Partial<Record<ActiveStage, Stage>>> = { audit: 'rework', acceptance: 'rework' }

/** Runtime milestones that support board and scheduled automation. */
export const automaticMilestones = [...primaryMilestones, 'rework'] as const

/** Milestones whose node settings allow automatic runs by default. */
export const defaultAutomaticMilestones = ['analysis', 'development', 'audit', 'rework'] as const

/** New requirement settings when the profile has no saved override. */
export const defaultPipelineDefaults: Readonly<PipelineDefaults> = { analysis: true, design: 'interactive', audit: true }

/** Scheduling limits when the profile has no saved override. */
export const defaultPipelineConcurrency: Readonly<PipelineConcurrency> = {
  global: 10, analysis: 2, design: 2, development: 1, rework: 1, audit: 2,
}

/** Maximum supported value for an adjustable concurrency limit. */
export const maxPipelineConcurrency = 50

/** Validate the profile's capacity allocation without worktree isolation.
 * @param value - Limits to validate.
 * @returns Whether each limit is in range, development and rework are fixed, and the role limits fit the global limit.
 */
export function isValidPipelineConcurrency(value: PipelineConcurrency): boolean {
  const roleLimits = [value.analysis, value.design, value.development, value.rework, value.audit]
  return value.development === 1 && value.rework === 1
    && [value.global, ...roleLimits].every(limit => Number.isInteger(limit) && limit >= 1 && limit <= maxPipelineConcurrency)
    && roleLimits.reduce((sum, limit) => sum + limit, 0) <= value.global
}

/** Decide whether repository associations can still be edited.
 * @param item - Requirement at its current stage.
 * @param runs - Invocations belonging to this requirement.
 * @returns Whether no repository-backed work has locked the associations.
 */
export function canEditRepositories(item: Requirement, runs: readonly Run[]): boolean {
  if (item.stage === 'done' || runs.some(holdsCheckout) || (runs.length && item.analysis?.status === 'queued')) return false
  return runs.every(run => run.repo === null && (run.initialAnalysis || (run.stage === 'design' && run.trigger === 'chat')))
}

const priorMilestone: Readonly<Partial<Record<Stage, Stage>>> = {
  design: 'analysis', development: 'design', audit: 'development', acceptance: 'audit', done: 'acceptance', rework: 'audit',
}

/** Replay the active path while preserving superseded visits in the recorded timeline.
 * @param item - Requirement with its recorded stage transitions.
 * @returns Active visits in order, ending at the current stage.
 */
export function activeStagePath(item: Requirement): StageTransition[] {
  const path: StageTransition[] = []
  for (const transition of item.transitions ?? []) {
    if (transition.rollback) {
      const previous = path.findLastIndex(entry => entry.stage === transition.stage)
      if (previous === -1) path.length = 0
      else path.length = previous
    }
    path.push(transition)
  }
  if (path.at(-1)?.stage !== item.stage) path.push({ stage: item.stage, visit: item.visit })
  return path
}

/** Select the previous active milestone, with a fallback for pre-history requirements.
 * @param item - Requirement to roll back.
 * @returns The previous milestone, or undefined when there is none.
 */
export function rollbackDestination(item: Requirement): Stage | undefined {
  const previous = activeStagePath(item).at(-2)?.stage
  if (previous !== undefined || item.transitions?.length || item.visit === 1 || (item.stage === 'design' && item.flow?.analysis === false)) return previous
  return priorMilestone[item.stage]
}
