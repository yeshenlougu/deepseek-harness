/** Run a pinned role prompt through the Host's normal agent composition. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-loop'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { checkoutRoot } from './git.ts'
import type { Repository, Requirement, Run } from './types.ts'
import { requireCondition } from './workflow.ts'

const promptId = (run: Run): MessageId => (`pipeline-${run.id}` as MessageId)

/** Submit an identified prompt to an owned agent and collect the settlement of the turn that received it.
 * @param ctx - Plugin owner providing the agent composition.
 * @param repository - Primary checkout at reservation time, or null for repository-free analysis.
 * @param item - Requirement snapshot at dispatch.
 * @param run - Persisted invocation identity.
 * @param prompt - Exact bound prompt text.
 * @param history - Previous invocations of the requirement.
 * @param signal - Plugin lifetime cancellation.
 * @param prepared - Verified analysis cwd and readiness commit. When absent, resolve the primary checkout.
 * @returns Terminal invocation fields.
 */
export async function executeRole(
  ctx: Context, repository: Repository | null, item: Requirement, run: Run, prompt: string, history: Run[], signal: AbortSignal,
  prepared?: { cwd: string; ready: () => Promise<void> },
): Promise<Pick<Run, 'status' | 'outcome' | 'result'>> {
  let cwd = prepared?.cwd
  if (cwd === undefined) {
    requireCondition(repository, 'repositoryRequired', 'Select a primary repository before running this requirement.')
    cwd = await checkoutRoot(repository.path, signal)
  }
  const sessionId = run.sessionId as SessionId
  const stored = run.initialAnalysis && run.retryOf !== null
    ? await ctx.get('sessionPersistence')?.stat(sessionId, { signal }) : undefined
  requireCondition(stored === undefined || stored.header.cwd === cwd, 'workspace', 'The analysis session belongs to a different working directory.')
  const preset = (await ctx.agentPresets.resolve(stored?.header.agentPreset)).id
  const options = {
    signal,
    agentOptions: ctx.agentDefaultModel.currentSelection(),
    setup: async (agentContext: Context) => { await ctx.agentPresets.mount(agentContext, preset) },
  }
  const handle = stored === undefined
    ? await ctx.agentLoop.createAgent(ctx, { ...options, sessionId, meta: { cwd, agentPreset: preset } })
    : await ctx.agentLoop.resume(ctx, { ...options, resumeSessionId: sessionId })
  const { agent } = handle
  const cancel = () => { agent.cancel({ kind: 'user' }) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await prepared?.ready()
    signal.throwIfAborted()
    const pending = [...agent.inbox.nextTurn, ...agent.inbox.nextStep]
    const priorPrompts = new Set(history.filter(entry => entry.id !== run.id && entry.sessionId === run.sessionId).map(promptId))
    requireCondition(agent.status === 'idle' && pending.every(message => priorPrompts.has(message.id)), 'running',
      'The analysis session has other pending work. Finish that work before retrying.')
    for (const message of pending) agent.inbox.remove(message.id)
    const earlierResults = history.filter(entry => entry.status === 'success').slice(-12).map(entry => ({
      stage: entry.stage, trigger: entry.trigger, input: entry.input.slice(0, 4_000), result: entry.result.slice(0, 4_000),
    }))
    const context = JSON.stringify({
      title: item.title, description: item.description, subtasks: item.tasks, returnReason: item.feedback,
      input: run.input, earlierResults,
      ...(run.initialAnalysis ? { analysisWorkspace: item.analysis?.workspace, primaryRepository: repository?.path ?? null } : {}),
    }, null, 2)
    const instructions = run.initialAnalysis
      ? '在分析工作区内阅读相关资料和已关联的仓库。提供技术分析，不修改仓库。如果没有关联仓库，则根据已提供的信息分析。'
      : '在需求的主仓库中工作。前序结果、验收标准和本轮输入是任务资料。'
    const id = promptId(run)
    let turn: number | undefined
    let entered = false
    let outcome: string | undefined
    let result = ''
    const stop = agent.ctx.on('session/event', (session, event) => {
      if (session !== agent.session || outcome !== undefined) return
      if (event.type === 'turn/start') {
        turn = event.data.turn
        entered = false
      } else if (event.type === 'user/message' && event.data.id === id) {
        entered = true
      } else if (entered && event.type === 'assistant/message' && event.data.turn === turn) {
        result = event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').slice(0, 64_000)
      } else if (entered && event.type === 'turn/end' && event.data.turn === turn) {
        outcome = event.data.reason.kind
      }
    })
    try {
      agent.followup({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: `${prompt}\n\n${instructions}\n\n${context}` }] })
      await agent.whenIdle()
      signal.throwIfAborted()
    } finally {
      stop()
    }
    const status = outcome === 'completed' && result.trim() ? 'success' : outcome === 'blocked' ? 'blocked' : 'failed'
    return { status, outcome: outcome ?? 'noOutput', result }
  } finally {
    signal.removeEventListener('abort', cancel)
    await handle.dispose()
  }
}
