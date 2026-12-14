import type { Run, Stage } from './types.ts'

/** Whether a stage supports an interactive discussion. */
export function discussionStage(stage: Stage): stage is 'design' | 'acceptance' {
  return stage === 'design' || stage === 'acceptance'
}

/** Whether the Session originated as an interactive pipeline discussion. */
export function isDiscussion(run: Run): boolean {
  return run.trigger === 'chat' && discussionStage(run.stage)
}

/** Draft lifetime is independent of the result of the opening Agent turn. */
export function openDiscussion(run: Run): boolean {
  return isDiscussion(run) && run.discussionOpen === true
}

/** Whether the recorded invocation's Session may still accept input. */
export function closedSession(run: Run): boolean {
  return isDiscussion(run) ? !openDiscussion(run) : run.status !== 'running'
}
