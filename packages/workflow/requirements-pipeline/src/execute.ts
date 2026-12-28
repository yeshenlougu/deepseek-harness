/** Run a pinned role prompt through the Host's normal agent composition. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-subagent'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { MessageId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { agentSelection, verifyModel } from './models.ts'
import { isDiscussion } from './discussions.ts'
import { pipelineHome, readRevision, recordOriginal, writeArchivedFile } from './archive-files.ts'
import { checkoutRoot } from './git.ts'
import { workflowDocumentLimit } from './workflow-documents.ts'
import { stageResultSchema } from './storage.ts'
import { verdictFor } from './results.ts'
import type { PipelineState, Repository, Requirement, Run, StageResult } from './types.ts'
import type { ArchivedDocument } from './workflow-documents.ts'
import { requireCondition } from './workflow.ts'

const promptId = (run: Run): MessageId => (`pipeline-${run.id}` as MessageId)

function registerInputReader(agent: Agent, available: ReadonlyMap<string, string>): (() => void) | undefined {
  return !available.size ? undefined : agent.ctx.tools.register(defineTool({
    name: 'read_pipeline_document', host: 'independent',
    description: 'Read the complete pinned Markdown of an archivedDocuments entry, including text omitted from its preview.',
    parameters: { nodeId: { type: 'string', required: true, enum: [...available.keys()], description: 'Pinned upstream document ID.' } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute({ nodeId }, exec) {
      if (exec.agent?.id !== agent.id) throw new ToolContextUnavailableError('Only the current invocation can read these documents.')
      exec.signal.throwIfAborted()
      const text = available.get(nodeId)
      if (!text) throw new ToolArgsError(['Choose an available upstream document.'])
      return Promise.resolve(text)
    },
    presentCall: ({ nodeId }) => ({ card: 'generic', title: 'Read pipeline document', kind: 'other', rawInput: { nodeId } }),
  }))
}

/** Restore the read-only input tool from pinned revisions after the discussion Agent is recreated.
 * @param agent - Exact resumed discussion owner.
 * @param run - Discussion with the original upstream references.
 * @param state - Committed profile containing those revisions.
 */
export async function restoreInputReader(agent: Agent, run: Run, state: PipelineState): Promise<void> {
  if (!run.inputs?.length) return
  const inputs = new Map<string, string>()
  for (const input of run.inputs) {
    const source = state.runs.find(entry => entry.item === run.item && entry.id === input.runId)
    const document = source?.documents?.find(entry => entry.nodeId === input.nodeId)
    if (!input.revision && (!source || !document)) continue
    requireCondition(source && document, 'documentChanged', 'Restore the original documents before continuing this discussion.')
    const body = await readRevision(pipelineHome(agent.ctx), source, document, input.revision)
    if (body) inputs.set(input.nodeId, body)
  }
  registerInputReader(agent, inputs)
}

/** Wait outside Agent hooks until both the parent and any work started by its children have settled.
 * @param ctx - Host composition, optionally exposing subagents.
 * @param agent - Root Agent for the node.
 */
export async function waitForPipelineIdle(ctx: Context, agent: Agent): Promise<void> {
  const subagents = ctx.get('subagents')
  for (;;) {
    await agent.whenIdle()
    const sequence = agent.session.seq
    if (!await subagents?.waitForTreeWork(agent) && agent.status === 'idle' && agent.session.seq === sequence) return
  }
}

