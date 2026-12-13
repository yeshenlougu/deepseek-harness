/** Owner-only Host service for the requirements pipeline. */
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { KvUnit } from '@deepseek-ai/dsh-storage'
import type {} from '@deepseek-ai/dsh-workspace'
import { z } from 'zod'
import {
  isSafePathSegment, planAnalysisWorkspace, prepareAnalysisWorkspace, prepareRoleWorkspace, previewAnalysisWorkspace,
} from './analysis-workspace.ts'
import { changeCheckout, checkoutRoot, fetchUpstream, scan, status } from './git.ts'
import { executeRole } from './execute.ts'
import { readArchivedFile, writeArchivedFile } from './archive-files.ts'
import { advanceMilestones, automaticMilestones, canEditRepositories, defaultPipelineDefaults, returnMilestones } from './milestones.ts'
import { allowsStageAutomation } from './workflow-diagram.ts'
import { archivedDocuments, documentsForStage } from './workflow-documents.ts'
import type { ArchivedDocument } from './workflow-documents.ts'
import { addScheduleRule, applyDueSchedules, removeScheduleRule, skipMissedSchedules, startAutomaticStage } from './schedule.ts'
import { upgradeStarterRolePrompts } from './starter-role-prompts.ts'
import { concurrencySchema, defaultsSchema, stateSchema, workflowDiagramSchema } from './storage.ts'
import { advance, automaticEnabled, automaticTrigger, editable, enterStage, initialState, invocable, nextAutomatic, PipelineError, queueInitialAnalysisRetry, repositoryBusy, requireCondition, requirementAt, reserve } from './workflow.ts'
import type { ActiveStage, AnalysisWorkspacePreview, AutomaticMilestone, Binding, CreateWithAnalysisRequest, Criterion, InitialAnalysis, PipelineConcurrency, PipelineDefaults, PipelineScheduleRequest, PipelineState, Priority, Repository, RepositoryId, RepositoryStatus, Requirement, RequirementId, Run, RunId, Trigger, WorkflowDiagram } from './types.ts'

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

type Invocation = {
  item: Requirement
  run: Run
  prompt: string
  repository: Repository | null
  repositories: Repository[]
  history: Run[]
  documents: ArchivedDocument[]
}

function reserveInvocation(
  state: PipelineState, item: Requirement, trigger: Trigger, input: string, retryOf: RunId | null, fromQueue = false,
): Invocation {
  const reserved = reserve(state, item, trigger, input, retryOf, fromQueue)
  const repo = reserved.run.repo
  const history = state.runs.filter(run => run.item === item.id)
  const documents = archivedDocuments(item, history, state.workflowDiagram)
  const repository = repo === null ? null : repositoryAt(state, repo)
  const repositories = reserved.run.repositories?.map(id => repositoryAt(state, id)) ?? (repository === null ? [] : [repository])
  return { item, ...reserved, repository, repositories, history, documents }
}

const absoluteDirectory = z.string().max(4_096).refine(isAbsolute, 'Enter an absolute Host directory.')
/** Absolute Host directories used for pipeline Session workspaces. */
interface Config {
  /** Workspace for analysis without repository associations. */
  defaultWorkspace?: string | undefined
  /** Parent for managed multi-repository workspaces. Defaults to `$DSH_HOME/sessions/.requirements-pipeline/workspaces`. */
  analysisRoot?: string | undefined
}

