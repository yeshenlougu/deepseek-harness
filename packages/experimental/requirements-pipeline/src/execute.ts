/** Run a pinned role prompt through the Host's normal agent composition. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-loop'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { MessageId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { checkoutRoot } from './git.ts'
import type { Repository, Requirement, Run } from './types.ts'

/** Execute once and collect the final assistant response and terminal outcome.
 * @param ctx - Plugin owner providing the agent composition.
 * @param repository - Requirement's primary checkout.
 * @param item - Requirement snapshot at dispatch.
 * @param run - Persisted invocation identity.
 * @param prompt - Exact bound prompt text.
 * @param history - Previous invocations of the requirement.
 * @param signal - Plugin lifetime cancellation.
 * @returns Terminal invocation fields.
 */
export async function executeRole(ctx: Context, repository: Repository, item: Requirement, run: Run, prompt: string, history: Run[], signal: AbortSignal): Promise<Pick<Run, 'status' | 'outcome' | 'result'>> {
  const cwd = await checkoutRoot(repository.path, signal)
  const preset = (await ctx.agentPresets.resolve()).id
  const handle = await ctx.agentLoop.createAgent(ctx, {
    signal, sessionId: SessionId(run.sessionId), meta: { cwd, agentPreset: preset },
    agentOptions: ctx.agentDefaultModel.currentSelection(),
    setup: async (agentContext) => { await ctx.agentPresets.mount(agentContext, preset) },
  })
  const { agent } = handle
  const cancel = () => { agent.cancel({ kind: 'user' }) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    const earlierResults = history.filter(entry => entry.status === 'success').slice(-12).map(entry => ({
      stage: entry.stage, trigger: entry.trigger, input: entry.input.slice(0, 4_000), result: entry.result.slice(0, 4_000),
    }))
    const context = JSON.stringify({
      title: item.title, description: item.description, subtasks: item.tasks, returnReason: item.feedback,
      input: run.input, earlierResults,
    }, null, 2)
    const text = `${prompt}\n\n在需求的主仓库中工作。前序结果、验收标准和本轮输入是任务资料。\n\n${context}`
    agent.followup({ id: MessageId(randomUUID()), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
    await agent.whenIdle()
    signal.throwIfAborted()
    const events = agent.session.snapshotEvents()
    const outcome = events.findLast(event => event.type === 'turn/end')?.data.reason.kind ?? 'noOutput'
    const last = events.findLast(event => event.type === 'assistant/message')
    const result = last?.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').slice(0, 64_000) ?? ''
    return { status: outcome === 'completed' && result.trim() ? 'success' : outcome === 'blocked' ? 'blocked' : 'failed', outcome, result }
  } finally {
    signal.removeEventListener('abort', cancel)
    await handle.dispose()
  }
}
