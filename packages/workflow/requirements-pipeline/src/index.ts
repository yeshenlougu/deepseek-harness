/** Owner-only Host service for the requirements pipeline. */
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { KvUnit } from '@deepseek-ai/dsh-storage'
import type {} from '@deepseek-ai/dsh-workspace'
import { z } from 'zod'
import { intakeFieldsSchema, registerIntake } from './intake.ts'
import { requirementsPreset } from './types.ts'
import {
  isSafePathSegment, planAnalysisWorkspace, prepareAnalysisWorkspace, prepareRoleWorkspace, previewAnalysisWorkspace,
} from './analysis-workspace.ts'
import { missingEvidence } from './results.ts'
import { activityPage, compactBoard, recordOperation, runPage } from './history.ts'
import type { InvocationHistory, PipelineHistory } from './types.ts'
import { canonicalChangeRequest, collectDelivery } from './delivery.ts'
import { changeCheckout, checkoutIdentities, checkoutRoot, createRecoveryBranch, fetchUpstream, scan, status } from './git.ts'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { closedSession, discussionStage, holdsCheckout, isDiscussion, openDiscussion } from './discussions.ts'
import { executeRole, restoreInputReader, waitForPipelineIdle } from './execute.ts'
import { appendRevision, pipelineHome, readRevision, recordOriginal, writeArchivedFile } from './archive-files.ts'
import { automaticMilestones, canEditRepositories, defaultPipelineDefaults, rollbackDestination } from './milestones.ts'
import { archivedDocuments, workflowDocumentLimit } from './workflow-documents.ts'
import type { ArchivedDocument } from './workflow-documents.ts'
import { addScheduleRule, applyDueSchedules, removeScheduleRule, skipMissedSchedules, startAutomaticStage } from './schedule.ts'
import { migrateProfile } from './profile-migration.ts'
import { offersDesign, standardDelivery } from './workflow-policy.ts'
import { atVisit, migrateRequirement, pinWorkflow, predecessors, reopenVisit, saveWorkflow, selectedWorkflow, selectActive } from './workflows.ts'
import { nodeFor, publishedWorkflow, simulateWorkflow } from './graph.ts'
import { validWorkflowReferences } from './graph-storage.ts'
import { agentSelection, discoverModels, pinExecution, requireLatestPrompt, storeRoleProfile, verifyModel } from './models.ts'
import { upgradeStarterRolePrompts } from './starter-role-prompts.ts'
import { concurrencySchema, defaultsSchema, reviewSchema, stateSchema } from './storage.ts'
import { advance, automaticTrigger, boardState, canAutoApprove, canAutoReturn, checkoutKey, decide, decisionFor, editable, enterStage, hasCapacity, initialState, invocable, nextAutomatic, openReview, PipelineError, queueInitialAnalysisRetry, repositoryBusy, requireCondition, requirementAt, reserve, reviewHuman } from './workflow.ts'
import type { ActiveStage, AnalysisWorkspacePreview, AutomaticMilestone, Binding, CreateWithAnalysisRequest, CreationPreview, CreationRow, Criterion, InitialAnalysis, IntakeFields, PipelineConcurrency, PipelineDefaults, PipelineScheduleRequest, PipelineState, Priority, Repository, RepositoryId, RepositoryStatus, Requirement, RequirementId, ReviewId, ReviewRequest, RollbackPlan, Run, RunId, Trigger } from './types.ts'

import type { DeliveryEvidence, DocumentVersion, PipelineModelCatalog, RevisionId, RoleProfile } from './types.ts'
import type { SimulationInput, SimulationResult, WorkflowDefinition, WorkflowEdit, WorkflowId, WorkflowMigration, WorkflowReference } from './types.ts'
export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { requirementsPipeline: RequirementsPipeline }
}

function text(value: string, limit: number, empty = false): string {
  requireCondition(typeof value === 'string' && value.length <= limit && (empty || value.trim()), 'invalid', 'Enter text within the field length limit.')
  return value.trim()
}

function repositoryAt(state: PipelineState, id: RepositoryId): Repository {
  const repository = state.repositories.find(entry => entry.id === id)
  requireCondition(repository, 'missing', 'The registered checkout could not be found.')
  return repository
}

const MAX_SUBTASKS = 50

function repositoryEditable(state: PipelineState, id: RequirementId): { item: Requirement; hasHistory: boolean } {
  const item = editable(state, id)
  const runs = state.runs.filter(run => run.item === id)
  requireCondition(canEditRepositories(item, runs), 'invalid', 'Repository associations are locked after the first invocation.')
  return { item, hasHistory: runs.length > 0 }
}

function repositoryAssociation(
  state: PipelineState, repo: RepositoryId | null, relatedRepos: RepositoryId[],
): Pick<Requirement, 'repo' | 'relatedRepos'> {
  requireCondition(repo !== null || relatedRepos.length === 0, 'repositoryRequired', 'Select a primary repository before adding related repositories.')
  if (repo !== null) repositoryAt(state, repo)
  const seen = new Set(repo === null ? [] : [repo])
  for (const id of relatedRepos) {
    requireCondition(!seen.has(id), 'invalid', 'Select each repository only once.')
    repositoryAt(state, id)
    seen.add(id)
  }
  return relatedRepos.length ? { repo, relatedRepos: [...relatedRepos] } : { repo }
}

function prepareRequirement(
  title: string, description: string, association: Pick<Requirement, 'repo' | 'relatedRepos'>,
  tasks: Criterion[], priority?: Priority,
): Requirement {
  requireCondition(tasks.length <= MAX_SUBTASKS, 'invalid', 'A requirement can have up to 50 subtasks.')
  return {
    id: randomUUID() as RequirementId, title: text(title, 200), description: text(description, 16_000, true),
    ...association, ...(priority === undefined ? {} : { priority }),
    tasks: tasks.map(task => ({ title: text(task.title, 200), criteria: text(task.criteria, 2_000) })),
    automaticMilestones: [], stage: 'analysis', visit: 1, block: '', feedback: '',
    transitions: [{ stage: 'analysis', visit: 1, actor: 'owner' }],
  }
}

type DiscussionHandle = AgentHandle

type Invocation = {
  item: Requirement
  run: Run
  prompt: string
  repository: Repository | null
  repositories: Repository[]
  history: Run[]
  documents: ArchivedDocument[]
}

async function reserveInvocation(
  ctx: Context, state: PipelineState, item: Requirement, trigger: Trigger, input: string, retryOf: RunId | null, fromQueue = false,
): Promise<Invocation> {
  const reserved = reserve(state, item, trigger, input, retryOf, fromQueue)
  await pinExecution(ctx, state, item, reserved.run)
  const repo = reserved.run.repo
  const history = state.runs.filter(run => run.item === item.id)
  const original = retryOf && history.find(run => run.id === retryOf)
  const documents = archivedDocuments(item, history, true)
  if (original && original.inputs) {
    requireCondition(original.inputs.length === documents.length && original.inputs.every(input => documents.some(document =>
      document.nodeId === input.nodeId && document.runId === input.runId && document.revision === input.revision)),
    'documentChanged', 'The reviewed inputs changed. Start a new invocation instead of retrying the earlier one.')
  }
  reserved.run.inputs = documents.map(({ runId, nodeId, revision }) => ({ runId, nodeId, ...(revision ? { revision } : {}) }))
  const repository = repo === null ? null : repositoryAt(state, repo)
  const repositories = reserved.run.repositories?.map(id => repositoryAt(state, id)) ?? (repository === null ? [] : [repository])
  const visit = item.workflow?.nodes.find(node => node.visit === item.visit)
  const feedback = visit ? visit.feedback ?? '' : item.feedback
  return { item: { ...item, feedback }, ...reserved, repository, repositories, history, documents }
}

const absoluteDirectory = z.string().max(4_096).refine(isAbsolute, 'Enter an absolute Host directory.')
/** Absolute Host directories used for pipeline Session workspaces. */
interface Config {
  /** Scoped tool plugins available to the workflow's node Agents. */
  presetPlugins?: { name: string; id?: string | undefined; config?: unknown; disabled?: boolean | undefined }[] | undefined
  /** Workspace for analysis without repository associations. */
  defaultWorkspace?: string | undefined
  /** Upper bound for an optional Forge status read. */
  forgeTimeoutMs?: number | undefined
  /** Maximum number of characters per inline upstream excerpt. */
  excerptCharacters?: number | undefined
  /** Maximum number of inline upstream excerpts. */
  excerptFiles?: number | undefined
  /** Parent for managed multi-repository workspaces. Defaults to `$DSH_HOME/sessions/.requirements-pipeline/workspaces`. */
  analysisRoot?: string | undefined
}

const configSchema = z.object({
  presetPlugins: z.array(z.object({
    name: z.string().min(1), id: z.string().optional(), config: z.unknown().optional(), disabled: z.boolean().optional(),
  })).optional(),
  defaultWorkspace: absoluteDirectory.optional(), analysisRoot: absoluteDirectory.optional(),
  forgeTimeoutMs: z.int().min(100).max(300_000).optional(),
  excerptCharacters: z.int().min(1).max(workflowDocumentLimit).optional(), excerptFiles: z.int().min(0).max(50).optional(),
}).default({})