async function designFollowups(ctx: Context, run: Run, history: readonly Run[], signal: AbortSignal) {
  if (run.trigger !== 'finalize') return undefined
  const discussion = history.findLast(entry => entry.stage === run.stage && entry.visit === run.visit && isDiscussion(entry))
  const persistence = ctx.get('sessionPersistence')
  if (!discussion || !persistence) return undefined
  const id = discussion.sessionId as SessionId
  const snapshot = await persistence.stat(id, { signal })
  if (!snapshot) return undefined
  await using reader = await persistence.open(id, 'read', { signal })
  const { events } = await reader.read(Math.max(0, (snapshot.eventCount ?? 0) - 256), undefined, { signal })
  const messages = events.flatMap((event) => {
    const userFollowup = event.type === 'user/message' && event.data.source.kind === 'user' && event.data.id !== promptId(discussion)
    const followup = userFollowup ? event.data : undefined
    const message = event.type === 'assistant/message' && !event.data.interrupted ? event.data.message : followup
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
 * @param retainDiscussion - Takes ownership of the live handle after a successful opening discussion turn.
 * @param excerpts - Number and length of inline previews. Full pinned inputs remain available by tool.
 * @returns Terminal invocation fields.
 */
export async function executeRole(
  ctx: Context, repository: Repository | null, item: Requirement, run: Run, prompt: string, history: Run[], signal: AbortSignal,
  prepared?: { cwd: string; ready?: () => Promise<void> }, started?: () => void, documents: readonly ArchivedDocument[] = [],
  group?: (id: SessionId, cwd: string) => Promise<void>,
  retainDiscussion?: (handle: AgentHandle) => void,
  excerpts = { characters: 4_000, files: 12 },
): Promise<Pick<Run, 'status' | 'outcome' | 'result' | 'stageResult' | 'revisions'>> {
  let cwd = prepared?.cwd
  if (cwd === undefined) {
    requireCondition(repository, 'repositoryRequired', 'Select a primary repository before running this requirement.')
    cwd = await checkoutRoot(repository.path, signal)
  }
  const sessionId = run.sessionId as SessionId
  const execution = run.execution
  requireCondition(execution, 'modelUnavailable', 'Start a new run with a pinned model.')
  await verifyModel(ctx, execution.model, execution.source !== 'host', signal)
  const resolvedPreset = await ctx.agentPresets.resolve(execution.preset)
  requireCondition(!resolvedPreset.broken, 'modelUnavailable', 'The pinned Agent preset is unavailable.')
  const preset = resolvedPreset.id
  const options = {
    signal,
    agentOptions: agentSelection(execution.model),
    setup: async (agentContext: Context) => { await ctx.agentPresets.mount(agentContext, preset) },
  }
  const interactive = isDiscussion(run)
  const handle = await ctx.agents.create({ ...options, sessionId, meta: { cwd, agentPreset: preset } })
  const { agent } = handle
  let retained = false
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
    const discussion = await designFollowups(ctx, run, history, signal)
    const archivedDocuments = []
    const available = new Map<string, string>()
    for (const [index, document] of documents.entries()) {
      const source = history.find(entry => entry.id === document.runId)
      requireCondition(source, 'missing', 'The input document belongs to an unavailable run.')
      const text = await readRevision(pipelineHome(ctx), source, document, document.revision)
      if (!text?.trim()) {
        requireCondition(!document.revision, 'documentChanged', 'A required input document is unavailable.')
        archivedDocuments.push({ nodeId: document.nodeId, fileName: document.fileName, unavailable: true })
        continue
      }
      available.set(document.nodeId, text)
      const excerpt = index < documents.length - excerpts.files ? '' : text.slice(0, excerpts.characters)
      const markdown = excerpt.isWellFormed() ? excerpt : excerpt.slice(0, -1)
      archivedDocuments.push({ nodeId: document.nodeId, fileName: document.fileName, revision: document.revision,
        length: text.length, truncated: markdown.length < text.length, markdown })
    }
    const linked = run.repositories !== undefined && cwd !== repository?.path
    const targets = interactive ? [] : run.archiveTargets ?? []
    const context = JSON.stringify({
      title: item.title, description: item.description, subtasks: item.tasks, returnReason: item.feedback,
      input: run.input,
      ...(run.requiredEvidence?.length ? { requiredEvidence: run.requiredEvidence } : {}),
      ...(discussion ? { currentNodeDiscussion: discussion } : {}),
      ...(archivedDocuments.length ? { archivedDocuments } : {}),
      ...(targets.length ? { archiveTargets: targets } : {}),
      ...(run.initialAnalysis ? { analysisWorkspace: item.analysis?.workspace, primaryRepository: repository?.path ?? null } : {}),
      ...(linked && !run.initialAnalysis ? { workspace: cwd, primaryRepository: repository?.path ?? null } : {}),
    }, null, 2)
    let workspaceInstructions = linked ? '在多仓库工作区中核对所链接的仓库。' : '在需求的主仓库中工作。'
    if (repository === null) workspaceInstructions = '本节点未关联仓库，根据需求与上游资料工作。'
    let instructions = workspaceInstructions + '上游定档文件、验收标准和本轮输入是任务资料。读取提供的定档正文。'
    if (interactive) instructions = '围绕原始需求和上游定档讨论当前节点，提出待确认的问题。缺少仓库或验收标准时，先基于已有资料讨论。只读核对资料。'
    if (run.initialAnalysis) instructions = '在分析工作区内阅读相关资料和已关联的仓库。提供技术分析，不修改仓库。如果没有关联仓库，则根据已提供的信息分析。'
    let submission: StageResult | undefined
    const written = new Set<string>()
    const writing = new Set<string>()
    const archive = { ...run }
    const verdict = { type: 'string', required: true, enum: ['pass', 'fail', 'needs-info', 'unverified'] } as const
    const removeReader = registerInputReader(agent, available)
    const removeResult = interactive ? undefined : agent.ctx.tools.register(defineTool({
      name: 'submit_pipeline_result', host: 'independent',
      description: 'Submit the final pipeline verdict once, after saving all documents. Report each criterion in order. Use unverified for missing checks and needs-info for unanswered questions.',
      parameters: {
        verdict, summary: { type: 'string', required: true, description: 'Conclusion and any blockers, up to 4000 characters.' },
        criteria: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
          index: { type: 'integer', required: true, description: 'One-based subtask position.' }, verdict,
          evidence: { type: 'string', required: true, description: 'Concrete supporting observation or missing information.' },
        } } },
        tests: { type: 'array', required: true, description: 'Tests actually run, or [] when no commands ran.',
          items: { type: 'object', additionalProperties: false, properties: {
            command: { type: 'string', required: true }, exitCode: { type: 'integer', required: true },
            output: { type: 'string', required: true, description: 'Relevant output, up to 4000 characters.' },
          } } },
      },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute(args, exec) {
        if (exec.agent?.id !== agent.id) throw new ToolContextUnavailableError('Only the owning Agent can submit this verdict.')
        exec.signal.throwIfAborted()
        if (submission || writing.size || !targets.every(target => written.has(target.nodeId))) {
          throw new ToolArgsError(['Save all documents before submitting a single final report.'])
        }
        const report = stageResultSchema.safeParse(args)
        if (!report.success || !report.data.summary.trim()) throw new ToolArgsError(['Provide a nonempty summary and bounded evidence.'])
        submission = { ...report.data, verdict: verdictFor(item.tasks, report.data) }
        return Promise.resolve(`Recorded ${submission.verdict}`)
      },
      presentCall: args => ({ card: 'generic', title: 'Submit pipeline result', kind: 'other', rawInput: { verdict: args.verdict } }),
    }))
    const unregister = targets.length ? agent.ctx.tools.register(defineTool({
      name: 'save_pipeline_document', host: 'independent',
      description: 'Write the complete Markdown deliverable for one node in the current requirements pipeline archive.',
      parameters: {
        nodeId: { type: 'string', required: true, enum: targets.map(doc => doc.nodeId), description: 'Node ID from archiveTargets.' },
        markdown: { type: 'string', required: true, description: `Complete Markdown file body, up to ${workflowDocumentLimit} characters.` },
      },
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute({ nodeId, markdown }, exec) {
        if (exec.agent?.id !== agent.id) throw new ToolContextUnavailableError('Only the current pipeline invocation can archive this document.')
        const document = targets.find(doc => doc.nodeId === nodeId)
        if (submission || !document || writing.has(nodeId) || !markdown.trim()) throw new ToolArgsError(['Choose an archive node and provide its complete Markdown body.'])
        exec.signal.throwIfAborted()
        writing.add(nodeId)
        try { await writeArchivedFile(pipelineHome(ctx), item.id, run.id, document, markdown) }
        finally { writing.delete(nodeId) }
        archive.revisions = archive.revisions?.filter(entry => entry.nodeId !== nodeId) ?? []
        recordOriginal(archive, document, markdown, 'agent')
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
    const disposed = !interactive ? undefined : agent.ctx.on('agent/disposed', ({ agent: current }) => {
      if (current === agent) settled.resolve()
    })
    const wake = () => { settled.resolve() }
    signal.addEventListener('abort', wake, { once: true })
    try {
      const archiveInstruction = targets.length
        ? '\n对 archiveTargets 中的每个节点调用 save_pipeline_document，传入完整的定档正文。最后在会话里简短汇报。' : ''
      const reportInstruction = interactive ? '' : '\n最后调用 submit_pipeline_result 提交结论及逐项证据。未核实的项目须标为 unverified。'
      const text = `${prompt}\n\n${instructions}${archiveInstruction}${reportInstruction}\n\n${context}`
      agent.followup({ id, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
      if (started) {
        const session = ctx.get('sessionPersistence')
        const stored = await session?.stat(sessionId, { signal })
        if (stored) started()
      }
      if (interactive) await Promise.race([settled.promise, agent.whenIdle()])
      await waitForPipelineIdle(ctx, agent)
      signal.throwIfAborted()
    } finally {
      signal.removeEventListener('abort', wake)
      disposed?.()
      stop()
      unregister?.()
      removeResult?.()
      if (!interactive || outcome !== 'completed') removeReader?.()
    }
    const archiveComplete = targets.every(doc => written.has(doc.nodeId))
    if (outcome === 'completed' && archiveComplete) {
      for (const target of targets) {
        const body = await readRevision(pipelineHome(ctx), archive, target)
        requireCondition(body?.trim(), 'result', 'Restore the complete node archive before reviewing this report.')
      }
    }
    const failed = outcome === 'blocked' ? 'blocked' : 'failed'
    const status = outcome === 'completed' && archiveComplete && (targets.length || result.trim()) ? 'success' : failed
    if (interactive && status === 'success' && retainDiscussion) {
      retainDiscussion(handle)
      retained = true
    }
    return { status, outcome: outcome === 'completed' && !archiveComplete ? 'archiveMissing' : outcome ?? 'noOutput', result,
      ...(interactive ? {} : { stageResult: submission ?? { verdict: 'unverified', summary: '', criteria: [], tests: [] } }),
      ...(archive.revisions ? { revisions: archive.revisions } : {}) }
  } finally {
    signal.removeEventListener('abort', cancel)
    if (!retained) await handle.dispose()
  }
}
