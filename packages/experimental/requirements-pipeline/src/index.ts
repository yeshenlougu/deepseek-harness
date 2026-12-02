/** Owner-only Host service for the requirements pipeline. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { KvUnit } from '@deepseek-ai/dsh-storage'
import { changeCheckout, checkoutRoot, fetchUpstream, scan, status } from './git.ts'
import { executeRole } from './execute.ts'
import { automaticMilestones } from './milestones.ts'
import { stateSchema } from './storage.ts'
import { advance, automaticEnabled, editable, initialState, nextAutomatic, PipelineError, requireCondition, requirementAt, reserve } from './workflow.ts'
import type { ActiveStage, AutomaticMilestone, Binding, Criterion, PipelineState, Priority, Repository, RepositoryId, RepositoryStatus, Requirement, RequirementId, Run, RunId, Trigger } from './types.ts'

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
  }
}

type Invocation = {
  item: Requirement
  run: Run
  prompt: string
  repository: Repository
  history: Run[]
}

function reserveInvocation(state: PipelineState, item: Requirement, trigger: Trigger, input: string, retryOf: RunId | null): Invocation {
  const reserved = reserve(state, item, trigger, input, retryOf)
  return {
    item, ...reserved, repository: repositoryAt(state, reserved.run.repo), history: state.runs.filter(run => run.item === item.id),
  }
}

/** Persists workflow mutations before publishing state or dispatching agent work. */
export default class RequirementsPipeline extends TypertRemoteService {
  static inject = ['typert', 'storage', 'storage.backend.json', 'agentLoop', 'agentDefaultModel', 'agentPresets']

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