const configSchema = z.object({ defaultWorkspace: absoluteDirectory.optional(), analysisRoot: absoluteDirectory.optional() }).default({})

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
  static inject = ['typert', 'storage', 'storage.backend.json', 'agentLoop', 'agentDefaultModel', 'agentPresets']
  static Config = configSchema

  private readonly profileDirectory: string | undefined

  private readonly lifetime = new AbortController()
  private readonly tasks = new Set<Promise<void>>()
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
    this.opened = backend.kv.open({ name: 'requirements_pipeline', version: 1, tables: [], hasGlobal: true })
    this.ready = this.load()
    void this.ready.then(() => { this.pump() }, (error: unknown) => { ctx.logger.error('requirements-pipeline: could not load profile data', error) })
    ctx.effect(() => async () => {
      this.lifetime.abort()
      this.clearScheduleTimer()
      await this.ready.catch(() => undefined)
      await Promise.allSettled([...this.tasks])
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
      const upgraded = upgradeStarterRolePrompts(state)
      const interrupted = state.runs.filter(run => run.status === 'running')
      for (const run of interrupted) {
        run.status = 'interrupted'
        run.outcome = 'interrupted'
        run.ended = Date.now()
        const analysis = run.initialAnalysis ? state.requirements.find(item => item.id === run.item)?.analysis : undefined
        if (analysis) analysis.status = 'interrupted'
      }
      const rescheduled = skipMissedSchedules(state, Date.now())
      if (upgraded || interrupted.length || rescheduled) await unit.setGlobal({ ...state, revision: ++state.revision })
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
    change: (draft: PipelineState) => T | Promise<T>, shouldCommit: (value: T) => boolean = () => true, settling = false,
  ): Promise<T> {
    const operation = this.pending.then(async () => {
      await this.available(settling)
      const draft = structuredClone(this.state)
      const value = await change(draft)
      if (!shouldCommit(value)) return value
      draft.revision++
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

  private edit<T>(operation: (state: PipelineState) => T | Promise<T>): Promise<T> {
    return this.owner(async () => {
      const value = await this.transact(operation)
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

  /** Follow committed changes to the owner's pipeline.
   * @param signal - Subscription cancellation.
   * @returns Initial snapshot followed by committed revisions.
   */
  @Remote({ mode: 'stream' }) async *follow(signal: AbortSignal): AsyncIterable<PipelineState> {
    const active = AbortSignal.any([signal, this.lifetime.signal])
    let revision = -1
    const aborted = () => active.aborted
    while (!aborted()) {
      const snapshot = await this.snapshot()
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
      return roots.filter(root => !this.state.repositories.some(repo => repo.path === root))
    })
  }

  /** Register one working tree by its absolute path.
   * @param path - Checkout path selected by the owner.
   * @param signal - Registration cancellation.
   */
  @Remote async register(path: string, signal: AbortSignal): Promise<void> {
    await this.owner(async () => {
      const root = await checkoutRoot(text(path, 4_096), AbortSignal.any([signal, this.lifetime.signal]))
      await this.transact((state) => {
        if (!state.repositories.some(repo => repo.path === root)) state.repositories.push({ id: randomUUID() as RepositoryId, path: root })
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
      const result = await this.transact(async (state) => {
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
    await this.edit((state) => {
      state.requirements.push(prepareRequirement(title, description, repositoryAssociation(state, repo, []), []))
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
    return this.edit((state) => {
      const requirement = prepareRequirement(title, description, repositoryAssociation(state, repo, []), tasks)
      state.requirements.push(requirement)
      return requirement.id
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
    return this.edit((state) => {
      const association = repositoryAssociation(state, repo, relatedRepos)
      const requirement = prepareRequirement(title, description, association, tasks)
      state.requirements.push(requirement)
      return requirement.id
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
    return this.edit((state) => {
      const association = repositoryAssociation(state, repo, relatedRepos)
      const requirement = prepareRequirement(title, description, association, tasks, priority)
      state.requirements.push(requirement)
      return requirement.id
    })
  }

  /** Remove the requirement and its pipeline run records in one commit, preserving Sessions, repositories and analysis directories.
   * @param id - Requirement to remove, including a queued or completed requirement.
   * @throws Refuses a missing requirement or one with active preparation or execution without committing a revision.
   */
  @Remote async removeRequirement(id: RequirementId): Promise<void> {
    await this.edit((state) => {
      const item = state.requirements.find(entry => entry.id === id)
      requireCondition(item, 'missing', 'The requirement could not be found.')
      const analysis = item.analysis?.status
      requireCondition(analysis !== 'preparing' && analysis !== 'running'
        && !state.runs.some(run => run.item === id && run.status === 'running'), 'running', 'The requirement has an active invocation.')
      state.requirements = state.requirements.filter(entry => entry.id !== id)
      state.runs = state.runs.filter(run => run.item !== id)
    })
  }

  private async analysisDirectories(count: number): Promise<{ defaultWorkspace: string; analysisRoot: string }> {
    const { defaultWorkspace, analysisRoot } = this.config
    const needed = count === 0 && defaultWorkspace === undefined ? 'workspace'
      : count > 1 && analysisRoot === undefined ? 'analysis' : undefined
    if (needed === undefined) return { defaultWorkspace: defaultWorkspace ?? '', analysisRoot: analysisRoot ?? '' }
    try {
      if (needed === 'analysis') {
        const root = await realpath(resolveDshHome())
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

  /** Save a requirement and its queued technical analysis in one revision.
   * @param request - Requirement and repository choices. The profile defaults determine whether to reserve an analysis workspace.
   * @param signal - Request cancellation before the requirement is committed.
   * @returns ID of the committed requirement.
   */
  @Remote async createWithAnalysis(request: CreateWithAnalysisRequest, signal: AbortSignal): Promise<RequirementId> {
    return this.edit(async (state) => {
      const active = AbortSignal.any([signal, this.lifetime.signal])
      const { title, description, repo, relatedRepos, tasks, priority, directoryName } = request
      const association = repositoryAssociation(state, repo, relatedRepos)
      const item = prepareRequirement(title, description, association, tasks, priority)
      requireCondition(isSafePathSegment(item.title, 200), 'invalid', 'Use a requirement name that is valid as a directory name.')
      item.flow = { ...state.defaults ?? defaultPipelineDefaults }
      if (item.flow.analysis) item.analysis = await this.planAnalysis(state, item, directoryName, active)
      else {
        item.stage = advanceMilestones.analysis
        item.transitions = [{ stage: item.stage, visit: item.visit, actor: 'owner' }]
      }
      active.throwIfAborted()
      state.requirements.push(item)
      return item.id
    })
  }

  /** Save defaults for newly created requirements.
   * @param defaults - Default analysis, design and audit choices.
   */
  @Remote async setDefaults(defaults: PipelineDefaults): Promise<void> {
    await this.edit((state) => {
      const parsed = defaultsSchema.safeParse(defaults)
      requireCondition(parsed.success, 'invalid', 'Select valid workflow defaults.')
      state.defaults = parsed.data
    })
  }

  /** Save scheduler limits without interrupting work already reserved.
   * @param concurrency - Global and stage limits.
   */
  @Remote async setConcurrency(concurrency: PipelineConcurrency): Promise<void> {
    await this.edit((state) => {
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
    await this.edit((state) => { addScheduleRule(state, request, Date.now()) })
  }

  /** Remove a schedule for the profile owner without changing the stage's live setting.
   * @param id - A saved rule ID, including a missed one-time rule.
   * @throws An already consumed one-time rule or a removed rule is reported as missing.
   */
  @Remote async removeSchedule(id: string): Promise<void> {
    await this.edit((state) => { removeScheduleRule(state, id) })
  }

  /** Save the Settings diagram and apply node automation policy to dispatch. Routes are used by simulation.
   * @param diagram - Milestones, layout, simulation routes, and optional automation settings.
   * @returns Resolves after the revision is committed. An invalid diagram is refused without a write.
   */
  @Remote async setWorkflowDiagram(diagram: WorkflowDiagram): Promise<void> {
    await this.edit((state) => {
      const parsed = workflowDiagramSchema.safeParse(diagram)
      requireCondition(parsed.success, 'invalid', 'Review milestone names, endpoints and connections before saving the workflow diagram.')
      state.workflowDiagram = parsed.data
    })
  }

  /** Change a requirement's place in the automatic queue without interrupting active runs.
   * @param id - An unfinished requirement.
   * @param priority - Relative priority to use at the next reservation.
   */
  @Remote async setPriority(id: RequirementId, priority: Priority): Promise<void> {
    await this.edit((state) => { requirementAt(state, id).priority = priority })
  }

  /** Exclude a requirement from automatic starts and advancement without cancelling its current invocation.
   * @param id - An unfinished requirement.
   * @param excluded - True to leave new runs and stage advancement to the owner, false to restore stage policy.
   */
  @Remote async setAutoExcluded(id: RequirementId, excluded: boolean): Promise<void> {
    await this.edit((state) => { requirementAt(state, id).autoExcluded = excluded })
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
    await this.edit(async (state) => {
      const { item, hasHistory } = repositoryEditable(state, id)
      const analysis = item.analysis
      const association = repositoryAssociation(state, repo, relatedRepos)
      item.repo = association.repo
      if (association.relatedRepos === undefined) delete item.relatedRepos
      else item.relatedRepos = association.relatedRepos
      if (!hasHistory && analysis?.status === 'queued') {
        item.analysis = await this.planAnalysis(state, item, directoryName ?? analysis.directoryName, this.lifetime.signal)
      }
    })
  }

  /** Add a subtask and its acceptance criterion.
   * @param id - Requirement to update.
   * @param title - Subtask title.
   * @param criteria - Observable acceptance criterion.
   */
  @Remote async addCriterion(id: RequirementId, title: string, criteria: string): Promise<void> {
    await this.edit((state) => {
      const item = editable(state, id)
      requireCondition(item.tasks.length < MAX_SUBTASKS, 'invalid', 'A requirement can have up to 50 subtasks.')
      item.tasks.push({ title: text(title, 200), criteria: text(criteria, 2_000) })
      if (item.analysis?.status === 'queued') {
        requireCondition(item.analysis.retryOf === undefined, 'running', 'Wait for the queued technical analysis retry before adding acceptance criteria.')
      } else item.visit++
    })
  }

  /** Block a requirement or clear its blocking reason.
   * @param id - Requirement to update.
   * @param reason - Blocking reason, or null to unblock.
   */
  @Remote async block(id: RequirementId, reason: string | null): Promise<void> {
    await this.edit((state) => { editable(state, id).block = reason === null ? '' : text(reason, 1_000) })
  }

  /** Confirm the current stage and advance the requirement.
   * @param id - Requirement to advance.
   */
  @Remote async confirm(id: RequirementId): Promise<void> {
    await this.edit((state) => { advance(state, editable(state, id)) })
  }

  /** Return a requirement from audit or acceptance to development rework.
   * @param id - Requirement to return.
   * @param reason - Changes required before the next audit.
   */
  @Remote async sendBack(id: RequirementId, reason: string): Promise<void> {
    await this.edit((state) => {
      const item = editable(state, id)
      const destination = item.stage === 'done' ? undefined : returnMilestones[item.stage]
      requireCondition(!item.block && destination, 'blocked', 'Only unblocked audit and acceptance requirements can be returned.')
      item.feedback = text(reason, 4_000)
      const last = state.runs.findLast(run => run.item === id && run.visit === item.visit)
      if (last?.stage === item.stage && last.stage !== 'done' && last.status === 'success' && last.trigger === automaticTrigger(state, last.stage)) {
        last.documents = last.archiveTargets ?? documentsForStage(state.workflowDiagram, last.stage)
      }
      enterStage(item, destination, 'owner')
    })
  }

  /** Create a role function, or append a version to it.
   * @param template - Role-function identifier.
   * @param prompt - New prompt text.
   */
  @Remote async saveTemplate(template: string, prompt: string): Promise<void> {
    await this.edit((state) => {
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
    await this.edit((state) => {
      requireCondition(automaticMilestones.includes(stage), 'invalid', 'Select a pipeline milestone.')
      if (enabled) startAutomaticStage(state, stage)
      else state.stageAutomation = (state.stageAutomation ?? []).filter(entry => entry !== stage)
    })
  }

  /** Bind a role trigger to a prompt version.
   * @param stage - Stage whose role is configured.
   * @param trigger - Trigger to configure.
   * @param binding - Existing role-function version.
   */
  @Remote async bindRole(stage: ActiveStage, trigger: Trigger, binding: Binding): Promise<void> {
    await this.edit((state) => {
      const role = Object.hasOwn(state.roles, stage) ? state.roles[stage] : undefined
      requireCondition(role && Object.hasOwn(role.calls, trigger), 'invalid', 'This role trigger is unavailable.')
      requireCondition(state.templates.some(entry => entry.id === binding.template && entry.versions.some(version => version.version === binding.version)), 'invalid', 'Select an existing prompt version.')
      role.calls[trigger] = { ...binding }
    })
  }

  private resolveDocument(state: PipelineState, id: RequirementId, nodeId: string, runId: RunId): ArchivedDocument {
    const item = state.requirements.find(entry => entry.id === id)
    requireCondition(item, 'missing', 'The requirement could not be found.')
    const runs = state.runs.filter(run => run.item === id)
    const document = archivedDocuments(item, runs, state.workflowDiagram).find(entry => entry.nodeId === nodeId)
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
      return await readArchivedFile(id, runId, document) ?? run?.documentEdits?.find(edit => edit.nodeId === nodeId)?.markdown ?? null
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
    await this.owner(() => this.transact(async (state) => {
      const document = this.resolveDocument(state, id, nodeId, runId)
      const run = state.runs.find(entry => entry.id === runId)
      const legacyEdit = run?.documentEdits?.find(edit => edit.nodeId === nodeId)?.markdown
      const current = await readArchivedFile(id, runId, document) ?? legacyEdit ?? null
      requireCondition(current === expected, 'documentChanged', 'The file changed after editing began.')
      await writeArchivedFile(id, runId, document, markdown)
    }, () => false))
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

  /** Open the design Session for this visit or start the design role and return its Session once available.
   * @param id - Requirement in the design stage.
   * @returns The Session ID to open in the workspace.
   */
  @Remote async openDesignDiscussion(id: RequirementId): Promise<SessionId> {
    return this.owner(async () => {
      const persistence = this.ctx.get('sessionPersistence')
      requireCondition(persistence, 'discussionUnavailable', 'Design sessions need profile session storage.')
      const selection = await this.transact(async (state) => {
        const item = state.requirements.find(entry => entry.id === id)
        requireCondition(item?.stage === 'design', 'invalid', 'Open the discussion while the requirement is in design.')
        const runs = state.runs.filter(run => run.item === id && run.visit === item.visit && run.stage === 'design')
        const prior = runs.findLast(run => run.trigger === 'chat')
        const signal = this.lifetime.signal
        const session = prior?.sessionId as SessionId | undefined
        const stored = session && await persistence.stat(session, { signal })
        if (stored) return { session: stored.header.id } as const
        const latest = runs.at(-1)
        requireCondition(latest?.trigger !== 'finalize' || latest.status !== 'success', 'invalid', 'The design is already finalized.')
        return { invocation: reserveInvocation(state, item, 'chat', '', null) } as const
      }, selection => 'invocation' in selection)
      if ('session' in selection) return selection.session
      const ready = Promise.withResolvers<boolean>()
      const task = this.launch(selection.invocation, () => ready.resolve(true))
      const started = await Promise.race([ready.promise, task.then(() => false)])
      requireCondition(started, 'discussionUnavailable',
        'The design session could not be opened. Check the configured model and workspace.')
      return selection.invocation.run.sessionId as SessionId
    })
  }

  /** Start an invocation, or retry one using its original prompt version and input.
   * @param id - Requirement to run.
   * @param trigger - Stage trigger to invoke.
   * @param input - Additional input.
   * @param retryOf - Previous unsuccessful invocation, or null for a new run.
   */
  @Remote async invoke(id: RequirementId, trigger: Trigger, input: string, retryOf: RunId | null): Promise<void> {
    await this.owner(async () => {
      const supplied = text(input, 16_000, true)
      const invocation = await this.transact((state) => {
        const item = invocable(state, id)
        if (retryOf !== null && state.runs.some(run => run.id === retryOf && run.initialAnalysis)) {
          queueInitialAnalysisRetry(state, item, trigger, retryOf)
          return undefined
        }
        return reserveInvocation(state, item, trigger, supplied, retryOf)
      })
      if (invocation === undefined) this.pump()
      else void this.launch(invocation)
    })
  }

  private launch(invocation: Invocation, started?: () => void): Promise<void> {
    const task = this.complete(invocation, started)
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
      const configured = roots === undefined ? expected : workspace.kind === 'default' ? roots.defaultWorkspace : roots.analysisRoot
      requireCondition(await realpath(configured) === expected, 'workspace', message)
    } catch (cause) {
      if (cause instanceof PipelineError) throw cause
      throw new PipelineError('workspace', message, { cause })
    }
  }

  private async complete(invocation: Invocation, started?: () => void): Promise<void> {
    const { repository, repositories, item, run, prompt, history, documents } = invocation
    const analysis = run.initialAnalysis ? item.analysis : undefined
    const signal = this.lifetime.signal
    let failure: InitialAnalysis['failure']
    let diagnostic: string | undefined
    let result: Pick<Run, 'status' | 'outcome' | 'result'>
    try {
      signal.throwIfAborted()
      let prepared: { cwd: string; ready?: () => Promise<void> } | undefined
      if (analysis) {
        failure = 'workspace'
        await this.verifyAnalysisRoot(analysis)
        const cwd = await prepareAnalysisWorkspace(analysis.workspace, item.id, signal)
        failure = 'execution'
        prepared = { cwd, ready: () => this.transact((state) => {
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
      result = await executeRole(this.ctx, repository, item, run, prompt, history, signal, prepared, started, documents,
        (id, cwd) => this.attachWorkspace(id, cwd, repositories.length > 1 && cwd !== repository?.path ? item.title : undefined))
      if (result.status !== 'failed') failure = undefined
    } catch (error) {
      if (signal.aborted) {
        failure = undefined
        result = { status: 'interrupted', outcome: 'interrupted', result: '' }
      } else if (this.storageFailure) {
        throw this.storageFailure
      } else {
        this.ctx.logger.error(`requirements-pipeline: invocation ${run.id} failed`, error)
        if (analysis && error instanceof PipelineError) diagnostic = error.message
        result = { status: 'failed', outcome: failure === 'workspace' ? 'workspaceFailed' : 'executionFailed', result: diagnostic ?? '' }
      }
    }
    await this.transact((state) => {
      const saved = state.runs.find(entry => entry.id === run.id)
      requireCondition(saved, 'missing', 'The reserved invocation record is missing.')
      if (signal.aborted) {
        failure = undefined
        diagnostic = undefined
        result = { status: 'interrupted', outcome: 'interrupted', result: '' }
      }
      Object.assign(saved, result, { ended: Date.now() })
      if (run.stage === 'done') {
        if (result.status === 'success') saved.documents = run.archiveTargets ?? documentsForStage(state.workflowDiagram, run.stage)
        return
      }
      const current = editable(state, item.id)
      const currentAnalysis = run.initialAnalysis ? current.analysis : undefined
      if (currentAnalysis) {
        currentAnalysis.status = result.status
        if (failure) currentAnalysis.failure = failure
        else delete currentAnalysis.failure
        if (diagnostic) currentAnalysis.error = diagnostic
        else delete currentAnalysis.error
      }
      if (result.status === 'success' && run.trigger === 'run' && run.stage !== 'audit' && !current.autoExcluded
        && allowsStageAutomation(state.workflowDiagram, run.stage)
        && (run.initialAnalysis || automaticEnabled(state, current))) advance(state, current, true)
    }, undefined, true)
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
      const decision = await this.transact((state) => {
        if (applyDueSchedules(state, Date.now())) return { kind: 'scheduled' } as const
        const item = nextAutomatic(state)
        if (item === undefined) return undefined
        const trigger = automaticTrigger(state, item.stage)
        requireCondition(trigger, 'invalid', 'Bind a role operation before starting this milestone.')
        return { kind: 'invocation', invocation: reserveInvocation(state, item, trigger, '', item.analysis?.retryOf ?? null, true) } as const
      }, value => value !== undefined)
      if (decision === undefined) {
        this.armScheduleTimer()
        return
      }
      if (decision.kind === 'invocation') this.launch(decision.invocation)
    }
  }
}
