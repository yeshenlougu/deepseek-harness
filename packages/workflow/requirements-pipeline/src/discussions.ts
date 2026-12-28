/** Discussion and execution lifetimes shared with the board. */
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

/** Test whether execution still owns its repositories and capacity.
 * @param run - Opening invocation or a later discussion turn.
 * @returns True during Agent work, including work joined through child Agents.
 */
export function holdsCheckout(run: Run): boolean {
  return run.status === 'running' || run.turnActive === true
}
