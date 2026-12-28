/** Stage order, transition rules, and starter role functions. */
import { randomUUID } from 'node:crypto'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { defaultApproval, matchingCriteria, verdictFor } from './results.ts'
import { advanceMilestones, defaultPipelineConcurrency, defaultPipelineDefaults, returnMilestones } from './milestones.ts'
import { starterRolePrompts } from './starter-role-prompts.ts'
import { allowsAutomaticInitialAnalysis, allowsStageAutomation, milestoneRole } from './workflow-diagram.ts'
import { discussionStage, holdsCheckout, openDiscussion } from './discussions.ts'
import { documentsForStage } from './workflow-documents.ts'
import type { ActiveStage, ApprovalDecision, PipelineRefusalReason, PipelineState, Priority, RepositoryId, Requirement, RequirementId, ReviewId, ReviewRequest, Run, RunId, Stage, Trigger, WaitingReason } from './types.ts'

const priorityRank: Record<Priority, number> = { low: 0, normal: 1, high: 2, urgent: 3 }

/** Expected pipeline and checkout failures. */
export class PipelineError extends HarnessError {
  constructor(readonly reason: PipelineRefusalReason, message: string, options?: ErrorOptions) {
    super(message, reason === 'repositoryRequired' ? 'PIPELINE_REPOSITORY_REQUIRED' : `PIPELINE_${reason.toUpperCase()}`, options)
  }
}

/** Reject commands that do not satisfy a workflow precondition.
 * @param condition - Required condition.
 * @param reason - Recovery category.
 * @param message - Diagnostic for the failed condition.
 * @returns No value. On return, TypeScript narrows `condition` to a truthy value.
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
    defaults: { ...defaultPipelineDefaults }, concurrency: { ...defaultPipelineConcurrency },
    roles: {
      analysis: { calls: { run: { template: 'technical-analysis', version: 1 } } },
      design: { calls: { chat: { template: 'design-chat', version: 1 }, finalize: { template: 'design-finalize', version: 1 } } },
      development: { calls: { run: { template: 'development', version: 1 } } },
      rework: { calls: { run: { template: 'rework', version: 1 } } },
      audit: { calls: { run: { template: 'audit', version: 1 } } },
      acceptance: { calls: { chat: { template: 'acceptance-chat', version: 1 }, finalize: { template: 'acceptance-finalize', version: 1 } } },
    },
    templates: starterRolePrompts.map(({ id, prompt }) => ({ id, versions: [{ version: 1, prompt }] })),
  }
}

/** Resolve an unfinished requirement, including one with an active invocation.
 * @param state - Current transaction snapshot.
 * @param id - Requirement to resolve.
 * @returns The matching unfinished requirement.
 */
export function requirementAt(state: PipelineState, id: RequirementId): Requirement {
  const item = state.requirements.find(entry => entry.id === id)
  requireCondition(item && item.stage !== 'done', 'missing', 'No editable requirement matches this ID.')
  return item
}

/** Resolve a requirement for an explicit role invocation, including its completed milestone.
 * @param state - Current transaction snapshot.
 * @param id - Requirement to invoke.
 * @returns The unfinished or completed requirement without an active invocation.
 */
export function invocable(state: PipelineState, id: RequirementId): Requirement {
  const item = state.requirements.find(entry => entry.id === id)
  requireCondition(item, 'missing', 'No requirement matches this ID.')
  requireCondition(!state.runs.some(run => run.item === id && holdsCheckout(run)), 'running', 'The requirement has an active invocation.')
  if (item.stage !== 'done') return editable(state, id)
  return item
}

/** Resolve an editable requirement.
 * @param state - Current transaction snapshot.
 * @param id - Requirement to resolve.
 * @returns Requirement without an active invocation.
 */
export function editable(state: PipelineState, id: RequirementId): Requirement {
  const item = requirementAt(state, id)
  requireCondition(!state.runs.some(run => run.item === id && holdsCheckout(run)), 'running', 'The requirement has an active invocation.')
  return item
}

/** Check eligibility to advance under the current requirement and lane settings, including while the stage drains.
 * @param state - Current transaction snapshot.
 * @param item - Requirement whose current stage is being evaluated.
 * @returns Whether the node and board enable the stage and the requirement is not excluded.
 */