  constructor(ctx: Context) {
    super(ctx, 'requirementsPipeline')
    const backend = ctx.storage.backend.get('json')
    if (!backend?.kv) throw new PipelineError('storage', 'The requirements pipeline requires JSON profile storage.')
    this.opened = backend.kv.open({ name: 'requirements_pipeline', version: 1, tables: [], hasGlobal: true })
    this.ready = this.load()
    void this.ready.then(() => this.pump(), (error) => { ctx.logger.error('requirements-pipeline: could not load profile data', error) })
    ctx.effect(() => async () => {
      this.lifetime.abort()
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
      const interrupted = state.runs.filter(run => run.status === 'running')
      for (const run of interrupted) {
        run.status = 'interrupted'
        run.outcome = 'interrupted'
        run.ended = Date.now()
      }
      if (interrupted.length) await unit.setGlobal({ ...state, revision: ++state.revision })
      this.state = state
    } catch (cause) {
      this.storageFailure = new PipelineError('storage', 'Pipeline data could not be loaded. Check the Host log before restarting the plugin.', { cause })
      throw this.storageFailure
    }
  }

  private async available(): Promise<void> {
    await this.ready
    if (this.storageFailure) throw this.storageFailure
    this.lifetime.signal.throwIfAborted()
  }

  private transact<T>(change: (draft: PipelineState) => T | Promise<T>, shouldCommit: (value: T) => boolean = () => true): Promise<T> {
    const operation = this.pending.then(async () => {
      await this.available()
      const draft = structuredClone(this.state)
      const value = await change(draft)
      if (!shouldCommit(value)) return value
      draft.revision++
      try {
        await (await this.opened).setGlobal(draft)
      } catch (cause) {
        this.storageFailure = new PipelineError('storage', 'Pipeline data could not be saved. Check the Host log before restarting the plugin.', { cause })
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

  private edit<T>(operation: (state: PipelineState) => T): Promise<T> {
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
    while (!active.aborted) {
      const snapshot = await this.snapshot()
      if (snapshot.revision !== revision) {
        revision = snapshot.revision
        yield snapshot
      }
      if (active.aborted) return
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
        requireCondition(!state.runs.some(run => run.repo === id && run.status === 'running'), 'running', 'Wait for the active invocation before changing the checkout.')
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

  /** Replace the repository associations before the first invocation pins the primary checkout.
   * @param id - Requirement with no invocation history.
   * @param repo - Primary checkout, or null to clear the association and prevent dispatch.
   * @param relatedRepos - Distinct registered checkouts for reference only. They require a primary checkout and must exclude it.
   * @throws If the selection is invalid or an invocation already exists, no associations change.
   */
  @Remote async setRepositories(id: RequirementId, repo: RepositoryId | null, relatedRepos: RepositoryId[]): Promise<void> {
    await this.edit((state) => {
      const item = editable(state, id)
      requireCondition(!state.runs.some(run => run.item === id), 'invalid', 'Repository associations cannot change after the first invocation.')
      const association = repositoryAssociation(state, repo, relatedRepos)
      item.repo = association.repo
      if (association.relatedRepos === undefined) delete item.relatedRepos
      else item.relatedRepos = association.relatedRepos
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
      item.visit++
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
      requireCondition(!item.block && (item.stage === 'audit' || item.stage === 'acceptance'), 'blocked', 'Only unblocked audit and acceptance requirements can be returned.')
      item.feedback = text(reason, 4_000)
      item.stage = 'rework'
      item.visit++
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
   * @param enabled - Whether to enable the lane. An individual requirement can also enable this stage.
   */
  @Remote async setStageAutomatic(stage: AutomaticMilestone, enabled: boolean): Promise<void> {
    await this.edit((state) => {
      requireCondition(automaticMilestones.includes(stage), 'invalid', 'This stage does not support automatic execution.')
      state.stageAutomation = automaticMilestones.filter(entry =>
        entry === stage ? enabled : state.stageAutomation?.includes(entry) === true,
      )
    })
  }

  /** Set automatic execution for one requirement milestone. Audit still requires confirmation.
   * @param id - Requirement to update.
   * @param stage - Milestone to configure, including future visits.
   * @param enabled - Whether this requirement enables the stage independently of its lane.
   */
  @Remote async setMilestoneAutomation(id: RequirementId, stage: AutomaticMilestone, enabled: boolean): Promise<void> {
    await this.edit((state) => {
      const item = requirementAt(state, id)
      requireCondition(automaticMilestones.includes(stage), 'invalid', 'This milestone requires manual confirmation.')
      item.automaticMilestones = automaticMilestones.filter(entry => entry === stage ? enabled : item.automaticMilestones.includes(entry))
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

  /** Start an invocation, or retry one using its original prompt version and input.
   * @param id - Requirement to run.
   * @param trigger - Stage trigger to invoke.
   * @param input - Additional input.
   * @param retryOf - Previous unsuccessful invocation, or null for a new run.
   */
  @Remote async invoke(id: RequirementId, trigger: Trigger, input: string, retryOf: RunId | null): Promise<void> {
    await this.owner(async () => {
      const supplied = text(input, 16_000, true)
      const invocation = await this.transact(state => reserveInvocation(state, editable(state, id), trigger, supplied, retryOf))
      this.launch(invocation)
    })
  }

  private launch({ item, run, prompt, repository, history }: Invocation): void {
    const task = this.complete(repository, item, run, prompt, history)
    this.tasks.add(task)
    void task.then(() => { this.tasks.delete(task); this.pump() }, (error) => {
      this.tasks.delete(task)
      if (!this.lifetime.signal.aborted) this.ctx.logger.error('requirements-pipeline: could not record invocation result', error)
    })
  }

  private async complete(repository: Repository, item: PipelineState['requirements'][number], run: Run, prompt: string, history: Run[]): Promise<void> {
    let result: Pick<Run, 'status' | 'outcome' | 'result'>
    try {
      result = await executeRole(this.ctx, repository, item, run, prompt, history, this.lifetime.signal)
    } catch (error) {
      if (this.lifetime.signal.aborted) return
      this.ctx.logger.error(`requirements-pipeline: invocation ${run.id} failed`, error)
      result = { status: 'failed', outcome: 'executionFailed', result: '' }
    }
    await this.transact((state) => {
      const saved = state.runs.find(entry => entry.id === run.id)
      requireCondition(saved, 'missing', 'The reserved invocation record is missing.')
      Object.assign(saved, result, { ended: Date.now() })
      if (result.status === 'success' && run.trigger === 'run' && run.stage !== 'audit') {
        const current = editable(state, item.id)
        if (automaticEnabled(state, current)) advance(state, current)
      }
    })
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
    void task.then(settle, (error) => {
      settle()
      if (!this.lifetime.signal.aborted) this.ctx.logger.error('requirements-pipeline: automatic dispatch failed', error)
    })
  }

  private async dispatchAutomatic(): Promise<void> {
    for (;;) {
      const invocation = await this.transact((state) => {
        const item = nextAutomatic(state)
        return item === undefined ? undefined : reserveInvocation(state, item, 'run', '', null)
      }, value => value !== undefined)
      if (invocation === undefined) return
      this.launch(invocation)
    }
  }
}