async function privateDirectory(parent: string, name: string): Promise<string> {
  const path = join(parent, name)
  try {
    await mkdir(path, { mode: 0o700 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const info = await lstat(path)
  const uid = process.getuid?.()
  requireCondition(info.isDirectory() && (uid === undefined || (info.uid === uid && (info.mode & 0o022) === 0)),
    'workspace', `The workspace directory ${path} must be controlled by the Host owner.`)
  return path
}

function analysisReservations(state: PipelineState, except?: RequirementId): string[] {
  return state.requirements.flatMap(item => item.id !== except && item.analysis?.workspace.kind === 'symlink' ? [item.analysis.workspace.path] : [])
}

function selectedRepositories(state: PipelineState, association: Pick<Requirement, 'repo' | 'relatedRepos'>): Repository[] {
  return association.repo === null ? [] : [association.repo, ...association.relatedRepos ?? []].map(id => repositoryAt(state, id))
}

/** Persists workflow mutations before publishing state or dispatching agent work. */
export default class RequirementsPipeline extends TypertRemoteService {
  static inject = ['typert', 'llm', 'storage', 'storageDomain', 'agents', 'agentDefaultModel', 'agentPresets', 'systemPrompt']
  static Config = configSchema

  private readonly profileDirectory: string | undefined

  private readonly lifetime = new AbortController()
  private readonly tasks = new Set<Promise<void>>()
  private readonly invocationControllers = new Map<RunId, { controller: AbortController; task: Promise<void> }>()
  private readonly rollingBack = new Set<RequirementId>()
  private readonly discussionHandles = new Map<SessionId, DiscussionHandle>()
  private readonly discussionResumes = new Map<SessionId, Promise<DiscussionHandle>>()
  private readonly generatingDrafts = new Set<SessionId>()
  private readonly intakeAgents = new Map<SessionId, () => void>()
  private readonly changes = new Set<() => void>()
  private repump = false
  private readonly opened: Promise<KvUnit>
  private readonly ready: Promise<void>
  private pending = Promise.resolve()
  private state = initialState()
  private storageFailure: PipelineError | undefined
  private pumping = false
  private scheduleTimer: ReturnType<typeof setTimeout> | undefined

  constructor(ctx: Context, private readonly config: Config = {}) {
    super(ctx, 'requirementsPipeline')
    const profile: unknown = ctx.get('profileContext')
    if (typeof profile === 'object' && profile !== null && 'dir' in profile && typeof profile.dir === 'string') {
      this.profileDirectory = profile.dir
    }
    const backend = ctx.storage.backend.get('json')
    if (!backend.kv) throw new PipelineError('storage', 'The requirements pipeline requires JSON profile storage.')
    this.opened = backend.kv.open({ name: 'requirements_pipeline', version: 3, compatibleVersions: [1, 2], tables: [], hasGlobal: true })
    const preset = ctx.agentPresets.register({
      id: requirementsPreset,
      name: '需求管理',
      description: '讨论需求、整理草稿或打开已有需求。',
      plugins: (config.presetPlugins ?? []).map(({ id, disabled, ...entry }) => ({ ...entry,
        ...(id === undefined ? {} : { id }), ...(disabled === undefined ? {} : { disabled }),
      })),
    })
    ctx.effect(() => async () => { await (await preset)() }, 'requirements pipeline preset')
    this.ready = preset.then(() => this.load())
    // A synchronous Session creation veto runs before the Agent becomes addressable.
    ctx.on('session/created', (session) => { this.requireResumableSession(session.id) })
    ctx.on('agent/created', async ({ agent }) => {
      await this.ready.catch(() => undefined)
      this.requireResumableSession(agent.id)
      this.updateIntakeAgent(agent)
    })
    ctx.on('agent-preset/selected', (id) => {
      const agent = this.ctx.agents.get(id)
      if (agent) this.updateIntakeAgent(agent)
    })
    ctx.on('agent/pre-step', async ({ agent }, next) => {
      await this.ready.catch(() => undefined)
      if (this.isClosedSession(agent.id)) return { kind: 'reject' }
      const run = this.state.runs.findLast(entry => entry.sessionId === agent.id)
      if (run && openDiscussion(run) && run.status !== 'running' && !run.turnActive) {
        if (!await this.claimTurn(agent.id)) return { kind: 'reject' }
      }
      return next()
    })
    ctx.on('tools/pre-execute', async (exec, next) => {
      if (!exec.agent) return next()
      const root = ctx.get('subagents')?.rootOf(exec.agent) ?? exec.agent
      const run = this.state.runs.findLast(entry => entry.sessionId === root.id)
      if (this.intakeAgents.has(root.id) && exec.name !== 'save_requirement_draft') {
        return { kind: 'deny', reason: 'Requirements intake permits only saving a draft.' }
      }
      if (run?.execution?.deniedTools.includes(exec.name)) return { kind: 'deny', reason: 'This pipeline role does not permit this tool.' }
      return next()
    })
    ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle' && this.state.runs.some(run => run.sessionId === agent.id && run.turnActive)) {
        this.trackRelease(agent)
      }
    })
    ctx.on('agent/disposed', ({ agent }) => {
      this.removeIntakeAgent(agent.id)
      if (this.discussionHandles.get(agent.id)?.agent === agent) this.discussionHandles.delete(agent.id)
      if (this.state.runs.some(run => run.sessionId === agent.id && run.turnActive)) this.trackRelease(agent)
    })
    void this.ready.then(() => { this.pump() }, (error: unknown) => { ctx.logger.error('requirements-pipeline: could not load profile data', error) })
    ctx.effect(() => async () => {
      this.lifetime.abort()
      this.clearScheduleTimer()
      await this.ready.catch(() => undefined)
      for (const id of this.intakeAgents.keys()) this.removeIntakeAgent(id)
      await Promise.allSettled([...this.tasks, ...this.discussionResumes.values()])
      await Promise.allSettled([...this.discussionHandles.values()].map(handle => handle.dispose()))
      await this.pending
      const unit = await this.opened.catch(() => undefined)
      await unit?.close()
    }, 'requirements-pipeline: close workflow')
  }

  private async load(): Promise<void> {
    try {
      const unit = await this.opened
      const { global } = await unit.loadAll()
      if (global === null) return
      const state = stateSchema.parse(global)
      const migrated = await migrateProfile(this.ctx, global, state)
      requireCondition(validWorkflowReferences(state), 'storage', 'The saved workflow references cannot be restored.')
      const upgraded = upgradeStarterRolePrompts(state)
      const abandoned = state.runs.filter(run => run.turnActive)
      for (const run of abandoned) {
        delete run.turnActive
        run.turnIssue = 'interrupted'
      }
      const interrupted = state.runs.filter(run => run.status === 'running')
      for (const run of interrupted) {
        run.status = 'interrupted'
        run.outcome = 'interrupted'
        if (openDiscussion(run)) run.discussionOpen = false
        run.ended = Date.now()
        const analysis = run.initialAnalysis ? state.requirements.find(item => item.id === run.item)?.analysis : undefined
        if (analysis) analysis.status = 'interrupted'
      }
      const rescheduled = skipMissedSchedules(state, Date.now())
      if (migrated || upgraded || interrupted.length || abandoned.length || rescheduled) {
        state.revision++
        state.events ??= []
        state.events.push({ revision: state.revision, actor: 'host', at: Date.now(), operation: migrated ? 'migration' : 'recovery' })
        await unit.setGlobal(state)
      }
      this.state = state
    } catch (cause) {
      this.storageFailure = new PipelineError('storage', 'Pipeline data could not be loaded. Check the Host log before restarting the plugin.', { cause })
      throw this.storageFailure
    }
  }

  private async available(settling = false): Promise<void> {
    await this.ready
    if (this.storageFailure) throw this.storageFailure
    if (!settling) this.lifetime.signal.throwIfAborted()
  }

  private transact<T>(
    operationName: string, change: (draft: PipelineState) => T | Promise<T>,
    shouldCommit: (value: T) => boolean = () => true, settling = false,
  ): Promise<T> {
    const operation = this.pending.then(async () => {
      await this.available(settling)
      const draft = structuredClone(this.state)
      const value = await change(draft)
      if (!shouldCommit(value)) return value
      draft.revision++
      recordOperation(this.state, draft, operationName)
      try {
        await (await this.opened).setGlobal(draft)
      } catch (cause) {
        this.storageFailure = new PipelineError('storage', 'Pipeline data could not be saved. Check the Host log before restarting the plugin.', { cause })
        this.clearScheduleTimer()
        this.ctx.logger.error('requirements-pipeline: storage commit failed', this.storageFailure)
        for (const notify of this.changes) notify()
        throw this.storageFailure
      }
      this.state = draft
      for (const notify of this.changes) notify()
      return value
    })
    this.pending = operation.then(() => undefined, () => undefined)
    return operation
  }

  private async owner<T>(operation: () => T | Promise<T>): Promise<T> {
    if (principalOf(this.ctx.invocation) !== undefined) {
      throw new RemoteError('requirementsPipeline/owner-only', 'Only the profile owner can use the requirements pipeline.', {})
    }
    try { return await operation() }
    catch (error) {
      if (error instanceof PipelineError) throw new RemoteError('requirementsPipeline/refused', error.message, { reason: error.reason })
      throw error
    }
  }

  private edit<T>(operationName: string, operation: (state: PipelineState) => T | Promise<T>): Promise<T> {
    return this.owner(async () => {
      const value = await this.transact(operationName, operation)
      this.pump()
      return value
    })
  }

  /** Read the profile's committed pipeline records.
   * @returns The current snapshot.
   */
  @Remote async snapshot(): Promise<PipelineState> {
    return this.owner(async () => {
      await this.available()
      return structuredClone(this.state)
    })
  }

  /** Read the board with Host-computed scheduling explanations.
   * @returns A point-in-time view for the current owner.
   */
  @Remote async board(): Promise<PipelineState> {
    return this.owner(async () => { await this.available(); return structuredClone(boardState(this.state)) })
  }

  /** Read complete operation history in bounded pages.
   * @param id - Requirement ID, or null for all operations.
   * @param before - Continuation from the previous page, or null.
   * @param limit - Page size from one through one hundred.
   * @returns Activity in reverse commit order.
   */
  @Remote async activity(id: RequirementId | null, before: number | null, limit: number): Promise<PipelineHistory> {
    return this.owner(async () => { await this.available(); return activityPage(this.state, id, before, limit) })
  }

  /** Read complete invocation results outside the board stream.
   * @param id - Requirement ID, or null for every requirement.
   * @param before - Last invocation of the previous page, or null.
   * @param limit - Page size from one through fifty.
   * @returns Newest runs first with their complete evidence and decisions.
   */
  @Remote async history(id: RequirementId | null, before: RunId | null, limit: number): Promise<InvocationHistory> {
    return this.owner(async () => { await this.available(); return runPage(this.state, id, before, limit) })
  }

  /** Read one complete invocation including its exact reviewed inputs and evidence.
   * @param id - Run selected in the board or conversation.
   * @returns Detached invocation details.
   */
  @Remote async runDetail(id: RunId): Promise<Run> {
    return this.owner(async () => {
      await this.available()
      const run = this.state.runs.find(value => value.id === id)
      requireCondition(run, 'missing', 'Refresh the invocation history.')
      return structuredClone(run)
    })
  }

  /** Follow the compact board, omitting settled result bodies and event history.
   * @param signal - Subscription cancellation.
   * @returns Lightweight board revisions.
   */
  @Remote({ mode: 'stream' }) async *followBoard(signal: AbortSignal): AsyncIterable<PipelineState> {
    yield* this.watchBoard(signal, true)
  }

  /** Follow committed changes to the owner's pipeline.
   * @param signal - Subscription cancellation.
   * @returns Initial snapshot followed by committed revisions.
   */
  @Remote({ mode: 'stream' }) async *follow(signal: AbortSignal): AsyncIterable<PipelineState> {
    yield* this.watchBoard(signal, false)
  }

  private async *watchBoard(signal: AbortSignal, compact: boolean): AsyncIterable<PipelineState> {
    const active = AbortSignal.any([signal, this.lifetime.signal])
    let revision = -1
    const aborted = () => active.aborted
    while (!aborted()) {
      const snapshot = await this.owner(async () => {
        await this.available()
        return compact ? compactBoard(this.state) : structuredClone(boardState(this.state))
      })
      if (snapshot.revision !== revision) {
        revision = snapshot.revision
        yield snapshot
      }
      if (aborted()) return
      if (this.state.revision !== revision || this.storageFailure) continue
      await new Promise<void>((resolve) => {
        const notify = () => {
          this.changes.delete(notify)
          active.removeEventListener('abort', notify)
          resolve()
        }
        this.changes.add(notify)
        active.addEventListener('abort', notify, { once: true })
      })
    }
  }

  /** Discover unregistered working trees under an absolute directory.
   * @param path - Directory to scan.
   * @param signal - Scan cancellation.
   * @returns Unregistered checkout paths.
   */
  @Remote async discover(path: string, signal: AbortSignal): Promise<string[]> {
    return this.owner(async () => {
      await this.available()
      const roots = await scan(text(path, 4_096), AbortSignal.any([signal, this.lifetime.signal]))
      return roots.filter(root => !this.state.repositories.some(repo => checkoutKey(repo.path) === checkoutKey(root)))
    })
  }

  /** Register one working tree by its absolute path.
   * @param path - Checkout path selected by the owner.
   * @param signal - Registration cancellation.
   */
  @Remote async register(path: string, signal: AbortSignal): Promise<void> {
    await this.owner(async () => {
      const root = await checkoutRoot(text(path, 4_096), AbortSignal.any([signal, this.lifetime.signal]))
      await this.transact('register', (state) => {
        if (!state.repositories.some(repo => checkoutKey(repo.path) === checkoutKey(root))) {
          state.repositories.push({ id: randomUUID() as RepositoryId, path: root })
        }
      })
    })
  }

  /** Inspect a registered checkout.
   * @param id - Registered repository.
   * @param signal - Inspection cancellation.
   * @returns Branch, working tree status and upstream comparison.
   */
  @Remote async inspect(id: RepositoryId, signal: AbortSignal): Promise<RepositoryStatus> {
    return this.owner(async () => {
      await this.available()
      return status(repositoryAt(this.state, id).path, AbortSignal.any([signal, this.lifetime.signal]))
    })
  }

  /** Refresh remote-tracking refs without merging.
   * @param id - Registered repository.
   * @param signal - Fetch cancellation.
   * @returns Status after the fetch.
   */
  @Remote async fetch(id: RepositoryId, signal: AbortSignal): Promise<RepositoryStatus> {
    return this.repositoryAction(id, signal, fetchUpstream)
  }

  /** Switch to a local branch, or update the current branch by fast-forward.
   * @param id - Registered repository.
   * @param branch - Local branch name, or null for a fast-forward update.
   * @param signal - Checkout operation cancellation.
   * @returns Status after the operation.
   */
  @Remote async change(id: RepositoryId, branch: string | null, signal: AbortSignal): Promise<RepositoryStatus> {
    return this.repositoryAction(id, signal, (path, active) => changeCheckout(path, branch, active))
  }

  private repositoryAction(
    id: RepositoryId,
    signal: AbortSignal,
    action: (path: string, signal: AbortSignal) => Promise<void>,
  ): Promise<RepositoryStatus> {
    return this.owner(async () => {
      const active = AbortSignal.any([signal, this.lifetime.signal])
      const result = await this.transact('repositoryAction', async (state) => {
        requireCondition(!repositoryBusy(state, id), 'running', 'Wait for the active invocation before changing the checkout.')
        const path = repositoryAt(state, id).path
        await action(path, active)
        return status(path, active)
      })
      this.pump()
      return result
    })
  }

  /** Start a requirement in technical analysis.
   * @param title - Requirement title.
   * @param description - Requirement description.
   * @param repo - Primary checkout.
   */
  @Remote async create(title: string, description: string, repo: RepositoryId): Promise<void> {
    await this.edit('create', (state) => {
      this.prepareCreation(state, { title, description, repo, relatedRepos: [], tasks: [], priority: 'normal' }, true)
    })
  }

  /** Save a requirement and its initial acceptance criteria together in technical analysis.
   * @param title - Requirement title.
   * @param description - Requirement description; blank text is saved as an empty description.
   * @param repo - Primary checkout.
   * @param tasks - Up to 50 subtasks with acceptance criteria. An empty list prevents invocation until a criterion is added.
   * @returns The committed requirement ID.
   * @throws If any input is invalid, no requirement is committed.
   */
  @Remote async createPrepared(title: string, description: string, repo: RepositoryId, tasks: Criterion[]): Promise<RequirementId> {
    return this.edit('createPrepared', (state) => {
      return this.prepareCreation(state, { title, description, repo, relatedRepos: [], tasks, priority: 'normal' }, true).id
    })
  }

  /** Save a requirement, its repository associations, and initial acceptance criteria together.
   * @param title - Requirement title.
   * @param description - Requirement description; blank text is saved as an empty description.
   * @param repo - Primary checkout, or null to leave the requirement unable to run.
   * @param relatedRepos - Distinct registered checkouts for reference only. They require a primary checkout and must exclude it.
   * @param tasks - Up to 50 subtasks with acceptance criteria. At least one is required before invocation.
   * @returns The committed requirement ID.
   * @throws If any input is invalid, no requirement is committed.
   */
  @Remote async createWithRepositories(
    title: string, description: string, repo: RepositoryId | null, relatedRepos: RepositoryId[], tasks: Criterion[],
  ): Promise<RequirementId> {
    return this.edit('createWithRepositories', (state) => {
      return this.prepareCreation(state, { title, description, repo, relatedRepos, tasks, priority: 'normal' }, true).id
    })
  }

  /** Create a milestone with its repository associations, criteria, and dispatch priority in one revision.
   * @param title - Milestone title.
   * @param description - Milestone description. Blank text becomes empty.
   * @param repo - Primary checkout, or null until one is selected.
   * @param relatedRepos - Distinct registered checkouts for reference only, excluding the primary.
   * @param tasks - Up to 50 subtasks with acceptance criteria. At least one is required before invocation.
   * @param priority - Relative dispatch priority when an automatic stage chooses its next run.
   * @returns The committed milestone ID.
   * @throws If any input is invalid, no milestone is committed.
   */
  @Remote async createMilestone(
    title: string, description: string, repo: RepositoryId | null, relatedRepos: RepositoryId[], tasks: Criterion[], priority: Priority,
  ): Promise<RequirementId> {
    return this.edit('createMilestone', (state) => {
      return this.prepareCreation(state, { title, description, repo, relatedRepos, tasks, priority }).id
    })
  }

  /** Remove the requirement and its pipeline run records in one commit, preserving Sessions, repositories and analysis directories.
   * @param id - Requirement to remove, including a queued or completed requirement.
   * @throws Refuses a missing requirement or one with active preparation or execution without committing a revision.
   */
  @Remote async removeRequirement(id: RequirementId): Promise<void> {
    await this.edit('removeRequirement', (state) => {
      const item = state.requirements.find(entry => entry.id === id)
      requireCondition(item, 'missing', 'The requirement could not be found.')
      const analysis = item.analysis?.status
      requireCondition(analysis !== 'preparing' && analysis !== 'running'
        && !state.runs.some(run => run.item === id && (run.status === 'running' || openDiscussion(run))), 'running', 'End the active conversation before deleting the requirement.')
      const removed = state.runs.filter(run => run.item === id).map(run => run.sessionId)
      if (item.intakeSessionId) removed.push(item.intakeSessionId)
      if (removed.length) state.closedSessions = [...new Set([...state.closedSessions ?? [], ...removed])]
      state.requirements = state.requirements.filter(entry => entry.id !== id)
      state.runs = state.runs.filter(run => run.item !== id)
    })
  }

  private async analysisDirectories(count: number): Promise<{ defaultWorkspace: string; analysisRoot: string }> {
    const { defaultWorkspace, analysisRoot } = this.config
    let needed: 'workspace' | 'analysis' | undefined
    if (count === 0 && defaultWorkspace === undefined) needed = 'workspace'
    if (count > 1 && analysisRoot === undefined) needed = 'analysis'
    if (needed === undefined) return { defaultWorkspace: defaultWorkspace ?? '', analysisRoot: analysisRoot ?? '' }
    try {
      if (needed === 'analysis') {
        const root = await realpath(pipelineHome(this.ctx))
        const sessions = await privateDirectory(root, 'sessions')
        const pipeline = await privateDirectory(sessions, '.requirements-pipeline')
        return { defaultWorkspace: defaultWorkspace ?? '', analysisRoot: await privateDirectory(pipeline, 'workspaces') }
      }
      requireCondition(this.profileDirectory, 'workspace', 'Set the default workspace directory in the Host configuration.')
      const root = await privateDirectory(await realpath(this.profileDirectory), '.requirements-pipeline')
      const directory = await privateDirectory(root, needed)
      return { defaultWorkspace: directory, analysisRoot: analysisRoot ?? '' }
    } catch (cause) {
      if (cause instanceof PipelineError) throw cause
      throw new PipelineError('workspace', 'Check the profile directory permissions or configure an absolute analysis workspace directory.', { cause })
    }
  }

  private async planAnalysis(
    state: PipelineState, item: Requirement, directoryName: string | undefined, signal: AbortSignal,
  ): Promise<InitialAnalysis> {
    const repositories = selectedRepositories(state, item)
    const roots = await this.analysisDirectories(repositories.length)
    const name = repositories.length > 1 ? directoryName ?? `requirement-${item.id}` : undefined
    const workspace = await planAnalysisWorkspace(roots, repositories, name, analysisReservations(state, item.id), signal)
    return { workspace, status: 'queued', ...(workspace.kind === 'symlink' && name !== undefined ? { directoryName: name } : {}) }
  }

  /** Preview the workspace for a repository selection without reserving it.
   * @param repo - Primary checkout, or null to preview the default workspace.
   * @param relatedRepos - Distinct registered checkouts excluding the primary.
   * @param directoryName - Optional managed directory segment. A preview without a name returns the root and links.
   * @param editing - Requirement whose existing reservation should be ignored. Omit for a new requirement.
   * @param signal - Preview cancellation.
   * @returns The resolved selection and managed links, if any.
   */
  @Remote async previewAnalysis(
    repo: RepositoryId | null, relatedRepos: RepositoryId[], directoryName?: string, editing?: RequirementId, signal?: AbortSignal,
  ): Promise<AnalysisWorkspacePreview> {
    return this.owner(async () => {
      await this.available()
      const state = this.state
      const repositories = selectedRepositories(state, repositoryAssociation(state, repo, relatedRepos))
      if (editing !== undefined) {
        const { item } = repositoryEditable(state, editing)
        directoryName ??= item.analysis?.directoryName
      }
      const roots = await this.analysisDirectories(repositories.length)
      const active = signal === undefined ? this.lifetime.signal : AbortSignal.any([signal, this.lifetime.signal])
      return previewAnalysisWorkspace(roots, repositories, directoryName, analysisReservations(state, editing), active)
    })
  }

  private removeIntakeAgent(id: SessionId): void {
    this.intakeAgents.get(id)?.()
    this.intakeAgents.delete(id)
  }

  private updateIntakeAgent(agent: Agent): void {
    const eligible = this.ctx.agentPresets.composedPreset(agent.ctx) === requirementsPreset
      && !this.state.runs.some(run => run.sessionId === agent.id)
      && !this.isClosedSession(agent.id)
    if (!eligible) {
      this.removeIntakeAgent(agent.id)
      return
    }
    if (this.intakeAgents.has(agent.id)) return
    this.intakeAgents.set(agent.id, registerIntake(agent, async (draft) => {
      await this.transact('draftIntake', (state) => {
        requireCondition(this.intakeAgents.has(agent.id) && !this.isClosedSession(agent.id),
          'discussionUnavailable', 'The original requirement discussion is closed.')
        const current = state.intakeDrafts?.find(draft => draft.sessionId === agent.id)
        if (current?.edited) {
          const known = new Map(current.tasks.map(task => [JSON.stringify([task.title, task.criteria]), task]))
          for (const task of draft.tasks) known.set(JSON.stringify([task.title, task.criteria]), task)
          const merged = intakeFieldsSchema.safeParse({
            title: current.title,
            description: [...new Set([current.description, draft.description].filter(Boolean))].join('\n\n'),
            tasks: [...known.values()],
          })
          requireCondition(merged.success, 'invalid', 'Shorten the proposed additions to fit the draft limits.')
          Object.assign(current, merged.data, { revision: current.revision + 1 })
        } else {
          state.intakeDrafts = [...(state.intakeDrafts ?? []).filter(draft => draft.sessionId !== agent.id),
            { ...draft, sessionId: agent.id, revision: (current?.revision ?? 0) + 1 }]
        }
      })
    }))
  }

  /** Save the owner's edits without creating a requirement.
   * @param id - Discussion Session that produced the draft.
   * @param expected - Revision opened by the editor.
   * @param fields - Full edited draft, including any incomplete fields.
   */
  @Remote async saveIntakeDraft(id: SessionId, expected: number, fields: IntakeFields): Promise<void> {
    return this.edit('saveIntakeDraft', (state) => {
      const current = state.intakeDrafts?.find(draft => draft.sessionId === id)
      requireCondition(current && current.revision === expected, 'documentChanged', 'The draft changed. Reopen it to review the latest version.')
      const parsed = intakeFieldsSchema.safeParse(fields)
      requireCondition(parsed.success, 'invalid', 'Keep the draft within the field limits.')
      Object.assign(current, parsed.data, { edited: true, revision: current.revision + 1 })
    })
  }

  /** Register the reviewed draft and retain a link to its source discussion.
   * @param id - Discussion Session whose proposal the owner read.
   * @param expected - Revision opened by the owner.
   * @param request - Reviewed fields, workflow and explicit start choice.
   * @param signal - Cancellation before committing the requirement.
   * @returns The requirement ID, including on a repeat confirmation.
   */
  @Remote async confirmIntake(
    id: SessionId, expected: number, request: CreateWithAnalysisRequest, signal: AbortSignal,
  ): Promise<RequirementId> {
    return this.owner(async () => {
      const outcome = await this.transact('confirmIntake', async (state) => {
        const existing = state.requirements.find(item => item.intakeSessionId === id)
        if (existing) return { id: existing.id, created: false }
        const draft = state.intakeDrafts?.find(draft => draft.sessionId === id)
        requireCondition(draft && draft.revision === expected, 'documentChanged', 'The draft changed. Reopen it to review the latest version.')
        const agent = this.ctx.agents.get(id)
        requireCondition(!agent || (agent.status === 'idle' && agent.inbox.nextTurn.length === 0 && agent.inbox.nextStep.length === 0),
          'running', 'Wait for queued discussion messages before creating a requirement.')
        const active = AbortSignal.any([signal, this.lifetime.signal])
        active.throwIfAborted()
        const item = this.prepareCreation(state, { ...request, registerOnly: request.registerOnly ?? true })
        item.intakeSessionId = id
        await this.prepareFirstNode(state, item, request, active)
        state.intakeDrafts = state.intakeDrafts?.filter(draft => draft.sessionId !== id)
        return { id: item.id, created: true }
      }, result => result.created)
      if (outcome.created) this.removeIntakeAgent(id)
      this.pump()
      return outcome.id
    })
  }

  /** Save a requirement and its queued technical analysis in one revision.
   * @param request - Requirement, repository and design choices. The profile defaults determine whether to reserve an analysis workspace.
   * @param signal - Request cancellation before the requirement is committed.
   * @returns ID of the committed requirement.
   */
  @Remote async createWithAnalysis(request: CreateWithAnalysisRequest, signal: AbortSignal): Promise<RequirementId> {
    return this.edit('createWithAnalysis', async (state) => {
      const active = AbortSignal.any([signal, this.lifetime.signal])
      const item = this.prepareCreation(state, request)
      await this.prepareFirstNode(state, item, request, active)
      return item.id
    })
  }

  private prepareCreation(state: PipelineState, request: CreateWithAnalysisRequest, legacyPriority = false): Requirement {
    const { title, description, repo, relatedRepos, tasks, priority } = request
    const association = repositoryAssociation(state, repo, relatedRepos)
    const item = prepareRequirement(title, description, association, tasks, legacyPriority ? undefined : priority)
    requireCondition(isSafePathSegment(item.title, 200), 'invalid', 'Use a requirement name that is valid as a directory name.')
    item.flow = { ...state.defaults ?? defaultPipelineDefaults }
    pinWorkflow(state, item, request.workflow)
    if (offersDesign(state, item.workflow)) {
      item.flow.designMode = request.designMode ?? 'interactive'
    } else {
      requireCondition(request.designMode === undefined, 'invalid', 'Choose a workflow with a design discussion before setting a design mode.')
    }
    if (request.registerOnly) item.registered = true
    state.requirements.push(item)
    return item
  }

  private async prepareFirstNode(
    state: PipelineState, item: Requirement, request: CreateWithAnalysisRequest, signal: AbortSignal,
  ): Promise<void> {
    if (item.stage === 'analysis' && standardDelivery(item.workflow)) {
      item.analysis = await this.planAnalysis(state, item, request.directoryName, signal)
    }
    signal.throwIfAborted()
  }

  private async prepareRows(state: PipelineState, requests: CreateWithAnalysisRequest[], commit: boolean): Promise<CreationRow[]> {
    requireCondition(requests.length > 0 && requests.length <= 30, 'invalid', 'Import between one and thirty requirements.')
    const titleKey = (title: string) => title.trim().normalize('NFKC').toLowerCase()
    const seen = new Set(state.requirements.map(item => titleKey(item.title)))
    const rows: CreationRow[] = []
    for (const [index, request] of requests.entries()) {
      const title = request.title.trim()
      const key = titleKey(title)
      if (seen.has(key)) {
        rows.push({ index, title, status: 'duplicate' })
        continue
      }
      const before = state.requirements.length
      try {
        const item = this.prepareCreation(state, { ...request, registerOnly: request.registerOnly ?? true })
        await this.prepareFirstNode(state, item, request, this.lifetime.signal)
        seen.add(key)
        const row: CreationRow = { index, title, status: commit ? 'created' : 'ready', stage: item.stage }
        if (commit) row.id = item.id
        rows.push(row)
      } catch (cause) {
        if (!(cause instanceof PipelineError) || cause.reason === 'storage') throw cause
        state.requirements.length = before
        rows.push({ index, title, status: cause.reason === 'workspace' ? 'workspace' : 'invalid' })
      }
    }
    return rows
  }

  /** Validate batch rows, including duplicate titles and workspace choices, without dispatching.
   * @param requests - Candidate rows. Omission of registerOnly holds a batch row for explicit start.
   * @returns Per-row results and the revision used for validation.
   */
  @Remote async previewCreation(requests: CreateWithAnalysisRequest[]): Promise<CreationPreview> {
    return this.owner(() => this.transact('previewCreation', async state => ({
      revision: state.revision, rows: await this.prepareRows(state, requests, false),
    }), () => false))
  }

  /** Commit valid rows together after rechecking the preview revision.
   * @param requests - Rows shown in the preview.
   * @param revision - Revision returned by previewCreation.
   * @returns Created IDs and individual reasons for skipped rows.
   */
  @Remote async importRequirements(requests: CreateWithAnalysisRequest[], revision: number): Promise<CreationRow[]> {
    return this.edit('importRequirements', (state) => {
      requireCondition(state.revision === revision, 'documentChanged', 'The board changed. Preview the import again.')
      return this.prepareRows(state, requests, true)
    })
  }

  /** Pause or resume all automatic reservations. Manual actions and current work remain available.
   * @param paused - Whether to hold automatic work, including scheduled stages.
   */
  @Remote async pauseAutomation(paused: boolean): Promise<void> {
    await this.edit('pauseAutomation', (state) => { state.paused = paused })
  }

  /** Release a registered requirement to the normal board policy.
   * @param id - Requirement held after import.
   */
  @Remote async startRegistered(id: RequirementId): Promise<void> {
    await this.edit('startRegistered', (state) => { delete editable(state, id).registered })
  }

  /** List the current Host's advertised model and reasoning options.
   * @param signal - Cancel catalog discovery.
   * @returns Model routes, reasoning efforts and unavailable provider IDs.
   */
  @Remote async modelCatalog(signal: AbortSignal): Promise<PipelineModelCatalog> {
    return this.owner(() => discoverModels(this.ctx, AbortSignal.any([signal, this.lifetime.signal])))
  }

  /** Save a named role and its prompt bindings, model override and additional tool restrictions.
   * @param profile - Complete profile at its current revision, or revision zero for a new role.
   */
  @Remote async saveRole(profile: RoleProfile): Promise<void> {
    await this.edit('saveRole', async (state) => {
      storeRoleProfile(state, profile)
      if (profile.model) await verifyModel(this.ctx, profile.model, true, this.lifetime.signal)
    })
  }

  /** Save an editable draft or publish a validated immutable workflow version.
   * @param edit - Draft and the last observed template revision, or null ID to create a template.
   * @returns The template identity.
   */
  @Remote async saveWorkflow(edit: WorkflowEdit): Promise<WorkflowId> {
    return this.edit('saveWorkflow', async (state) => {
      const id = saveWorkflow(state, edit)
      if (edit.publish) {
        for (const node of edit.definition.nodes) {
          if (node.model) await verifyModel(this.ctx, node.model, true, this.lifetime.signal)
        }
      }
      return id
    })
  }

  /** Disable a template for new requirements while retaining all published versions.
   * @param id - Template to update.
   * @param disabled - Whether to remove it from new requirements.
   */
  @Remote async disableWorkflow(id: WorkflowId, disabled: boolean): Promise<void> {
    await this.edit('disableWorkflow', (state) => {
      const template = state.workflows?.find(value => value.id === id)
      requireCondition(template && (!disabled || id !== state.defaultWorkflow?.template), 'invalid', 'Choose a different default first.')
      template.disabled = disabled
      template.revision++
    })
  }

  /** Select the published workflow pinned by subsequent creations and imports.
   * @param reference - Enabled template and version.
   */
  @Remote async setDefaultWorkflow(reference: WorkflowReference): Promise<void> {
    await this.edit('setDefaultWorkflow', (state) => { state.defaultWorkflow = selectedWorkflow(state, reference).reference })
  }

  /** Simulate a workflow without creating Agents or reserving repositories.
   * @param definition - Serializable editor draft.
   * @param input - Routing inputs and negative outcomes.
   * @returns Ordered node activations or a validation issue.
   */
  @Remote async simulateWorkflow(definition: WorkflowDefinition, input: SimulationInput): Promise<SimulationResult> {
    return this.owner(() => simulateWorkflow(definition, input, { state: this.state, source: 'draft' }))
  }

  /** Map an idle requirement to a compatible published node and hold for manual resumption.
   * @param request - Source visit, destination and owner explanation.
   */
  @Remote async migrateWorkflow(request: WorkflowMigration): Promise<void> {
    await this.edit('migrateWorkflow', (state) => { migrateRequirement(state, request) })
  }

  /** Save defaults for newly created requirements.
   * @param defaults - Default analysis and audit choices.
   */
  @Remote async setDefaults(defaults: PipelineDefaults): Promise<void> {
    await this.edit('setDefaults', (state) => {
      const parsed = defaultsSchema.safeParse(defaults)
      requireCondition(parsed.success, 'invalid', 'Select valid workflow defaults.')
      state.defaults = parsed.data
    })
  }

  /** Save scheduler limits without interrupting work already reserved.
   * @param concurrency - Global and stage limits.
   */
  @Remote async setConcurrency(concurrency: PipelineConcurrency): Promise<void> {
    await this.edit('setConcurrency', (state) => {
      const parsed = concurrencySchema.safeParse(concurrency)
      requireCondition(parsed.success, 'invalid', 'Set whole-number limits within capacity and keep development and rework at one slot.')
      state.concurrency = parsed.data
    })
  }

  /** Save a daily rule or a one-time action on an automatic stage for the profile owner.
   * @param request - Action, frequency and time in an explicit named time zone. One-time actions require a future local date.
   * @throws Invalid, duplicate or out-of-range schedules are refused without a write.
   */
  @Remote async addSchedule(request: PipelineScheduleRequest): Promise<void> {
    await this.edit('addSchedule', (state) => { addScheduleRule(state, request, Date.now()) })
  }

  /** Remove a schedule for the profile owner without changing the stage's live setting.
   * @param id - A saved rule ID, including a missed one-time rule.
   * @throws An already consumed one-time rule or a removed rule is reported as missing.
   */
  @Remote async removeSchedule(id: string): Promise<void> {
    await this.edit('removeSchedule', (state) => { removeScheduleRule(state, id) })
  }

  /** Change a requirement's place in the automatic queue without interrupting active runs.
   * @param id - An unfinished requirement.
   * @param priority - Relative priority to use at the next reservation.
   */
  @Remote async setPriority(id: RequirementId, priority: Priority): Promise<void> {
    await this.edit('setPriority', (state) => { requirementAt(state, id).priority = priority })
  }

  /** Exclude a requirement from automatic starts while letting the current invocation finish.
   * @param id - An unfinished requirement.
   * @param excluded - True to start new runs manually, false to restore the stage's start policy.
   */
  @Remote async setAutoExcluded(id: RequirementId, excluded: boolean): Promise<void> {
    await this.edit('setAutoExcluded', (state) => { requirementAt(state, id).autoExcluded = excluded })
  }

  /** Replace repository associations before the first claim, or bind a checkout after a repository-free analysis.
   * @param id - Unfinished requirement.
   * @param repo - Primary checkout, or null to clear the selection before a claim.
   * @param relatedRepos - Distinct registered checkouts excluding the primary.
   * @param directoryName - Directory segment for a managed workspace. Omit it to retain the previous segment if applicable.
   */
  @Remote async setRepositories(
    id: RequirementId, repo: RepositoryId | null, relatedRepos: RepositoryId[], directoryName?: string,
  ): Promise<void> {
    const closed = await this.edit('setRepositories', async (state) => {
      const { item, hasHistory } = repositoryEditable(state, id)
      const analysis = item.analysis
      const association = repositoryAssociation(state, repo, relatedRepos)
      item.repo = association.repo
      if (association.relatedRepos === undefined) delete item.relatedRepos
      else item.relatedRepos = association.relatedRepos
      if (!hasHistory && analysis?.status === 'queued') {
        item.analysis = await this.planAnalysis(state, item, directoryName ?? analysis.directoryName, this.lifetime.signal)
      }
      const discussion = state.runs.find(run => run.item === id && openDiscussion(run))
      if (!discussion) return undefined
      requireCondition(!holdsCheckout(discussion) && discussion.repo === null, 'running', 'Finish the current discussion reply first.')
      discussion.discussionOpen = false
      discussion.ended = Date.now()
      return discussion.sessionId as SessionId
    })
    if (closed) await this.releaseDiscussion(closed)
  }

  /** Add a subtask and its acceptance criterion.
   * @param id - Requirement to update.
   * @param title - Subtask title.
   * @param criteria - Observable acceptance criterion.
   */
  @Remote async addCriterion(id: RequirementId, title: string, criteria: string): Promise<void> {
    await this.edit('addCriterion', (state) => {
      const item = editable(state, id)
      requireCondition(!item.workflow?.groups.some(group => !group.closed),
        'blocked', 'Finish or roll back active parallel branches before changing shared criteria.')
      requireCondition(item.tasks.length < MAX_SUBTASKS, 'invalid', 'A requirement can have up to 50 subtasks.')
      item.tasks.push({ title: text(title, 200), criteria: text(criteria, 2_000) })
      if (item.analysis?.status === 'queued') {
        requireCondition(item.analysis.retryOf === undefined, 'running', 'Wait for the queued technical analysis retry before adding acceptance criteria.')
      } else if (!state.runs.some(run => run.item === id && openDiscussion(run))) {
        const cursor = item.workflow
        requireCondition(cursor, 'missing', 'Restore the pinned workflow before changing the criteria.')
        const active = cursor.nodes.filter(node => node.status === 'active')
        for (const visit of active) {
          visit.status = 'invalidated'
          cursor.nodes.push({ nodeId: visit.nodeId, status: 'active', visit: ++cursor.lastVisit, parents: visit.parents, path: visit.path })
        }
        for (const run of state.runs) {
          if (run.item === id && run.reviewId && active.some(node => node.visit === run.visit)) run.approval = 'invalidated'
        }
        selectActive(state, item, cursor)
      }
    })
  }

  /** Block a requirement or clear its blocking reason.
   * @param id - Requirement to update.
   * @param reason - Blocking reason, or null to unblock.
   */
  @Remote async block(id: RequirementId, reason: string | null): Promise<void> {
    await this.edit('block', (state) => { editable(state, id).block = reason === null ? '' : text(reason, 1_000) })
  }

  /** Resolve a human approval node against the exact board revision shown to its owner.
   * @param id - Requirement under review.
   * @param visit - Specific active workflow visit.
   * @param revision - Board revision containing the reviewed criteria and document revisions.
   * @param accepted - Whether to advance along the pass route.
   * @param reason - Evidence reviewed and owner's conclusion.
   */
  @Remote async decideHuman(id: RequirementId, visit: number, revision: number, accepted: boolean, reason: string): Promise<void> {
    await this.edit('decideHuman', (state) => {
      this.requireNoRollback(id)
      requireCondition(revision === state.revision, 'documentChanged', 'Reopen the review to see the updated inputs.')
      reviewHuman(state, atVisit(state, requirementAt(state, id), visit), accepted, reason)
    })
  }

  /** Review the exact result and document versions displayed to the owner.
   * @param request - Current visit, report token, disposition and explanation.
   */
  @Remote async review(request: ReviewRequest): Promise<void> {
    await this.edit('review', async (state) => {
      const parsed = reviewSchema.safeParse(request)
      requireCondition(parsed.success, 'invalid', 'Choose a result and a review action.')
      const { id, runId, action } = parsed.data
      this.requireNoRollback(id)
      const item = atVisit(state, requirementAt(state, id), request.visit)
      const run = state.runs.find(entry => entry.item === id && entry.id === runId)
      requireCondition(run?.reviewId === request.reviewId && run, 'documentChanged', 'Reopen the current review.')
      if (action === 'approve' || action === 'waive') {
        if (action === 'approve' && nodeFor(state, item)?.evidence?.some(kind => kind !== 'tests')) {
          const repositories = (run.repositories ?? (run.repo ? [run.repo] : [])).map(repo => repositoryAt(state, repo))
          requireCondition(!repositories.some(value => repositoryBusy(state, value.id)), 'running', 'Wait until the checkout is idle.')
          const latest = await this.observeEvidence(item, run, repositories, this.lifetime.signal)
          const facts = (values: DeliveryEvidence[]) => values.map(({ at: _at, ...value }) => value)
          requireCondition(JSON.stringify(facts(latest)) === JSON.stringify(facts(run.delivery ?? [])),
            'documentChanged', 'Delivery evidence changed. Refresh and review the current report.')
        }
        for (const target of run.archiveTargets ?? []) {
          const markdown = await readRevision(pipelineHome(this.ctx), run, target)
          requireCondition(markdown?.trim(), 'result', 'Save the missing node archive or run the node again.')
        }
      }
      decide(state, item, parsed.data, 'owner')
    })
  }

  private requireNoRollback(id: RequirementId): void {
    requireCondition(!this.rollingBack.has(id), 'running', 'Wait for the stage rollback to finish.')
  }

  private planRollback(state: PipelineState, id: RequirementId): RollbackPlan {
    const item = state.requirements.find(entry => entry.id === id)
    requireCondition(item, 'missing', 'The requirement could not be found.')
    const inputs = predecessors(state, item)
    const legacy = standardDelivery(item.workflow)
    const to = inputs[0]?.stage ?? (legacy ? rollbackDestination(item) : undefined)
    requireCondition(to, 'invalid', 'Technical analysis is the first stage.')
    const entryVisit = item.transitions?.findLast(entry => entry.stage === item.stage)?.visit ?? item.visit
    const runs = state.runs.filter(run => run.item === id && run.stage === item.stage && run.visit >= entryVisit && run.visit <= item.visit)
    const checkpoints = new Map<RepositoryId, string>()
    for (const run of runs) {
      for (const { repo, commit } of run.gitCheckpoints ?? []) if (!checkpoints.has(repo)) checkpoints.set(repo, commit)
    }
    const branch = `dsh-recovery/${id}-${item.visit}`
    const branches = [...checkpoints].map(([repo, commit]) => ({ repo, commit, branch, path: repositoryAt(state, repo).path }))
    return { from: item.stage, to, visit: item.visit, branches, ...(inputs.length ? { predecessors: inputs } : {}),
      running: runs.some(run => run.status === 'running' || openDiscussion(run)) }
  }

  /** Preview the previous workflow stage and its available commit recovery points.
   * @param id - Requirement being considered for rollback.
   * @returns Previous stage, current visit and recorded Git checkpoints.
   */
  @Remote async previewRollback(id: RequirementId): Promise<RollbackPlan> {
    return this.owner(async () => { await this.available(); return this.planRollback(this.state, id) })
  }

  /** Create local recovery branches from the checkpoints shown in the rollback preview.
   * @param id - Requirement whose current visit supplies the checkpoints.
   * @param visit - Visit captured by the preview.
   */
  @Remote async prepareRollbackGit(id: RequirementId, visit: number): Promise<void> {
    await this.owner(() => this.transact('prepareRollbackGit', async (state) => {
      this.requireNoRollback(id)
      const plan = this.planRollback(state, id)
      requireCondition(plan.visit === visit && plan.branches.length, 'invalid', 'Refresh the rollback preview for Git checkpoints.')
      requireCondition(plan.branches.every(branch => !repositoryBusy(state, branch.repo)), 'running', 'Wait for the checkout to become idle.')
      for (const { path, branch, commit } of plan.branches) await createRecoveryBranch(path, branch, commit, this.lifetime.signal)
    }, () => false))
  }

  /** Cancel current work and roll the requirement back to its previous stage.
   * @param id - Requirement to move back.
   * @param visit - Current visit shown in the rollback preview.
   * @param reason - Optional reason shown in the stage history.
   * @param target - One of the predecessor visits shown in the preview.
   */
  @Remote async rollbackStage(id: RequirementId, visit: number, reason: string, target?: number): Promise<void> {
    await this.owner(async () => {
      const explanation = text(reason, 4_000, true)
      await this.transact('rollbackStage', (state) => {
        this.requireNoRollback(id)
        const plan = this.planRollback(state, id)
        requireCondition(plan.visit === visit && (target === undefined || plan.predecessors?.some(value => value.visit === target)),
          'invalid', 'Refresh the rollback preview because the requirement changed stages.')
        this.rollingBack.add(id)
      }, () => false)
      try {
        const records = this.state.runs.filter(run => run.item === id && (openDiscussion(run) || run.status === 'running'))
        const stopping = records.flatMap(run => this.invocationControllers.get(run.id) ?? [])
        for (const active of stopping) active.controller.abort()
        await Promise.all(stopping.map(active => active.task))
        for (const run of records.filter(record => record.turnActive)) {
          const agent = this.discussionHandles.get(run.sessionId as SessionId)?.agent
          if (agent) {
            agent.cancel({ kind: 'user' })
            await this.releaseTurn(agent)
          }
        }
        const closed = await this.transact('rollbackStage', (state) => {
          const plan = this.planRollback(state, id)
          requireCondition(plan.visit === visit, 'invalid', 'Refresh the rollback preview because the requirement changed stages.')
          const item = invocable(state, id)
          const sessions: SessionId[] = []
          for (const run of state.runs) {
            if (run.item !== id || !openDiscussion(run)) continue
            run.discussionOpen = false
            run.ended = Date.now()
            sessions.push(run.sessionId as SessionId)
          }
          if (plan.to === 'analysis' && item.analysis) {
            const { workspace, directoryName } = item.analysis
            item.analysis = { workspace, status: 'queued', ...(directoryName === undefined ? {} : { directoryName }) }
          }
          const predecessor = target ?? plan.predecessors?.[0]?.visit
          if (item.workflow && predecessor !== undefined) reopenVisit(state, item, predecessor, explanation)
          else {
            requireCondition(item.workflow && standardDelivery(item.workflow),
              'invalid', 'No earlier visit exists in the current workflow.')
            enterStage(item, plan.to, 'owner')
            for (const node of item.workflow.nodes) if (node.status === 'active') node.status = 'invalidated'
            item.workflow.lastVisit = item.visit
            item.workflow.nodes.push({ nodeId: plan.to, visit: item.visit, parents: [], path: [], status: 'active', held: true })
          }
          const transition = item.transitions?.at(-1)
          if (transition) {
            transition.rollback = true
            if (explanation) transition.reason = explanation
          }
          item.manualResume = true
          item.block = ''
          item.feedback = explanation
          return sessions
        })
        const cleanup = await Promise.allSettled(closed.map(id => this.releaseDiscussion(id)))
        for (const entry of cleanup) if (entry.status === 'rejected') this.ctx.logger.warn('requirements pipeline: could not release rolled-back discussion', entry.reason)
      } finally {
        this.rollingBack.delete(id)
        this.pump()
      }
    })
  }

  /** Create a role function, or append a version to it.
   * @param template - Role-function identifier.
   * @param prompt - New prompt text.
   */
  @Remote async saveTemplate(template: string, prompt: string): Promise<void> {
    await this.edit('saveTemplate', (state) => {
      requireCondition(/^[a-z][a-z0-9-]{0,79}$/u.test(template), 'invalid', 'Use a role-function ID such as technical-analysis.')
      const existing = state.templates.find(entry => entry.id === template)
      const content = text(prompt, 16_000)
      if (existing) existing.versions.push({ version: (existing.versions.at(-1)?.version ?? 0) + 1, prompt: content })
      else state.templates.push({ id: template, versions: [{ version: 1, prompt: content }] })
    })
  }

  /** Set an automatic stage for every non-excluded requirement on the board.
   * @param stage - Stage eligible for automatic execution.
   * @param enabled - Enabling resumes a drained lane.
   */
  @Remote async setStageAutomatic(stage: AutomaticMilestone, enabled: boolean): Promise<void> {
    await this.edit('setStageAutomatic', (state) => {
      requireCondition(automaticMilestones.includes(stage), 'invalid', 'Select a pipeline milestone.')
      if (enabled) startAutomaticStage(state, stage)
      else state.stageAutomation = (state.stageAutomation ?? []).filter(entry => entry !== stage)
    })
  }

  /** Set a stage's default prompt. Choosing an alternative moves the previous default into its place.
   * @param stage - Stage whose role is configured.
   * @param trigger - Trigger to configure.
   * @param binding - Latest version of the selected prompt.
   */
  @Remote async bindRole(stage: ActiveStage, trigger: Trigger, binding: Binding): Promise<void> {
    await this.edit('bindRole', (state) => {
      const role = Object.hasOwn(state.roles, stage) ? state.roles[stage] : undefined
      requireCondition(role && Object.hasOwn(role.calls, trigger), 'invalid', 'This role trigger is unavailable.')
      requireLatestPrompt(state, binding)
      const profile = state.roleProfiles?.find(value => value.id === stage)
      role.calls[trigger] = { ...binding }
      if (profile) {
        const alternatives = profile.alternatives?.[trigger]
        const previous = profile.calls[trigger]
        if (alternatives && previous) {
          const index = alternatives.findIndex(entry => entry.template === binding.template)
          if (index !== -1) alternatives[index] = previous
        }
        profile.calls[trigger] = { ...binding }
        profile.revision++
      }
    })
  }

  /** List immutable document versions across all visits to one node.
   * @param id - Requirement that owns the document.
   * @param nodeId - Document identifier.
   * @returns Revisions ordered by invocation and then by edit.
   */
  @Remote async documentHistory(id: RequirementId, nodeId: string): Promise<DocumentVersion[]> {
    return this.owner(async () => {
      await this.available()
      return this.state.runs.filter(run => run.item === id).flatMap((run) => {
        const document = run.documents?.find(entry => entry.nodeId === nodeId)
        if (!document) return []
        return (run.revisions ?? []).filter(entry => entry.nodeId === nodeId).map(entry => ({
          ...entry, runId: run.id, visit: run.visit, fileName: document.fileName,
        }))
      })
    })
  }

  /** Read an exact historical Markdown version and verify its recorded digest.
   * @param id - Requirement owning the archive.
   * @param runId - Historical invocation.
   * @param nodeId - Document identifier.
   * @param revision - Immutable file version.
   * @returns The verified file body.
   */
  @Remote async documentRevision(id: RequirementId, runId: RunId, nodeId: string, revision: RevisionId): Promise<string> {
    return this.owner(async () => {
      await this.available()
      const run = this.state.runs.find(value => value.id === runId && value.item === id)
      const document = run?.documents?.find(value => value.nodeId === nodeId)
      requireCondition(run && document, 'missing', 'The archived file could not be found.')
      const body = await readRevision(pipelineHome(this.ctx), run, document, revision)
      requireCondition(body !== null, 'missing', 'The selected revision is unavailable.')
      return body
    })
  }

  /** Associate an owner-selected PR or MR with a registered checkout. The pipeline only reads its status.
   * @param id - Current requirement.
   * @param repo - Checkout whose commit must match the request head.
   * @param url - Credential-free change request URL or null to unlink.
   */
  @Remote async linkChangeRequest(id: RequirementId, repo: RepositoryId, url: string | null): Promise<void> {
    await this.edit('linkChangeRequest', (state) => {
      const item = editable(state, id)
      requireCondition(item.repo === repo || item.relatedRepos?.includes(repo), 'invalid', 'Select a linked checkout.')
      item.changeRequests = (item.changeRequests ?? []).filter(entry => entry.repo !== repo)
      if (url !== null) item.changeRequests.push({ repo, url: canonicalChangeRequest(this.ctx, url.trim()) })
      for (const run of state.runs) {
        if (run.item !== id || !run.reviewId || run.approval !== 'pending') continue
        run.reviewId = randomUUID() as ReviewId
        for (const entry of run.delivery ?? []) if (entry.repo === repo) delete entry.forge
      }
    })
  }

  private async observeEvidence(item: Requirement, run: Run, repositories: Repository[], signal: AbortSignal): Promise<DeliveryEvidence[]> {
    const active = AbortSignal.any([signal, AbortSignal.timeout(this.config.forgeTimeoutMs ?? 30_000)])
    try { return await collectDelivery(this.ctx, item, run, repositories, active) }
    catch (cause) {
      signal.throwIfAborted()
      this.ctx.logger.warn('requirements pipeline: delivery evidence timed out', cause)
      return (run.delivery ?? []).map(value => ({ ...value, stale: true }))
    }
  }

  /** Refresh evidence on the current invocation without running the Agent again.
   * @param id - Current requirement.
   * @param runId - Invocation with a pending decision.
   * @param signal - Cancel a slow Forge provider.
   */
  @Remote async refreshEvidence(id: RequirementId, runId: RunId, signal: AbortSignal): Promise<void> {
    await this.edit('refreshEvidence', async (state) => {
      const run = state.runs.find(value => value.item === id && value.id === runId)
      requireCondition(run?.approval === 'pending' && run.status === 'success', 'result', 'Select a pending report.')
      const item = atVisit(state, requirementAt(state, id), run.visit)
      const repositories = (run.repositories ?? (run.repo ? [run.repo] : [])).map(repo => repositoryAt(state, repo))
      requireCondition(!repositories.some(value => repositoryBusy(state, value.id)), 'running', 'Wait until the checkout is idle.')
      run.delivery = await this.observeEvidence(item, run, repositories, AbortSignal.any([signal, this.lifetime.signal]))
      run.reviewId = randomUUID() as ReviewId
      if (canAutoApprove(state, item, run)) {
        for (const document of run.archiveTargets ?? []) {
          const markdown = await readRevision(pipelineHome(this.ctx), run, document)
          requireCondition(markdown?.trim(), 'result', 'Restore the missing report before refreshing evidence.')
        }
        decide(state, item, decisionFor(run, 'approve'), 'automatic')
      }
    })
  }

  private resolveDocument(state: PipelineState, id: RequirementId, nodeId: string, runId: RunId): ArchivedDocument {
    const item = state.requirements.find(entry => entry.id === id)
    requireCondition(item, 'missing', 'The requirement could not be found.')
    const runs = state.runs.filter(run => run.item === id)
    const document = archivedDocuments(item, runs).find(entry => entry.nodeId === nodeId)
    requireCondition(document?.runId === runId, 'documentChanged', 'The node now points to a different archived file.')
    return document
  }

  /** Read the current node's archived Markdown.
   * @param id - Requirement that owns the file.
   * @param nodeId - Workflow node whose archive is open.
   * @param runId - Run selected by the document tab.
   * @returns Markdown from the file or a saved owner edit, or null if there is no archived content.
   */
  @Remote async readDocument(id: RequirementId, nodeId: string, runId: RunId): Promise<string | null> {
    return this.owner(async () => {
      await this.available()
      const document = this.resolveDocument(this.state, id, nodeId, runId)
      const run = this.state.runs.find(entry => entry.id === runId)
      requireCondition(run, 'missing', 'The document invocation was removed.')
      return readRevision(pipelineHome(this.ctx), run, document)
    })
  }

  /** Replace a node's archived Markdown if it still matches the editor's starting content.
   * @param id - Requirement that owns the file.
   * @param nodeId - Workflow node whose archive is open.
   * @param runId - Run selected by the document tab.
   * @param expected - Markdown read when editing began, or null if the file did not exist.
   * @param markdown - Replacement Markdown, including its original whitespace.
   */
  @Remote async saveDocument(id: RequirementId, nodeId: string, runId: RunId, expected: string | null, markdown: string): Promise<void> {
    await this.owner(() => this.transact('saveDocument', async (state) => {
      const document = this.resolveDocument(state, id, nodeId, runId)
      const run = state.runs.find(entry => entry.id === runId)
      requireCondition(run, 'missing', 'The document invocation was removed.')
      const dependents = new Set([run.id])
      for (const candidate of state.runs) {
        if (candidate.item !== id || !candidate.inputs?.some(input => dependents.has(input.runId))) continue
        requireCondition(!holdsCheckout(candidate) && !openDiscussion(candidate), 'running', 'Finish dependent work before changing its inputs.')
        dependents.add(candidate.id)
        if (candidate.reviewId) {
          candidate.reviewId = randomUUID() as ReviewId
          candidate.approval = 'invalidated'
        }
      }
      await appendRevision(pipelineHome(this.ctx), run, document, expected, markdown)
      if (run.reviewId) {
        run.reviewId = randomUUID() as ReviewId
        run.approval = 'invalidated'
      }
    }))
  }

  private async attachWorkspace(session: SessionId, cwd: string, title?: string): Promise<void> {
    const registry = this.ctx.get('workspaceRegistry')
    if (!registry) return
    try {
      const workspace = await registry.create(cwd, title)
      await workspace.attachSession(session)
    } catch (cause) {
      throw new PipelineError('workspace', `Could not group the Session under ${cwd}. Check that the directory is accessible.`, { cause })
    }
  }

  /** Group an existing pipeline Session using the directory recorded in its header.
   * @param id - Session linked to a saved invocation in this pipeline.
   * @param signal - Cancellation while looking up the Session.
   */
  @Remote async groupSession(id: SessionId, signal: AbortSignal): Promise<void> {
    return this.owner(async () => {
      await this.available()
      const run = this.state.runs.find(entry => entry.sessionId === id)
      if (!run && this.state.requirements.some(item => item.intakeSessionId === id)) return
      requireCondition(run, 'missing', 'The pipeline Session could not be found.')
      if (!this.ctx.get('workspaceRegistry')) return
      const stored = await this.ctx.get('sessionPersistence')?.stat(id, { signal })
      const cwd = stored?.header.cwd
      requireCondition(cwd, 'workspace', 'The Session working directory could not be found.')
      const item = this.state.requirements.find(entry => entry.id === run.item)
      const primary = this.state.repositories.find(repo => repo.id === run.repo)
      signal.throwIfAborted()
      await this.attachWorkspace(id, cwd, run.repositories && cwd !== primary?.path ? item?.title : undefined)
    })
  }

  private isClosedSession(id: SessionId): boolean {
    const run = this.state.runs.findLast(entry => entry.sessionId === id)
    return run ? closedSession(run) : this.state.closedSessions?.includes(id) === true
      || this.state.requirements.some(item => item.intakeSessionId === id)
  }

  private requireResumableSession(id: SessionId): void {
    const run = this.state.runs.findLast(entry => entry.sessionId === id)
    if (this.isClosedSession(id)) throw new PipelineError('discussionUnavailable', 'This pipeline Session is closed. Start a new Session from the requirement card.')
    if (run && openDiscussion(run) && run.status !== 'running' && !this.discussionResumes.has(id)) {
      throw new PipelineError('discussionUnavailable', 'Open this active discussion from its requirement card to restore it.')
    }
  }

  private currentDiscussion(state: PipelineState, id: SessionId): { item: Requirement; run: Run } {
    const run = state.runs.findLast(entry => entry.sessionId === id)
    requireCondition(run && openDiscussion(run), 'discussionUnavailable', 'This discussion has ended. Open a new one from the card.')
    this.requireNoRollback(run.item)
    const item = atVisit(state, requirementAt(state, run.item), run.visit)
    requireCondition(item.stage === run.stage && item.visit === run.visit, 'discussionUnavailable', 'This discussion no longer belongs to the current node.')
    return { item, run }
  }

  private async claimTurn(id: SessionId): Promise<boolean> {
    return this.transact('claimTurn', async (state) => {
      const { item, run } = this.currentDiscussion(state, id)
      if (run.turnActive || run.status === 'running') return true
      const repositories = selectedRepositories(state, run.repo === null ? { repo: null } : {
        repo: run.repo, relatedRepos: (run.repositories ?? []).filter(other => other !== run.repo),
      })
      if (item.block || !hasCapacity(state, run.stage) || repositories.some(repo => repositoryBusy(state, repo.id))) {
        run.turnIssue = 'busy'
        return false
      }
      if (!await this.verifyBaseline(run, repositories)) {
        run.turnIssue = 'changed'
        return false
      }
      run.turnActive = true
      delete run.turnIssue
      return true
    })
  }

  private async verifyBaseline(run: Run, repositories: Repository[]): Promise<boolean> {
    if (!repositories.length) return true
    if (run.baseline?.length !== repositories.length) return false
    try {
      const actual = await checkoutIdentities(repositories, this.lifetime.signal)
      return actual.every(identity => run.baseline?.some(before => before.repo === identity.repo
        && before.branch === identity.branch && before.commit === identity.commit))
    } catch (cause) {
      this.lifetime.signal.throwIfAborted()
      this.ctx.logger.warn('requirements pipeline: cannot verify the discussion checkout', cause)
      return false
    }
  }

  private trackRelease(agent: Agent): void {
    const task = this.releaseTurn(agent)
    this.tasks.add(task)
    void task.then(() => { this.tasks.delete(task) }, (cause: unknown) => {
      this.tasks.delete(task)
      if (!this.lifetime.signal.aborted) this.ctx.logger.error('requirements pipeline: could not release the discussion checkout', cause)
    })
  }

  private async releaseTurn(agent: Agent): Promise<void> {
    await waitForPipelineIdle(this.ctx, agent)
    const released = await this.transact('releaseTurn', (state) => {
      const run = state.runs.findLast(entry => entry.sessionId === agent.id)
      if (!run?.turnActive || agent.status !== 'idle') return false
      delete run.turnActive
      return true
    }, Boolean, true)
    if (released) this.pump()
  }

  private async releaseDiscussion(id: SessionId): Promise<void> {
    await this.discussionResumes.get(id)?.catch(() => undefined)
    const handle = this.discussionHandles.get(id)
    if (!handle) return
    try { await handle.dispose() }
    finally { this.discussionHandles.delete(id) }
  }

  private async ensureDiscussionAgent(id: SessionId): Promise<DiscussionHandle> {
    await this.available()
    const { run } = this.currentDiscussion(this.state, id)
    requireCondition(run.status === 'success', 'running', 'Wait until the discussion is ready.')
    const active = this.discussionHandles.get(id)
    if (active) return active
    const pending = this.discussionResumes.get(id)
    if (pending) return pending
    const signal = this.lifetime.signal
    const resume = (async () => {
      const stored = await this.ctx.get('sessionPersistence')?.stat(id, { signal })
      requireCondition(stored, 'discussionUnavailable', 'The discussion history could not be found.')
      if (run.execution) await verifyModel(this.ctx, run.execution.model, run.execution.source !== 'host', signal)
      const preset = (await this.ctx.agentPresets.resolve(run.execution?.preset ?? stored.header.agentPreset)).id
      this.currentDiscussion(this.state, id)
      const handle = await this.ctx.agents.resume({
        resumeSessionId: id, signal,
        agentOptions: run.execution ? agentSelection(run.execution.model) : this.ctx.agentDefaultModel.currentSelection(),
        setup: async (agentContext) => { await this.ctx.agentPresets.mount(agentContext, preset) },
      })
      try {
        await restoreInputReader(handle.agent, run, this.state)
        this.currentDiscussion(this.state, id)
        this.discussionHandles.set(id, handle)
        return handle
      } catch (cause) {
        await handle.dispose()
        throw cause
      }
    })()
    this.discussionResumes.set(id, resume)
    try { return await resume }
    finally { this.discussionResumes.delete(id) }
  }

  /** Open or create the current design or acceptance discussion from its requirement card.
   * @param id - Requirement currently in a discussion stage.
   * @param visit - Optional specific branch visit.
   * @returns Session identity to open in the workspace.
   */
  @Remote async openDesignDiscussion(id: RequirementId, visit?: number): Promise<SessionId> {
    return this.owner(async () => {
      const persistence = this.ctx.get('sessionPersistence')
      requireCondition(persistence, 'discussionUnavailable', 'Pipeline discussions need profile session storage.')
      const selection = await this.transact('openDesignDiscussion', async (state) => {
        this.requireNoRollback(id)
        const root = requirementAt(state, id)
        const item = atVisit(state, root, visit ?? root.visit)
        requireCondition(discussionStage(item.stage), 'invalid', 'Open a discussion in design or acceptance.')
        const runs = state.runs.filter(run => run.item === id && run.visit === item.visit && run.stage === item.stage)
        const prior = runs.findLast(openDiscussion)
        if (prior) {
          const session = prior.sessionId as SessionId
          requireCondition(await persistence.stat(session, { signal: this.lifetime.signal }), 'discussionUnavailable', 'The discussion is still preparing.')
          return { session, opening: prior.status === 'running' } as const
        }
        return { invocation: await reserveInvocation(this.ctx, state, item, 'chat', '', null) } as const
      }, selection => 'invocation' in selection)
      if ('session' in selection) {
        if (!selection.opening) await this.ensureDiscussionAgent(selection.session)
        return selection.session
      }
      const ready = Promise.withResolvers<boolean>()
      const task = this.launch(selection.invocation, () => { ready.resolve(true) })
      const started = await Promise.race([ready.promise, task.then(() => false)])
      requireCondition(started, 'discussionUnavailable', 'Could not open the discussion. Check the configured model and workspace.')
      return selection.invocation.run.sessionId as SessionId
    })
  }

  /** Read the archived Markdown that belongs to a specific Session, including past visits.
   * @param sessionId - Session that produced the archive.
   * @param nodeId - Node whose file to read.
   * @returns Markdown or null when the recorded archive has no file.
   */
  @Remote async readSessionArchive(sessionId: SessionId, nodeId: string): Promise<string | null> {
    return this.owner(async () => {
      await this.available()
      const run = this.state.runs.findLast(entry => entry.sessionId === sessionId)
      const document = run?.documents?.find(value => value.nodeId === nodeId)
      requireCondition(run && document, 'missing', 'The archived document was not found in this Session.')
      return readRevision(pipelineHome(this.ctx), run, document)
    })
  }

  /** Restore an ongoing discussion's writer when its saved native conversation is opened directly.
   * @param sessionId - Open discussion to restore.
   */
  @Remote async resumeDiscussion(sessionId: SessionId): Promise<void> {
    await this.owner(async () => { await this.ensureDiscussionAgent(sessionId) })
  }

  /** End a discussion and release its Session writer.
   * @param sessionId - Discussion to close while the requirement stays in its current stage.
   */
  @Remote async endDiscussion(sessionId: SessionId): Promise<void> {
    await this.owner(async () => {
      await this.transact('endDiscussion', (state) => {
        const { run } = this.currentDiscussion(state, sessionId)
        requireCondition(!holdsCheckout(run), 'running', 'Wait until the discussion is ready to close.')
        run.discussionOpen = false
        run.ended = Date.now()
      })
      await this.releaseDiscussion(sessionId)
      this.pump()
    })
  }

  /** Copy drafts from an earlier closed discussion after explicit owner confirmation.
   * @param sessionId - Empty discussion in the same node visit.
   * @param source - Earlier discussion selected in the draft preview.
   */
  @Remote async adoptDiscussionDrafts(sessionId: SessionId, source: RunId): Promise<void> {
    await this.edit('adoptDiscussionDrafts', (state) => {
      const { run } = this.currentDiscussion(state, sessionId)
      const previous = state.runs.find(entry => entry.id === source)
      requireCondition(!holdsCheckout(run) && !run.drafts?.length && previous && !openDiscussion(previous)
        && previous.item === run.item && previous.stage === run.stage && previous.visit === run.visit
        && previous.drafts?.length && previous.drafts.every(draft => run.archiveTargets?.some(target => target.nodeId === draft.nodeId)),
      'documentChanged', 'Choose an earlier draft from this stage visit before editing the new discussion.')
      run.drafts = structuredClone(previous.drafts)
    })
  }

  private saveDraft(sessionId: SessionId, nodeId: string, markdown: string, expected?: string | null): Promise<void> {
    return this.transact('saveDraft', (state) => {
      const { run } = this.currentDiscussion(state, sessionId)
      requireCondition(run.archiveTargets?.some(target => target.nodeId === nodeId), 'missing', 'The discussion has no matching document.')
      requireCondition(markdown.trim() && markdown.length <= workflowDocumentLimit && markdown.isWellFormed(), 'invalid', 'Enter a complete Markdown draft.')
      const current = run.drafts?.find(value => value.nodeId === nodeId)?.markdown ?? null
      requireCondition(expected === undefined || current === expected, 'documentChanged', 'The draft changed after editing began.')
      run.drafts = [...(run.drafts ?? []).filter(value => value.nodeId !== nodeId), { nodeId, markdown }]
    })
  }

  /** Save an editable Markdown draft against the version the owner started editing.
   * @param sessionId - Current discussion that owns the draft.
   * @param nodeId - Configured node document to edit.
   * @param expected - Last observed Markdown, or null for a new draft.
   * @param markdown - Full replacement draft body.
   */
  @Remote async saveDiscussionDraft(sessionId: SessionId, nodeId: string, expected: string | null, markdown: string): Promise<void> {
    await this.owner(() => this.saveDraft(sessionId, nodeId, markdown, expected))
  }

  /** Ask the discussion's Agent to save a complete editable draft for the selected node document.
   * @param sessionId - Idle discussion Session whose transcript guides the draft.
   * @param nodeId - Configured node document to draft.
   */
  @Remote async generateDiscussionDraft(sessionId: SessionId, nodeId: string): Promise<void> {
    await this.owner(async () => {
      const head = await this.ensureDiscussionAgent(sessionId)
      const { run } = this.currentDiscussion(this.state, sessionId)
      const target = run.archiveTargets?.find(value => value.nodeId === nodeId)
      requireCondition(target, 'missing', 'The discussion has no matching document.')
      requireCondition(run.status === 'success' && head.agent.status === 'idle' && !this.generatingDrafts.has(sessionId),
        'running', 'Wait for the current reply before generating a draft.')
      this.generatingDrafts.add(sessionId)
      const expected = run.drafts?.find(value => value.nodeId === nodeId)?.markdown ?? null
      let saved = false
      try {
        const unregister = head.agent.ctx.tools.register(defineTool({
          name: 'save_pipeline_draft', host: 'independent',
          description: 'Save the complete Markdown draft for the node currently being discussed.',
          parameters: { markdown: { type: 'string', required: true, description: 'Full editable Markdown draft.' } },
          output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
          execute: async ({ markdown }, execution) => {
            if (execution.agent?.id !== sessionId) throw new ToolContextUnavailableError('Only the discussion can save its draft.')
            if (!markdown.trim() || saved) throw new ToolArgsError(['Save a single complete Markdown draft.'])
            execution.signal.throwIfAborted()
            await this.saveDraft(sessionId, nodeId, markdown, expected)
            saved = true
            return `Saved draft for ${target.fileName}`
          },
          presentCall: () => ({ card: 'generic', title: 'Save pipeline draft', kind: 'other', rawInput: { nodeId } }),
        }))
        try {
          head.agent.followup({ id: `pipeline-draft-${randomUUID()}` as Parameters<typeof head.agent.followup>[0]['id'], role: 'user', source: { kind: 'user' },
            content: [{ type: 'text', text: `根据本会话已经讨论的内容，生成 ${target.fileName} 的完整 Markdown 草稿。用 save_pipeline_draft 保存。保留待确认事项，不修改仓库，不定档。` }] })
          await waitForPipelineIdle(this.ctx, head.agent)
          await this.releaseTurn(head.agent)
          requireCondition(saved, 'result', 'The Agent did not save a draft. Generate it again or enter the draft manually.')
        } finally { unregister() }
      } finally { this.generatingDrafts.delete(sessionId) }
    })
  }

  /** Confirm the saved drafts, close the conversation, and advance once.
   * @param sessionId - Current discussion to finalize.
   * @param expected - Exact drafts included in the owner's confirmation.
   * @param returnReason - Reason to follow the node's return route, or null to advance normally.
   * @param criteria - Exact ordered criteria reviewed by the owner.
   */
  @Remote async finalizeDiscussion(
    sessionId: SessionId, expected: { nodeId: string; markdown: string }[], returnReason: string | null, criteria: Criterion[],
  ): Promise<void> {
    await this.owner(async () => {
      await this.transact('finalizeDiscussion', async (state) => {
        const { item, run } = this.currentDiscussion(state, sessionId)
        const stage = run.stage
        requireCondition(discussionStage(stage) && !item.block, 'blocked', 'Unblock the requirement before finalizing.')
        requireCondition(run.status === 'success' && !run.turnActive && !this.generatingDrafts.has(sessionId) &&
          (this.discussionHandles.get(sessionId)?.agent.status ?? 'idle') === 'idle', 'running', 'Wait for the current reply before finalizing.')
        const definition = nodeFor(state, item)
        if (definition?.workspace !== 'none') {
          requireCondition(item.repo !== null && run.repo !== null, 'repositoryRequired', 'Choose the primary repository before finalizing.')
          requireCondition(item.tasks.length > 0, 'criteria', 'Save an acceptance criterion before finalizing.')
        }
        requireCondition(criteria.length === item.tasks.length && criteria.every((task, index) =>
          task.title === item.tasks[index]?.title && task.criteria === item.tasks[index].criteria),
        'documentChanged', 'Review the updated acceptance criteria before finalizing.')
        const repositories = (run.repositories ?? (run.repo === null ? [] : [run.repo])).map(repo => repositoryAt(state, repo))
        requireCondition(!repositories.some(repo => repositoryBusy(state, repo.id)), 'running', 'Wait until the checkout is idle.')
        requireCondition(await this.verifyBaseline(run, repositories), 'checkout', 'The checkout changed. Open a new discussion.')
        run.delivery = await this.observeEvidence(item, run, repositories, this.lifetime.signal)
        const targets = run.archiveTargets ?? []
        requireCondition(targets.length && expected.length === targets.length, 'result', 'Save a draft for each document before finalizing.')
        const drafts = targets.map((target) => {
          const draft = run.drafts?.find(value => value.nodeId === target.nodeId)
          const confirmed = expected.find(value => value.nodeId === target.nodeId)?.markdown
          requireCondition(draft && draft.markdown.trim() && confirmed === draft.markdown,
            'documentChanged', 'A draft changed. Preview the current draft before finalizing.')
          return { target, markdown: draft.markdown }
        })
        const reason = returnReason === null ? null : text(returnReason, 4_000)
        const graph = item.workflow && publishedWorkflow(state, item.workflow)?.definition
        const returnRoute = graph?.routes.some(route => route.source === definition?.id && route.port === 'return')
        requireCondition(reason === null || returnRoute, 'invalid', 'Configure a return route for this node.')
        for (const [index, { target, markdown }] of drafts.entries()) {
          const body = reason !== null && index === 0 ? `${markdown}

## 返工原因

${reason}
` : markdown
          await writeArchivedFile(pipelineHome(this.ctx), item.id, run.id, target, body)
          recordOriginal(run, target, body, 'owner')
        }
        run.criteria = structuredClone(item.tasks)
        const verdict = reason === null ? 'pass' : 'fail'
        run.stageResult = { verdict, summary: reason ?? targets.map(value => value.fileName).join(', '), tests: [],
          criteria: item.tasks.map((_, index) => ({ index: index + 1, verdict, evidence: targets.map(value => value.fileName).join(', ') })) }
        openReview(run)
        run.discussionOpen = false
        run.ended = Date.now()
        run.outcome = reason === null ? 'finalized' : 'returned'
        delete run.drafts
        if (reason === null && missingEvidence(run, definition?.evidence ?? []).length) return
        decide(state, item, decisionFor(run, reason === null ? 'approve' : 'return', reason ?? ''), 'owner')
      })
      await this.releaseDiscussion(sessionId)
      this.pump()
    })
  }

  /** Start an invocation, or retry one using its original prompt version and input.
   * @param id - Requirement to run.
   * @param trigger - Stage trigger to invoke.
   * @param input - Additional input.
   * @param retryOf - Previous unsuccessful invocation, or null for a new run.
   * @param visit - Optional specific branch visit selected on the board.
   */
  @Remote async invoke(
    id: RequirementId, trigger: Trigger, input: string, retryOf: RunId | null, visit?: number,
  ): Promise<void> {
    await this.owner(async () => {
      const supplied = text(input, 16_000, true)
      const invocation = await this.transact('invoke', async (state) => {
        this.requireNoRollback(id)
        const root = state.requirements.find(value => value.id === id)
        requireCondition(root, 'missing', 'The requirement was removed.')
        const item = visit === undefined ? invocable(state, id) : atVisit(state, root, visit)
        const standard = standardDelivery(item.workflow)
        if (item.stage === 'analysis' && standard && item.manualResume && !item.analysis && trigger === 'run' && retryOf === null) {
          item.analysis = await this.planAnalysis(state, item, undefined, this.lifetime.signal)
        }
        if (item.stage === 'analysis' && item.analysis && retryOf === null && trigger === 'run'
          && state.runs.some(run => run.item === item.id && run.visit === item.visit && run.initialAnalysis && run.status !== 'running')) {
          requireCondition(item.analysis.status !== 'queued', 'running', 'Wait for the queued retry.')
          item.analysis = { workspace: item.analysis.workspace, status: 'queued' }
          item.manualResume = true
        }
        if (retryOf !== null && state.runs.some(run => run.id === retryOf && run.initialAnalysis)) {
          queueInitialAnalysisRetry(state, item, trigger, retryOf)
          return undefined
        }
        return reserveInvocation(this.ctx, state, item, trigger, supplied, retryOf)
      })
      if (invocation === undefined) this.pump()
      else void this.launch(invocation)
    })
  }

  private launch(invocation: Invocation, started?: () => void): Promise<void> {
    const id = invocation.run.id
    const controller = new AbortController()
    const signal = AbortSignal.any([this.lifetime.signal, controller.signal])
    const task = this.complete(invocation, signal, started).finally(() => { this.invocationControllers.delete(id) })
    this.invocationControllers.set(id, { controller, task })
    this.tasks.add(task)
    void task.then(() => { this.tasks.delete(task); this.pump() }, (error: unknown) => {
      this.tasks.delete(task)
      if (!this.lifetime.signal.aborted) this.ctx.logger.error('requirements-pipeline: could not record invocation result', error)
    })
    return task
  }

  private async verifyAnalysisRoot({ workspace }: InitialAnalysis): Promise<void> {
    if (workspace.kind !== 'default' && workspace.kind !== 'symlink') return
    const expected = workspace.kind === 'symlink' ? workspace.analysisRoot : workspace.path
    const message = `Restore the configured analysis directory ${expected} before retrying.`
    try {
      const legacyRoot = workspace.kind === 'symlink' && this.config.analysisRoot === undefined && this.profileDirectory
        ? join(await realpath(this.profileDirectory), '.requirements-pipeline', 'analysis') : undefined
      const roots = expected === legacyRoot ? undefined : await this.analysisDirectories(workspace.repositories.length)
      const configured = (workspace.kind === 'default' ? roots?.defaultWorkspace : roots?.analysisRoot) ?? expected
      requireCondition(await realpath(configured) === expected, 'workspace', message)
    } catch (cause) {
      if (cause instanceof PipelineError) throw cause
      throw new PipelineError('workspace', message, { cause })
    }
  }

  private async complete(invocation: Invocation, signal: AbortSignal, started?: () => void): Promise<void> {
    const { repository, repositories, item, run, prompt, history, documents } = invocation
    const analysis = run.initialAnalysis ? item.analysis : undefined
    let failure: InitialAnalysis['failure']
    let diagnostic: string | undefined
    let delivery: DeliveryEvidence[] | undefined
    let result: Awaited<ReturnType<typeof executeRole>>
    try {
      signal.throwIfAborted()
      let prepared: { cwd: string; ready?: () => Promise<void> } | undefined
      if (analysis) {
        failure = 'workspace'
        await this.verifyAnalysisRoot(analysis)
        const cwd = await prepareAnalysisWorkspace(analysis.workspace, item.id, signal)
        failure = 'execution'
        prepared = { cwd, ready: () => this.transact('workspaceReady', (state) => {
          const current = requirementAt(state, item.id).analysis
          requireCondition(current, 'missing', 'The reserved technical analysis is missing.')
          current.status = 'running'
          current.sessionAvailable = true
        }) }
      } else if (repositories.length > 1 || repository === null) {
        failure = 'workspace'
        const roots = await this.analysisDirectories(repositories.length)
        const saved = item.analysis?.workspace
        const cwd = saved?.kind === 'symlink' && repositories.length === saved.repositories.length
          && repositories.every(repo => saved.repositories.includes(repo.path)) && saved.analysisRoot === await realpath(roots.analysisRoot)
          ? await prepareAnalysisWorkspace(saved, item.id, signal)
          : await prepareRoleWorkspace(roots, repositories, item.id, signal)
        prepared = { cwd }
        failure = 'execution'
      }
      if (repositories.length) {
        const baseline = await checkoutIdentities(repositories, signal)
        await this.transact('checkoutBaseline', (state) => {
          const saved = state.runs.find(entry => entry.id === run.id)
          requireCondition(saved, 'missing', 'The reserved invocation is missing.')
          saved.baseline = baseline
          saved.gitCheckpoints = baseline.flatMap(entry => entry.commit ? [{ repo: entry.repo, commit: entry.commit }] : [])
        })
      }
      result = await executeRole(this.ctx, repository, item, run, prompt, history, signal, prepared, started, documents,
        (id, cwd) => this.attachWorkspace(id, cwd, repositories.length > 1 && cwd !== repository?.path ? item.title : undefined),
        (handle) => { this.discussionHandles.set(handle.agent.id, handle) },
        { characters: this.config.excerptCharacters ?? 4_000, files: this.config.excerptFiles ?? 12 })
      if (repositories.length && !isDiscussion(run)) {
        const claimed = this.state.runs.find(entry => entry.id === run.id)
        requireCondition(claimed, 'missing', 'The reserved invocation record is missing.')
        delivery = await this.observeEvidence(item, claimed, repositories, signal)
      }
      if (result.status !== 'failed') failure = undefined
    } catch (error) {
      if (signal.aborted) {
        failure = undefined
        result = { status: 'interrupted', outcome: 'interrupted', result: '' }
      } else if (this.storageFailure) {
        throw this.storageFailure
      } else {
        this.ctx.logger.error(`requirements-pipeline: invocation ${run.id} failed`, error)
        if (error instanceof PipelineError) diagnostic = error.message
        if (error instanceof PipelineError && error.reason === 'modelUnavailable') failure = 'execution'
        const outcome = failure === 'workspace' ? 'workspaceFailed' : 'executionFailed'
        const unavailable = error instanceof PipelineError && error.reason === 'modelUnavailable'
        result = { status: 'failed', outcome: unavailable ? 'modelUnavailable' : outcome, result: diagnostic ?? '' }
      }
    }
    await this.transact('complete', (state) => {
      const saved = state.runs.find(entry => entry.id === run.id)
      requireCondition(saved, 'missing', 'The reserved invocation record is missing.')
      if (signal.aborted) {
        failure = undefined
        diagnostic = undefined
        result = { status: 'interrupted', outcome: 'interrupted', result: '' }
      }
      Object.assign(saved, result, { ended: Date.now() })
      if (delivery) saved.delivery = delivery
      if (isDiscussion(saved) && result.status !== 'success') saved.discussionOpen = false
      if (run.stage === 'done') {
        if (result.status === 'success') saved.documents = run.archiveTargets ?? []
        return
      }
      const current = atVisit(state, requirementAt(state, item.id), run.visit)
      const currentAnalysis = run.initialAnalysis ? current.analysis : undefined
      if (currentAnalysis) {
        currentAnalysis.status = result.status
        if (failure) currentAnalysis.failure = failure
        else delete currentAnalysis.failure
        if (diagnostic) currentAnalysis.error = diagnostic
        else delete currentAnalysis.error
      }
      if (result.status === 'success' && !isDiscussion(run) && run.trigger === automaticTrigger(state, current)) {
        openReview(saved)
        if (this.rollingBack.has(item.id)) return
        if (canAutoApprove(state, current, saved)) advance(state, current, true)
        else if (canAutoReturn(state, current, saved)) {
          decide(state, current, decisionFor(saved, 'return', saved.stageResult?.summary || 'Failed verification'), 'automatic')
        }
      }
    }, undefined, true)
    if (isDiscussion(run) && signal.aborted) await this.releaseDiscussion(run.sessionId as SessionId)
  }

  private pump(): void {
    if (this.storageFailure || this.lifetime.signal.aborted) return
    if (this.pumping) {
      this.repump = true
      return
    }
    this.pumping = true
    const task = this.dispatchAutomatic()
    this.tasks.add(task)
    const settle = () => {
      this.tasks.delete(task)
      this.pumping = false
      if (this.repump) {
        this.repump = false
        this.pump()
      }
    }
    void task.then(settle, (error: unknown) => {
      settle()
      if (!this.lifetime.signal.aborted) this.ctx.logger.error('requirements-pipeline: automatic dispatch failed', error)
    })
  }

  private clearScheduleTimer(): void {
    clearTimeout(this.scheduleTimer)
    this.scheduleTimer = undefined
  }

  private armScheduleTimer(): void {
    this.clearScheduleTimer()
    if (this.storageFailure || this.lifetime.signal.aborted) return
    const next = Math.min(...(this.state.schedules ?? []).flatMap(rule => rule.nextAt ?? []))
    if (next === Infinity) return
    // Recheck the wall clock even when the timer's monotonic delay has not elapsed.
    this.scheduleTimer = setTimeout(() => {
      this.scheduleTimer = undefined
      if (next <= Date.now()) this.pump()
      else this.armScheduleTimer()
    }, Math.max(0, Math.min(next - Date.now(), 60_000)))
  }

  private async dispatchAutomatic(): Promise<void> {
    for (;;) {
      if (!this.state.schedules?.some(rule => rule.nextAt !== null && rule.nextAt <= Date.now())
        && !nextAutomatic(this.state, item => !this.rollingBack.has(item.id))) {
        this.armScheduleTimer()
        return
      }
      const decision = await this.transact('dispatchAutomatic', async (state) => {
        if (applyDueSchedules(state, Date.now())) return { kind: 'scheduled' } as const
        const item = nextAutomatic(state, item => !this.rollingBack.has(item.id))
        if (item === undefined) return undefined
        const trigger = automaticTrigger(state, item)
        requireCondition(trigger, 'invalid', 'Bind a role operation before starting this milestone.')
        return { kind: 'invocation', invocation: await reserveInvocation(this.ctx, state, item, trigger, '', item.analysis?.retryOf ?? null, true) } as const
      }, value => value !== undefined)
      if (decision === undefined) {
        this.armScheduleTimer()
        return
      }
      if (decision.kind === 'invocation') void this.launch(decision.invocation)
    }
  }
}
