/** Run a pinned role prompt through the Host's normal agent composition. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-loop'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { readArchivedFile, writeArchivedFile } from './archive-files.ts'
import { checkoutRoot } from './git.ts'
import { workflowDocumentLimit } from './workflow-documents.ts'
import type { Repository, Requirement, Run } from './types.ts'
import type { ArchivedDocument } from './workflow-documents.ts'
import { requireCondition } from './workflow.ts'

const promptId = (run: Run): MessageId => (`pipeline-${run.id}` as MessageId)

async function designFollowups(ctx: Context, run: Run, history: readonly Run[], signal: AbortSignal) {
  if (run.stage !== 'design' || run.trigger !== 'finalize') return undefined
  const discussion = history.findLast(entry => entry.stage === 'design' && entry.visit === run.visit && entry.trigger === 'chat')
  const persistence = ctx.get('sessionPersistence')
  if (!discussion || !persistence) return undefined
  const id = discussion.sessionId as SessionId
  const snapshot = await persistence.stat(id, { signal })
  if (!snapshot) return undefined
  await using reader = await persistence.open(id, 'read', { signal })
  const { events } = await reader.read(Math.max(0, (snapshot.eventCount ?? 0) - 256), undefined, { signal })
  const messages = events.flatMap((event) => {
    const userFollowup = event.type === 'user/message' && event.data.source.kind === 'user' && event.data.id !== promptId(discussion)
    const message = event.type === 'assistant/message' && !event.data.interrupted ? event.data.message : userFollowup ? event.data : undefined
    if (!message) return []
    const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').slice(0, 4_000)
    return text.trim() ? [{ role: message.role, text }] : []
  }).slice(-12)
  return messages.length ? messages : undefined
}

/** Submit an identified prompt to an owned agent and collect the settlement of the turn that received it.
 * @param ctx - Plugin owner providing the agent composition.
 * @param repository - Primary checkout at reservation time, or null for repository-free analysis.
 * @param item - Requirement snapshot at dispatch.
 * @param run - Persisted invocation identity.
 * @param prompt - Exact bound prompt text.
 * @param history - Previous invocations of the requirement.
 * @param signal - Plugin lifetime cancellation.
 * @param prepared - Verified working directory and optional analysis readiness commit. Otherwise use the primary checkout.
 * @param started - Notified once the role Session exists and the first prompt is submitted.
 * @param documents - Archive references available at reservation time.
 * @param group - Attach the created Session to its working directory in the Workspace registry.
 * @returns Terminal invocation fields.
 */
