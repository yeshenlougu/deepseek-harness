/** Stage order, transition rules, and starter role functions. */
import { randomUUID } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ActiveStage, PipelineState, Requirement, RequirementId, Run, RunId, Stage, Trigger } from './types.ts'

/** Display order for the board and dashboard. */
export const stages: readonly Stage[] = ['analysis', 'design', 'development', 'audit', 'acceptance', 'done', 'rework']
/** Stages eligible for automatic execution and advancement. */
export const automatic: readonly ActiveStage[] = ['analysis', 'development', 'rework', 'audit']
const next: Record<ActiveStage, Stage> = { analysis: 'design', design: 'development', development: 'audit', rework: 'audit', audit: 'acceptance', acceptance: 'done' }

/** Expected pipeline and checkout failures. */
export class PipelineError extends HarnessError {
  constructor(readonly reason: 'invalid' | 'missing' | 'running' | 'blocked' | 'criteria' | 'result' | 'checkout' | 'dirty' | 'upstream' | 'scan' | 'storage', message: string, options?: ErrorOptions) {
    super(message, `PIPELINE_${reason.toUpperCase()}`, options)
  }
}

/** Reject commands that do not satisfy a workflow precondition.
 * @param condition - Required condition.
 * @param reason - Recovery category.
 * @param message - Diagnostic for the failed condition.
 */
export function requireCondition(condition: unknown, reason: PipelineError['reason'], message: string): asserts condition {
  if (!condition) throw new PipelineError(reason, message)
}

/** Create the initial profile workflow.
 * @returns Empty board with editable starter bindings.
 */
export function initialState(): PipelineState {
  return {
    version: 1, revision: 0, requirements: [], repositories: [], runs: [],
    roles: {
      analysis: { auto: false, calls: { run: { template: 'technical-analysis', version: 1 } } },
      design: { auto: false, calls: { chat: { template: 'design-chat', version: 1 }, finalize: { template: 'design-finalize', version: 1 } } },
      development: { auto: false, calls: { run: { template: 'development', version: 1 } } },
      rework: { auto: false, calls: { run: { template: 'rework', version: 1 } } },
      audit: { auto: false, calls: { run: { template: 'audit', version: 1 } } },
      acceptance: { auto: false, calls: { chat: { template: 'acceptance-chat', version: 1 }, finalize: { template: 'acceptance-finalize', version: 1 } } },
    },
    templates: ([
      ['technical-analysis', '分析需求的可行性、影响范围、依赖、风险和待确认问题。结合子任务与验收标准说明依据。'],
      ['design-chat', '围绕需求、验收标准和前序讨论回应本轮问题。给出具体方案和待确认决策。'],
      ['design-finalize', '根据讨论定稿设计，说明实现范围、关键决策和验收方法。'],
      ['development', '根据已确认的设计实现需求，并记录修改及逐项验证结果。'],
      ['rework', '根据退回原因修改实现，重新验证受影响的验收标准并记录结果。'],
      ['audit', '对照设计和验收标准检查实现。逐项列出证据、缺陷和审计结论。'],
      ['acceptance-chat', '回应本轮验收反馈，处理确认的问题并记录验证结果。'],
      ['acceptance-finalize', '总结验收证据、已处理的问题和仍需人确认的事项。'],
    ] as const).map(([id, prompt]) => ({ id, versions: [{ version: 1, prompt }] })),
  }
}

/** Resolve an editable requirement.
 * @param state - Current transaction snapshot.
 * @param id - Requirement to resolve.
 * @returns Requirement without an active invocation.
 */
export function editable(state: PipelineState, id: RequirementId): Requirement {
  const item = state.requirements.find(entry => entry.id === id)
  requireCondition(item && item.stage !== 'done', 'missing', 'No editable requirement matches this ID.')
  requireCondition(!state.runs.some(run => run.item === id && run.status === 'running'), 'running', 'The requirement has an active invocation.')
  return item
}

/** Advance after a successful terminal trigger for the current visit.
 * @param state - Current transaction snapshot.
 * @param item - Requirement to advance.
 */
export function advance(state: PipelineState, item: Requirement): void {
  requireCondition(item.stage !== 'done' && !item.block, 'blocked', 'The requirement cannot advance.')
  const run = state.runs.findLast(run => run.item === item.id && run.visit === item.visit)
  const terminal = state.roles[item.stage].calls.finalize ? 'finalize' : 'run'
  requireCondition(run?.trigger === terminal && run.status === 'success', 'result', 'Complete the current stage invocation before confirming.')
  item.stage = next[item.stage]
  item.visit++
}

/** Reserve the repository and pin a prompt before invoking the agent.
 * @param state - Current transaction snapshot.
 * @param item - Requirement to run.
 * @param trigger - Role trigger to invoke.
 * @param input - Input for the invocation.
 * @param retryOf - Previous unsuccessful run whose input and version to reuse.
 * @returns Record to commit and exact prompt text.
 */
export function reserve(
  state: PipelineState, item: Requirement, trigger: Trigger, input: string, retryOf: RunId | null,
): { run: Run; prompt: string } {
  requireCondition(item.stage !== 'done' && !item.block, 'blocked', 'The requirement is blocked.')
  requireCondition(item.tasks.length > 0, 'criteria', 'Add at least one subtask with an acceptance criterion.')
  requireCondition(!state.runs.some(run => run.repo === item.repo && run.status === 'running'), 'running', 'The repository has an active invocation.')
  let binding = state.roles[item.stage].calls[trigger]
  requireCondition(binding, 'invalid', 'This trigger is unavailable in the current stage.')
  if (retryOf) {
    const earlier = state.runs.find(run =>
      run.id === retryOf && run.item === item.id && run.visit === item.visit && run.trigger === trigger,
    )
    requireCondition(earlier && earlier.status !== 'running' && earlier.status !== 'success', 'invalid', 'Only an unsuccessful invocation from this stage visit can be retried.')
    binding = earlier
    input = earlier.input
  }
  const template = state.templates.find(entry => entry.id === binding.template)
  const version = template?.versions.find(entry => entry.version === binding.version)
  requireCondition(version, 'invalid', 'The bound role function version is unavailable.')
  const run: Run = {
    id: randomUUID() as RunId, sessionId: `session-${randomUUID()}`, item: item.id, repo: item.repo, stage: item.stage,
    visit: item.visit, trigger, input, template: binding.template, version: binding.version,
    started: Date.now(), ended: null, status: 'running', outcome: '', result: '', retryOf,
  }
  state.runs.push(run)
  return { run, prompt: version.prompt }
}