export function automaticEnabled(state: PipelineState, item: Requirement): boolean {
  return !state.paused && !item.registered && !item.manualResume && item.autoExcluded !== true && (item.stage !== 'audit' || item.flow?.audit !== false)
    && allowsStageAutomation(state.workflowDiagram, item.stage)
    && state.stageAutomation?.some(stage => stage === item.stage) === true
}

/** Test a repository against all active reservations, including analysis of related checkouts.
 * @param state - Current transaction snapshot.
 * @param id - Repository to check.
 * @returns Whether the repository is in use by an invocation.
 */
export function repositoryBusy(state: PipelineState, id: RepositoryId): boolean {
  const path = state.repositories.find(repo => repo.id === id)?.path
  const same = (other: RepositoryId) => other === id || (path !== undefined && state.repositories.some(repo =>
    repo.id === other && checkoutKey(repo.path) === checkoutKey(path)))
  return state.runs.some(run => holdsCheckout(run) && ((run.repo !== null && same(run.repo)) || run.repositories?.some(same)))
}

/** Canonical filesystem key for a registered Git root.
 * @param path - Real path of the checkout.
 * @returns A case-insensitive key on Windows.
 */
export function checkoutKey(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

/** Evaluate the configured role and global admission limits.
 * @param state - Profile reservations.
 * @param stage - Role requesting a slot.
 * @returns Whether one more invocation can be admitted.
 */
export function hasCapacity(state: PipelineState, stage: Stage): boolean {
  const active = state.runs.filter(run => holdsCheckout(run))
  const limits = state.concurrency ?? defaultPipelineConcurrency
  if (active.length >= limits.global) return false
  if (stage === 'acceptance' || stage === 'done') return true
  if (stage === 'development' || stage === 'rework') {
    return active.filter(run => run.stage === stage).length < limits[stage]
  }
  return active.filter(run => run.stage === stage).length < limits[stage]
}

function associatedRepositories(item: Requirement): RepositoryId[] {
  if (item.repo === null) return []
  return item.stage === 'analysis' || item.stage === 'design' ? [item.repo, ...item.relatedRepos ?? []] : [item.repo]
}

function retryTarget(state: PipelineState, item: Requirement, trigger: Trigger, retryOf: RunId): Run {
  const earlier = state.runs.find(run =>
    run.id === retryOf && run.item === item.id && run.visit === item.visit && run.stage === item.stage && run.trigger === trigger,
  )
  requireCondition(earlier && earlier.status !== 'running' && earlier.status !== 'success', 'invalid', 'Only an unsuccessful invocation from this stage visit can be retried.')
  return earlier
}

function reservedRepositories(item: Requirement, earlier?: Run): RepositoryId[] {
  if (!earlier?.initialAnalysis) return associatedRepositories(item)
  return earlier.repositories ?? (earlier.repo === null ? [] : [earlier.repo])
}

/** Persist an explicit retry request for dispatch under the initial analysis queue limits.
 * @param state - Current transaction snapshot.
 * @param item - Requirement with a completed analysis attempt.
 * @param trigger - Trigger from the original invocation.
 * @param retryOf - Unsuccessful attempt to repeat.
 */
export function queueInitialAnalysisRetry(state: PipelineState, item: Requirement, trigger: Trigger, retryOf: RunId): void {
  const prior = retryTarget(state, item, trigger, retryOf)
  const analysis = item.analysis
  requireCondition(prior.initialAnalysis && analysis && item.stage === 'analysis', 'invalid', 'Only an initial analysis attempt can be queued here.')
  requireCondition(analysis.status !== 'queued' && analysis.status !== 'preparing' && analysis.status !== 'running', 'running', 'The technical analysis already has a pending attempt.')
  requireCondition(!item.block, 'blocked', 'Unblock the requirement before retrying technical analysis.')
  analysis.status = 'queued'
  analysis.retryOf = retryOf
}

interface DispatchIndex {
  active: Run[]
  occupied: Set<RepositoryId>
  latest: Map<RequirementId, Run>
  running: Set<RequirementId>
}

function dispatchIndex(state: PipelineState): DispatchIndex {
  const active: Run[] = []
  const occupied = new Set<RepositoryId>()
  const latest = new Map<RequirementId, Run>()
  const running = new Set<RequirementId>()
  for (const run of state.runs) {
    latest.set(run.item, run)
    if (!holdsCheckout(run)) continue
    active.push(run)
    running.add(run.item)
    if (run.repo) occupied.add(run.repo)
    for (const id of run.repositories ?? []) occupied.add(id)
  }
  const paths = new Set(state.repositories.filter(repo => occupied.has(repo.id)).map(repo => checkoutKey(repo.path)))
  for (const repo of state.repositories) if (paths.has(checkoutKey(repo.path))) occupied.add(repo.id)
  return { active, occupied, latest, running }
}

function reasonFor(state: PipelineState, item: Requirement, index: DispatchIndex): WaitingReason {
  if (index.running.has(item.id)) return 'active'
  if (item.block) return 'blocked'
  const latest = index.latest.get(item.id)
  const initial = item.stage === 'analysis' && item.analysis?.status === 'queued' ? item.analysis : undefined
  if (latest?.visit === item.visit && !initial?.retryOf) {
    if (openDiscussion(latest)) return 'discussion'
    if (latest.status !== 'success') return 'failed'
    if (item.stage === 'done') return 'complete'
    return latest.reviewId ? 'review' : 'manual'
  }
  if (!automaticTrigger(state, item.stage)) return item.stage === 'done' ? 'complete' : 'node'
  if (!initial?.retryOf) {
    if (item.registered || item.manualResume) return 'manual'
    if (state.paused) return 'paused'
    if (item.autoExcluded) return 'excluded'
    if (state.drainedStages?.includes(item.stage)) return 'drained'
    if (!state.stageAutomation?.includes(item.stage)) return 'board'
    if (!automaticEnabled(state, item)) return 'node'
  }
  if (!initial && item.repo === null) return 'repository'
  if (!initial && !item.tasks.length) return 'criteria'
  if (associatedRepositories(item).some(id => index.occupied.has(id))) return 'checkout'
  const limits = state.concurrency ?? defaultPipelineConcurrency
  if (index.active.length >= limits.global) return 'capacity'
  if (item.stage !== 'acceptance' && item.stage !== 'done'
    && index.active.filter(run => run.stage === item.stage).length >= limits[item.stage]) return 'capacity'
  return 'ready'
}

/** Project the same eligibility used by automatic dispatch without persisting derived explanations.
 * @param state - Committed profile.
 * @returns A board snapshot with current waiting reasons.
 */
export function boardState(state: PipelineState): PipelineState {
  const index = dispatchIndex(state)
  return { ...state, requirements: state.requirements.map(item => ({ ...item, waiting: reasonFor(state, item, index) })) }
}

/** Find the highest-priority eligible requirement using one pass over the invocation history.
 * @param state - Current committed workflow snapshot.
 * @param eligible - Whether the Host can reserve a new invocation right now.
 * @returns Next eligible requirement, or undefined when every milestone waits.
 */
export function nextAutomatic(state: PipelineState, eligible: (item: Requirement) => boolean = () => true): Requirement | undefined {
  const index = dispatchIndex(state)
  let selected: Requirement | undefined
  let selectedRank = -1
  for (const item of state.requirements) {
    const rank = priorityRank[item.priority ?? 'normal']
    if (rank <= selectedRank || !eligible(item) || reasonFor(state, item, index) !== 'ready') continue
    selected = item
    selectedRank = rank
  }
  return selected
}

/** Select the terminal operation the dispatcher can invoke for a stage.
 * @param state - Profile workflow and role bindings.
 * @param stage - Requirement stage.
 * @returns Finalize for a discussion role, run for an execution role, or undefined for an unbound milestone.
 */
export function automaticTrigger(state: PipelineState, stage: Stage): 'finalize' | 'run' | undefined {
  const role = milestoneRole(state.workflowDiagram, stage)
  if (role === undefined) return undefined
  if (state.roles[role].calls.finalize) return 'finalize'
  if (state.roles[role].calls.run) return 'run'
}

/** Publish terminal documents and issue a fresh token for the exact evidence under review.
 * @param run - Successful invocation at settlement.
 */
export function openReview(run: Run): void {
  run.documents = run.archiveTargets ?? []
  run.reviewId = randomUUID() as ReviewId
  run.approval = 'pending'
  run.stageResult ??= { verdict: 'unverified', criteria: [], tests: [], summary: '' }
}

/** Check the automatic approval policy independently of the queue.
 * @param state - Current board controls.
 * @param item - Requirement to advance.
 * @param run - Result to evaluate.
 * @returns True only for a verified pass and an automatic approval policy.
 */
export function canAutoApprove(state: PipelineState, item: Requirement, run: Run): boolean {
  const node = state.workflowDiagram?.nodes.find(node => node.id === item.stage)
  const policy = node?.approval ?? defaultApproval(item.stage)
  return policy === 'automatic' && !item.autoExcluded && !item.block && matchingCriteria(run, item.tasks)
    && verdictFor(item.tasks, run.stageResult) === 'pass' && run.approval === 'pending'
}

/** Create a guarded decision from an exact review snapshot.
 * @param run - Reviewed invocation.
 * @param action - Requested disposition.
 * @param reason - Owner explanation or automatic rework reason.
 * @returns The immutable coordinates reviewed.
 */
export function decisionFor(run: Run, action: ReviewRequest['action'], reason = ''): ReviewRequest {
  requireCondition(run.reviewId, 'result', 'Run the node to obtain a reviewable report.')
  return { id: run.item, runId: run.id, visit: run.visit, reviewId: run.reviewId, action, reason }
}

/** Commit one decision against an exact invocation and visit.
 * @param state - Current profile.
 * @param item - Current requirement.
 * @param request - Displayed report, action and reason.
 * @param actor - Owner or automatic policy.
 */
export function decide(state: PipelineState, item: Requirement, request: ReviewRequest, actor: ApprovalDecision['actor']): void {
  requireCondition(item.stage !== 'done' && !item.block, 'blocked', 'The requirement cannot advance.')
  const run = state.runs.findLast(entry => entry.item === item.id && entry.visit === item.visit)
  requireCondition(run && run.item === request.id && run.id === request.runId && run.visit === request.visit
    && run.reviewId === request.reviewId && run.stage === item.stage && matchingCriteria(run, item.tasks)
    && (run.approval === 'pending' || run.approval === 'invalidated'), 'documentChanged', 'Reopen the current review.')
  requireCondition(run.status === 'success' && !openDiscussion(run), 'result', 'Complete the current stage invocation before confirming.')
  requireCondition(actor === 'owner' || (request.action === 'approve' && canAutoApprove(state, item, run)),
    'result', 'Automatic approval requires a verified pass.')
  if (request.action === 'approve') {
    requireCondition(verdictFor(item.tasks, run.stageResult) === 'pass' && run.approval === 'pending',
      'result', 'A verified pass is required. Return the report or record an explicit exception.')
  } else requireCondition(request.reason.trim(), 'invalid', 'Provide a reason for this decision.')
  const revisions = (run.documents ?? []).flatMap((document) => {
    const revision = run.revisions?.findLast(value => value.nodeId === document.nodeId)
    return revision ? [revision.id] : []
  })
  run.decisions ??= []
  run.decisions.push({ ...request, actor, at: Date.now(), revisions })
  const returning = request.action === 'return' || request.action === 'request-info'
  run.approval = returning ? 'returned' : 'approved'
  const role = item.stage
  let destination: Stage = advanceMilestones[role]
  if (returning) {
    item.feedback = request.reason
    destination = request.action === 'return' ? returnMilestones[role] ?? role : role
    if (destination === role) {
      item.manualResume = true
      if (role === 'analysis' && item.analysis) item.analysis = { workspace: item.analysis.workspace, status: 'queued' }
    }
  }
  enterStage(item, destination, actor === 'owner' ? 'owner' : role)
  const transition = item.transitions?.at(-1)
  if (transition && request.reason) transition.reason = request.reason
}

/** Advance after a successful terminal trigger for the current visit.
 * @param state - Current transaction snapshot.
 * @param item - Requirement to advance.
 * @param automatic - Whether the role result advanced the requirement without owner confirmation.
 */
export function advance(state: PipelineState, item: Requirement, automatic = false): void {
  const run = state.runs.findLast(run => run.item === item.id && run.visit === item.visit)
  requireCondition(run?.stage === item.stage && run.trigger === automaticTrigger(state, item.stage)
    && run.status === 'success', 'result', 'Complete the current stage invocation before confirming.')
  decide(state, item, decisionFor(run, 'approve'), automatic ? 'automatic' : 'owner')
}

/** Record a transition in the same transaction as the requirement's stage and visit.
 * @param item - Requirement leaving its current stage.
 * @param destination - Stage being entered.
 * @param actor - Owner confirmation or the role that advanced automatically.
 */
export function enterStage(item: Requirement, destination: Stage, actor: 'owner' | ActiveStage): void {
  item.transitions ??= [{ stage: item.stage, visit: item.visit }]
  item.stage = destination
  item.visit++
  item.transitions.push({ stage: destination, visit: item.visit, actor })
}

/** Reserve capacity and repositories, and pin a prompt before invoking the agent.
 * @param state - Current transaction snapshot.
 * @param item - Requirement to run.
 * @param trigger - Role trigger to invoke.
 * @param input - Input for the invocation.
 * @param retryOf - Previous unsuccessful run whose input and version to reuse.
 * @param fromQueue - Whether the dispatcher owns the initial-analysis claim.
 * @returns Record to commit and exact prompt text.
 */
export function reserve(
  state: PipelineState, item: Requirement, trigger: Trigger, input: string, retryOf: RunId | null, fromQueue = false,
): { run: Run; prompt: string } {
  requireCondition(!item.block, 'blocked', 'The requirement is blocked.')
  requireCondition(!state.runs.some(run => run.item === item.id && holdsCheckout(run)), 'running', 'The requirement has an active invocation.')
  const queued = item.stage === 'analysis' && item.analysis?.status === 'queued' ? item.analysis : undefined
  const manualClaim = queued !== undefined && queued.retryOf === undefined && trigger === 'run' && retryOf === null
    && !allowsAutomaticInitialAnalysis(state, item)
  requireCondition(!queued || fromQueue || manualClaim, 'running', 'The first technical analysis is already queued.')
  const earlier = retryOf === null ? undefined : retryTarget(state, item, trigger, retryOf)
  const discussion = discussionStage(item.stage) && trigger === 'chat'
  requireCondition(!state.runs.some(run => run.item === item.id && openDiscussion(run)), 'running', 'End or finalize the active discussion first.')
  if (!queued) {
    requireCondition(!earlier?.initialAnalysis, 'invalid', 'Retry the initial analysis through its queue.')
    requireCondition(!state.runs.some(run => run.item === item.id && run.visit === item.visit && run.initialAnalysis), 'invalid', 'Retry or confirm the technical analysis already recorded for this stage.')
    if (!discussion) {
      requireCondition(item.tasks.length > 0, 'criteria', 'Add at least one subtask with an acceptance criterion.')
      requireCondition(item.repo !== null, 'repositoryRequired', 'Select a primary repository before running this requirement.')
    }
  }
  const repositories = reservedRepositories(item, earlier)
  requireCondition(!repositories.some(id => repositoryBusy(state, id)), 'running', 'A repository has an active invocation.')
  requireCondition(hasCapacity(state, item.stage), 'running', 'Wait for an active invocation to finish before running this stage.')
  const role = milestoneRole(state.workflowDiagram, item.stage)
  const currentBinding = role === undefined ? undefined : state.roles[role].calls[trigger]
  requireCondition(currentBinding, 'invalid', 'This trigger is unavailable in the current stage.')
  const binding = earlier ?? currentBinding
  const template = state.templates.find(entry => entry.id === binding.template)
  const version = template?.versions.find(entry => entry.version === binding.version)
  requireCondition(version, 'invalid', 'The bound role function version is unavailable.')
  const repo = earlier?.initialAnalysis ? earlier.repo : item.repo
  const run: Run = {
    id: randomUUID() as RunId, sessionId: `session-${randomUUID()}`, item: item.id, repo,
    ...(repositories.length > 1 ? { repositories } : {}), ...(queued ? { initialAnalysis: true } : {}),
    criteria: structuredClone(item.tasks),
    stage: item.stage, visit: item.visit, trigger, input: earlier?.input ?? input, template: binding.template, version: binding.version,
    ...(discussion ? { discussionOpen: true } : {}),
    ...(discussion || trigger === automaticTrigger(state, item.stage)
      ? { archiveTargets: documentsForStage(state.workflowDiagram, item.stage) } : {}),
    started: Date.now(), ended: null, status: 'running', outcome: '', result: '', retryOf, documents: [],
  }
  if (queued) {
    queued.status = 'preparing'
    queued.sessionId = run.sessionId
    delete queued.retryOf
  }
  delete item.manualResume
  delete item.registered
  state.runs.push(run)
  return { run, prompt: version.prompt }
}
