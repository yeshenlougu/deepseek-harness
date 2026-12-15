import type { Run, Stage } from './types.ts'

/** Whether a stage supports an interactive discussion.
 * @param stage - Current requirement stage.
 * @returns Whether the stage is design or acceptance.
 */
export function discussionStage(stage: Stage): stage is 'design' | 'acceptance' {
  return stage === 'design' || stage === 'acceptance'
}

/** Whether the Session originated as an interactive pipeline discussion.
 * @param run - Recorded invocation.
 * @returns Whether the invocation opened a discussion Session.
 */
export function isDiscussion(run: Run): boolean {
  return run.trigger === 'chat' && discussionStage(run.stage)
}

/** Draft lifetime is independent of the result of the opening Agent turn.
 * @param run - Recorded invocation.
 * @returns Whether its discussion still accepts user input and draft edits.
 */
export function openDiscussion(run: Run): boolean {
  return isDiscussion(run) && run.discussionOpen === true
}

/** Closed pipeline Sessions remain available for reading.
 * @param run - Recorded invocation.
 * @returns Whether the Session refuses further input.
 */
export function closedSession(run: Run): boolean {
  return isDiscussion(run) ? !openDiscussion(run) : run.status !== 'running'
}