export async function executeRole(
  ctx: Context, repository: Repository | null, item: Requirement, run: Run, prompt: string, history: Run[], signal: AbortSignal,
  prepared?: { cwd: string; ready?: () => Promise<void> }, started?: () => void, documents: readonly ArchivedDocument[] = [],
  group?: (id: SessionId, cwd: string) => Promise<void>,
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
  const controller = run.stage === 'design' && run.trigger === 'chat' ? ctx.get('sessionController') : undefined
  const interactive = controller === undefined ? undefined : await (async () => {
    const created = await controller.create({ sessionId, cwd, agentPreset: preset })
    requireCondition(created.sessionId === sessionId, 'discussionUnavailable', 'The design session identity changed before it opened.')
    const resolved = await controller.resolveAgent(sessionId)
    if ('error' in resolved) throw resolved.error
    return resolved.agent
  })()
  const handle = interactive !== undefined ? undefined : stored === undefined
    ? await ctx.agentLoop.createAgent(ctx, { ...options, sessionId, meta: { cwd, agentPreset: preset } })
    : await ctx.agentLoop.resume(ctx, { ...options, resumeSessionId: sessionId })
  const agent = interactive ?? handle?.agent
  requireCondition(agent, 'discussionUnavailable', 'The design session did not become available.')
  const cancel = () => { agent.cancel({ kind: 'user' }) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    await group?.(sessionId, cwd)
    await prepared?.ready?.()
    signal.throwIfAborted()
    const pending = [...agent.inbox.nextTurn, ...agent.inbox.nextStep]
    const priorPrompts = new Set(history.filter(entry => entry.id !== run.id && entry.sessionId === run.sessionId).map(promptId))
    requireCondition(agent.status === 'idle' && pending.every(message => priorPrompts.has(message.id)), 'running',
      'The analysis session has other pending work. Finish that work before retrying.')
    for (const message of pending) agent.inbox.remove(message.id)
    const earlierResults = history.filter(entry => entry.status === 'success').slice(-12).map(entry => ({
      stage: entry.stage, trigger: entry.trigger, input: entry.input.slice(0, 4_000), result: entry.result.slice(0, 4_000),
    }))
    const discussion = await designFollowups(ctx, run, history, signal)
    const archivedDocuments = []
    for (const document of documents.slice(-12)) {
      const text = await readArchivedFile(item.id, document.runId, document)
        ?? history.find(entry => entry.id === document.runId)?.documentEdits?.find(edit => edit.nodeId === document.nodeId)?.markdown
      if (text !== undefined) archivedDocuments.push({ fileName: document.fileName, markdown: text.slice(0, 4_000) })
    }
    const linked = run.repositories !== undefined && cwd !== repository?.path
    const context = JSON.stringify({
      title: item.title, description: item.description, subtasks: item.tasks, returnReason: item.feedback,
      input: run.input, earlierResults,
      ...(discussion ? { designDiscussion: discussion } : {}),
      ...(archivedDocuments.length ? { archivedDocuments } : {}),
      ...(run.archiveTargets?.length ? { archiveTargets: run.archiveTargets } : {}),
      ...(run.initialAnalysis ? { analysisWorkspace: item.analysis?.workspace, primaryRepository: repository?.path ?? null } : {}),
      ...(linked && !run.initialAnalysis ? { workspace: cwd, primaryRepository: repository?.path ?? null } : {}),
    }, null, 2)
    const instructions = run.initialAnalysis
      ? '在分析工作区内阅读相关资料和已关联的仓库。提供技术分析，不修改仓库。如果没有关联仓库，则根据已提供的信息分析。'
      : run.stage === 'design' && run.trigger === 'chat'
        ? '围绕已有需求和前序结果讨论设计，提出待确认的问题。' + '缺少仓库或验收标准时，先基于已有资料讨论。只读核对资料。'
        : `${linked ? '在多仓库工作区中核对所链接的仓库。' : '在需求的主仓库中工作。'}`
          + '前序结果、验收标准和本轮输入是任务资料。定档文档有用户编辑时，优先采用编辑后的内容。'
    const targets = run.archiveTargets ?? []
    const written = new Set<string>()
    const unregister = targets.length ? agent.ctx.tools.register(defineTool({
      name: 'save_pipeline_document', environment: 'independent',
      description: 'Write the complete Markdown deliverable for one node in the current requirements pipeline archive.',
      parameters: {
        nodeId: { type: 'string', required: true, enum: targets.map(doc => doc.nodeId), description: 'Node ID from archiveTargets.' },
        markdown: { type: 'string', required: true, description: `Complete Markdown file body, up to ${workflowDocumentLimit} characters.` },
      },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute({ nodeId, markdown }, exec) {
        if (exec.agent?.id !== agent.id) throw new ToolContextUnavailableError('Only the current pipeline invocation can archive this document.')
        const document = targets.find(doc => doc.nodeId === nodeId)
        if (!document || !markdown.trim()) throw new ToolArgsError(['Choose an archive node and provide its complete Markdown body.'])
        exec.signal.throwIfAborted()
        await writeArchivedFile(item.id, run.id, document, markdown)
        written.add(nodeId)
        return `Saved ${document.fileName}`
      },
      presentCall: ({ nodeId }) => ({ card: 'generic', title: 'Save pipeline document', kind: 'other', rawInput: { nodeId } }),
    })) : undefined
    const id = promptId(run)
    let turn: number | undefined
    let entered = false
    const settled = Promise.withResolvers<void>()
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
        settled.resolve()
      }
    })
    const disposed = interactive === undefined ? undefined : agent.ctx.on('agent/disposed', ({ agent: current }) => {
      if (current === agent) settled.resolve()
    })
    const wake = () => { settled.resolve() }
    signal.addEventListener('abort', wake, { once: true })
    try {
      const archiveInstruction = targets.length
        ? '\n对 archiveTargets 中的每个节点调用 save_pipeline_document，传入完整的定档正文。最后在会话里简短汇报。' : ''
      const text = `${prompt}\n\n${instructions}${archiveInstruction}\n\n${context}`
      agent.followup({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
      if (started) {
        const session = ctx.get('sessionPersistence')
        const stored = await session?.stat(sessionId, { signal })
        if (stored) started()
      }
      if (interactive === undefined) await agent.whenIdle()
      else await Promise.race([settled.promise, agent.whenIdle()])
      signal.throwIfAborted()
    } finally {
      signal.removeEventListener('abort', wake)
      disposed?.()
      stop()
      unregister?.()
    }
    const archiveComplete = targets.every(doc => written.has(doc.nodeId))
    const status = outcome === 'completed' && archiveComplete && (targets.length || result.trim()) ? 'success'
      : outcome === 'blocked' ? 'blocked' : 'failed'
    return { status, outcome: outcome === 'completed' && !archiveComplete ? 'archiveMissing' : outcome ?? 'noOutput', result }
  } finally {
    signal.removeEventListener('abort', cancel)
    await handle?.dispose()
  }
}
