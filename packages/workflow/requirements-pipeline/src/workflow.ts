/** Stage order, transition rules, and starter role functions. */
import { randomUUID } from 'node:crypto'
import { requireCondition } from './errors.ts'
import { nodeFor, publishedWorkflow, routeDecision, routeInputs, standardWorkflow, starterWorkflows } from './graph.ts'
import { defaultApproval, matchingCriteria, missingEvidence, verdictFor } from './results.ts'
import { advanceMilestones, defaultPipelineConcurrency, defaultPipelineDefaults, returnMilestones } from './milestones.ts'
import { atVisit, selectActive } from './workflows.ts'
import { starterRolePrompts } from './starter-role-prompts.ts'
import { allowsAutomaticInitialAnalysis, allowsStageAutomation, milestoneRole } from './workflow-diagram.ts'
import { discussionStage, holdsCheckout, openDiscussion } from './discussions.ts'
import { documentsForVisit } from './workflow-documents.ts'
import type { ActiveStage, ApprovalDecision, PipelineState, Priority, RepositoryId, Requirement, RequirementId, ReviewId, ReviewRequest, Run, RunId, Stage, Trigger, WaitingReason } from './types.ts'

const priorityRank: Record<Priority, number> = { low: 0, normal: 1, high: 2, urgent: 3 }

export { PipelineError, requireCondition } from './errors.ts'

/** Create the initial profile workflow.
 * @returns Empty board with editable starter bindings.
 */
export function initialState(): PipelineState {
  return {
    version: 2, revision: 0, workflows: starterWorkflows(), defaultWorkflow: { template: standardWorkflow, version: 1 },
    requirements: [], repositories: [], runs: [],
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
  const node = nodeFor(state, item)
  const standard = !item.workflow || (item.workflow.template === standardWorkflow && item.workflow.version === 1)
  const allowed = standard ? allowsStageAutomation(state.workflowDiagram, item.stage) : node?.automatic === true
  return !state.paused && !item.registered && !item.manualResume && item.autoExcluded !== true && (!standard || item.stage !== 'audit' || item.flow?.audit !== false)
    && allowed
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
  return active.filter(run => run.stage === stage).length < limits[stage]
}

function associatedRepositories(state: PipelineState, item: Requirement): RepositoryId[] {
  const node = nodeFor(state, item)
  if (node?.workspace === 'none') return []
  if (node?.workspace === 'related') {
    const repo = item.relatedRepos?.[node.relatedIndex ?? 0]
    return repo ? [repo] : []
  }
  if (item.repo === null) return []
  if (node?.workspace === 'primary') return [item.repo]
  if (node?.workspace === 'all') return [item.repo, ...item.relatedRepos ?? []]
  return item.stage === 'analysis' || item.stage === 'design' ? [item.repo, ...item.relatedRepos ?? []] : [item.repo]
}

function retryTarget(state: PipelineState, item: Requirement, trigger: Trigger, retryOf: RunId): Run {
  const earlier = state.runs.find(run =>
    run.id === retryOf && run.item === item.id && run.visit === item.visit && run.stage === item.stage && run.trigger === trigger,
  )
  requireCondition(earlier && earlier.status !== 'running' && earlier.status !== 'success' && state.runs.findLast(run =>
    run.item === item.id && run.visit === item.visit)?.id === earlier.id, 'invalid', 'Only an unsuccessful invocation from this stage visit can be retried.')
  return earlier
}

function reservedRepositories(state: PipelineState, item: Requirement, earlier?: Run): RepositoryId[] {
  if (!earlier) return associatedRepositories(state, item)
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
  latest: Map<string, Run>
  running: Set<string>
}

function dispatchIndex(state: PipelineState): DispatchIndex {
  const active: Run[] = []
  const occupied = new Set<RepositoryId>()
  const latest = new Map<string, Run>()
  const running = new Set<string>()
  for (const run of state.runs) {
    latest.set(`${run.item}:${run.visit}`, run)
    if (!holdsCheckout(run)) continue
    active.push(run)
    running.add(`${run.item}:${run.visit}`)
    if (run.repo) occupied.add(run.repo)
    for (const id of run.repositories ?? []) occupied.add(id)
  }
  const paths = new Set(state.repositories.filter(repo => occupied.has(repo.id)).map(repo => checkoutKey(repo.path)))
  for (const repo of state.repositories) if (paths.has(checkoutKey(repo.path))) occupied.add(repo.id)
  return { active, occupied, latest, running }
}

function reasonFor(state: PipelineState, item: Requirement, index: DispatchIndex): WaitingReason {
  const key = `${item.id}:${item.visit}`
  if (index.running.has(key)) return 'active'
  if (item.block) return 'blocked'
  const latest = index.latest.get(key)
  const node = nodeFor(state, item)
  const initial = item.stage === 'analysis' && item.analysis?.status === 'queued' ? item.analysis : undefined
  if (latest?.visit === item.visit && !initial?.retryOf) {
    if (openDiscussion(latest)) return 'discussion'
    if (latest.status !== 'success') return 'failed'
    if (item.stage === 'done') return 'complete'
    return latest.reviewId ? 'review' : 'manual'
  }
  if (node?.kind === 'human') return item.registered ? 'manual' : 'review'
  if (!automaticTrigger(state, item.stage, item)) return item.stage === 'done' ? 'complete' : 'node'
  if (!initial?.retryOf) {
    if (item.registered || item.manualResume || item.workflow?.nodes.find(node => node.visit === item.visit)?.held) return 'manual'
    if (state.paused) return 'paused'
    if (item.autoExcluded) return 'excluded'
    if (state.drainedStages?.includes(item.stage)) return 'drained'
    if (!state.stageAutomation?.includes(item.stage)) return 'board'
    if (!automaticEnabled(state, item)) return 'node'
  }
  const repositories = associatedRepositories(state, item)
  if (!initial && node?.workspace !== 'none' && !repositories.length) return 'repository'
  if (!initial && !item.tasks.length && node?.workspace !== 'none') return 'criteria'
  if (repositories.some(id => index.occupied.has(id))) return 'checkout'
  const limits = state.concurrency ?? defaultPipelineConcurrency
  if (index.active.length >= limits.global) return 'capacity'
  if (item.stage !== 'acceptance' && item.stage !== 'done'
    && index.active.filter(run => run.stage === item.stage).length >= limits[item.stage]) return 'capacity'
  return 'ready'
}

/** Enumerate unfinished branches in deterministic activation order.
 * @param state - Profile containing the pinned graph.
 * @param item - Requirement as stored.
 * @returns Branch-specific views, or the single compatibility visit.
 */
export function activeVisits(state: PipelineState, item: Requirement): Requirement[] {
  return item.workflow?.nodes.filter(node => node.status === 'active').map(node => atVisit(state, item, node.visit)) ?? [item]
}

/** Project the same eligibility used by automatic dispatch without persisting derived explanations.
 * @param state - Committed profile.
 * @returns A board snapshot with current waiting reasons.
 */
export function boardState(state: PipelineState): PipelineState {
  const index = dispatchIndex(state)
  const requirements = state.requirements.map((item) => {
    const active = activeVisits(state, item)
    const branches = active.map(visit => ({
      nodeId: nodeFor(state, visit)?.id ?? visit.stage, stage: visit.stage, visit: visit.visit, waiting: reasonFor(state, visit, index),
    }))
    const waiting = reasonFor(state, item, index)
    return branches.length > 1 ? { ...item, waiting, branches } : { ...item, waiting }
  })
  return { ...state, requirements }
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
    if (rank <= selectedRank || !eligible(item)) continue
    for (const visit of activeVisits(state, item)) {
      if (reasonFor(state, visit, index) !== 'ready') continue
      selected = visit
      selectedRank = rank
      break
    }
  }
  return selected
}

/** Select the terminal operation the dispatcher can invoke for a stage.
 * @param state - Profile workflow and role bindings.
 * @param stage - Requirement stage.
 * @param item - Optional pinned workflow visit.
 * @returns Finalize for a discussion role, run for an execution role, or undefined for an unbound milestone.
 */
export function automaticTrigger(state: PipelineState, stage: Stage, item?: Requirement): 'finalize' | 'run' | undefined {
  const node = item && nodeFor(state, item)
  const standard = item?.workflow?.template === standardWorkflow && item.workflow.version === 1
  if (node?.kind === 'human' || (node?.kind === 'end' && !standard)) return undefined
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
  const node = nodeFor(state, item)
  const legacy = item.workflow?.template === standardWorkflow && item.workflow.version === 1
  const setting = legacy || !node ? state.workflowDiagram?.nodes.find(value => value.id === item.stage)?.approval : undefined
  const policy = setting ?? node?.approval ?? defaultApproval(item.stage)
  if (missingEvidence(run, node?.evidence ?? []).length || run.delivery?.some(value => value.stale)) return false
  if (run.inputs?.some(input => !input.revision)) return false
  return policy === 'automatic' && !state.paused && !item.autoExcluded && !item.block && matchingCriteria(run, item.tasks)
    && verdictFor(item.tasks, run.stageResult) === 'pass' && run.approval === 'pending'
}

/** Return only explicit negative outcomes along a configured bounded edge.
 * @param state - Published policy and current pause controls.
 * @param item - Active visit.
 * @param run - Terminal result.
 * @returns Whether this automatic return is within the node budget.
 */
export function canAutoReturn(state: PipelineState, item: Requirement, run: Run): boolean {
  const node = nodeFor(state, item)
  if (!node?.autoRework || !item.workflow || item.block || state.paused || item.autoExcluded) return false
  const count = item.workflow.reworks.find(value => value.nodeId === node.id)?.count ?? 0
  return run.status === 'success' && run.approval === 'pending' && matchingCriteria(run, item.tasks)
    && verdictFor(item.tasks, run.stageResult) === 'fail' && count < (node.reworkLimit ?? 2)
    && publishedWorkflow(state, item.workflow)?.definition.routes.some(route => route.source === node.id && route.port === 'return') === true
}

/** Commit a human-only node decision without fabricating an Agent or Session.
 * @param state - Workflow transaction.
 * @param item - Selected visit.
 * @param accepted - Approve or follow the configured return path.
 * @param reason - Owner's assessment of the supporting inputs.
 */
export function reviewHuman(state: PipelineState, item: Requirement, accepted: boolean, reason: string): void {
  requireCondition(nodeFor(state, item)?.kind === 'human' && !item.block && reason.trim() && reason.length <= 4_000,
    'invalid', 'Review the current human approval node and provide a reason.')
  routeReviewedNode(state, item, { action: accepted ? 'approve' : 'return', reason: reason.trim() }, 'owner')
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
  const automaticReturn = actor === 'automatic' && request.action === 'return' && canAutoReturn(state, item, run)
  requireCondition(actor === 'owner' || automaticReturn || (request.action === 'approve' && canAutoApprove(state, item, run)),
    'result', 'Automatic approval requires a verified pass.')
  if (request.action === 'approve') {
    requireCondition(!missingEvidence(run, nodeFor(state, item)?.evidence ?? []).length,
      'result', 'Verify all required delivery evidence before approval.')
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
  if (item.workflow) {
    if (automaticReturn) {
      const nodeId = nodeFor(state, item)?.id
      requireCondition(nodeId, 'missing', 'A rework rule must belong to a published node.')
      const prior = item.workflow.reworks.find(value => value.nodeId === nodeId)
      if (prior) prior.count++
      else item.workflow.reworks.push({ nodeId, count: 1 })
    }
    routeReviewedNode(state, item, request, actor, run.id)
    return
  }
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

function routeReviewedNode(
  state: PipelineState, item: Requirement, request: Pick<ReviewRequest, 'action' | 'reason'>, actor: ApprovalDecision['actor'], runId?: RunId,
): void {
  const original = requirementAt(state, item.id)
  const cursor = original.workflow
  const graph = cursor && publishedWorkflow(state, cursor)?.definition
  const visit = cursor?.nodes.find(node => node.visit === item.visit && node.status === 'active')
  requireCondition(graph && cursor && visit && item.stage !== 'done', 'documentChanged', 'Refresh the current workflow visit.')
  const returning = request.action === 'return' || request.action === 'request-info'
  let port: 'pass' | 'return' | 'retry' = 'pass'
  if (returning) {
    original.feedback = request.reason
    port = request.action === 'request-info' ? 'retry' : 'return'
    if (!graph.routes.some(edge => edge.source === visit.nodeId && edge.port === 'return')) port = 'retry'
  }
  visit.actor = actor
  visit.at = Date.now()
  if (runId) visit.runId = runId
  if (request.reason) visit.reason = request.reason
  const source = item.stage
  const activated = routeDecision(graph, cursor, visit, routeInputs(original), port)
  selectActive(state, original, cursor)
  for (const next of activated) {
    if (returning) next.feedback = request.reason
    if (port === 'retry') next.held = true
    const stage = atVisit(state, original, next.visit).stage
    if (stage === 'analysis' && cursor.template === standardWorkflow && original.analysis) original.analysis = { workspace: original.analysis.workspace, status: 'queued' }
    original.transitions ??= []
    original.transitions.push({ stage, visit: next.visit, actor: actor === 'owner' ? 'owner' : source,
      ...(request.reason ? { reason: request.reason } : {}) })
  }
}

/** Advance after a successful terminal trigger for the current visit.
 * @param state - Current transaction snapshot.
 * @param item - Requirement to advance.
 * @param automatic - Whether the role result advanced the requirement without owner confirmation.
 */
export function advance(state: PipelineState, item: Requirement, automatic = false): void {
  const run = state.runs.findLast(run => run.item === item.id && run.visit === item.visit)
  requireCondition(run?.stage === item.stage && run.trigger === automaticTrigger(state, item.stage, item)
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
  requireCondition(!state.runs.some(run => run.item === item.id && run.visit === item.visit && holdsCheckout(run)), 'running', 'The requirement has an active invocation.')
  const queued = item.stage === 'analysis' && item.analysis?.status === 'queued' ? item.analysis : undefined
  const held = item.workflow?.nodes.find(value => value.visit === item.visit)?.held
  const manualClaim = queued !== undefined && queued.retryOf === undefined && trigger === 'run' && retryOf === null
    && (held || !allowsAutomaticInitialAnalysis(state, item))
  requireCondition(!queued || fromQueue || manualClaim, 'running', 'The first technical analysis is already queued.')
  const earlier = retryOf === null ? undefined : retryTarget(state, item, trigger, retryOf)
  const node = nodeFor(state, item)
  const previous = state.runs.findLast(run => run.item === item.id && run.visit === item.visit)
  requireCondition(!previous?.reviewId || previous.approval === 'invalidated', 'result', 'Resolve the current review before rerunning.')
  requireCondition(!node || node.kind !== 'end' || (item.workflow?.template === standardWorkflow && item.workflow.version === 1),
    'invalid', 'The published workflow has finished.')
  requireCondition(node?.kind !== 'human', 'invalid', 'This node requires owner review.')
  const discussion = discussionStage(item.stage) && trigger === 'chat'
  requireCondition(!discussion || !node || node.kind === 'discussion', 'invalid', 'Choose the configured node trigger.')
  requireCondition(!state.runs.some(run => run.item === item.id && run.visit === item.visit && openDiscussion(run)), 'running', 'End or finalize the active discussion first.')
  if (!queued) {
    requireCondition(!earlier?.initialAnalysis, 'invalid', 'Retry the initial analysis through its queue.')
    requireCondition(!state.runs.some(run => run.item === item.id && run.visit === item.visit && run.initialAnalysis), 'invalid', 'Retry or confirm the technical analysis already recorded for this stage.')
    if (!discussion && node?.workspace !== 'none') {
      requireCondition(item.tasks.length > 0, 'criteria', 'Add at least one subtask with an acceptance criterion.')
      requireCondition(associatedRepositories(state, item).length, 'repositoryRequired', 'Select a primary repository before running this requirement.')
    }
  }
  const repositories = reservedRepositories(state, item, earlier)
  requireCondition(!repositories.some(id => repositoryBusy(state, id)), 'running', 'A repository has an active invocation.')
  requireCondition(hasCapacity(state, item.stage), 'running', 'Wait for an active invocation to finish before running this stage.')
  const role = milestoneRole(state.workflowDiagram, item.stage)
  const profile = state.roleProfiles?.find(value => value.id === (node?.role ?? role))
  const bound = role === undefined ? undefined : state.roles[role]
  requireCondition(!node?.role || profile, 'missing', 'Restore the role pinned by this workflow before invoking it.')
  const currentBinding = (profile ?? bound)?.calls[trigger]
  requireCondition(currentBinding, 'invalid', 'This trigger is unavailable in the current stage.')
  const binding = earlier ?? currentBinding
  const template = state.templates.find(entry => entry.id === binding.template)
  const version = template?.versions.find(entry => entry.version === binding.version)
  requireCondition(version, 'invalid', 'The bound role function version is unavailable.')
  const repo = repositories[0] ?? null
  const run: Run = {
    id: randomUUID() as RunId, sessionId: `session-${randomUUID()}`, item: item.id, repo,
    ...(repositories.length > 1 ? { repositories } : {}), ...(queued ? { initialAnalysis: true } : {}),
    criteria: structuredClone(item.tasks), ...(node ? { nodeId: node.id, requiredEvidence: node.evidence ?? [] } : {}),
    stage: item.stage, visit: item.visit, trigger, input: earlier?.input ?? input, template: binding.template, version: binding.version,
    ...(discussion ? { discussionOpen: true } : {}),
    ...(discussion || trigger === automaticTrigger(state, item.stage, item)
      ? { archiveTargets: earlier?.archiveTargets ?? documentsForVisit(state, item) } : {}),
    started: Date.now(), ended: null, status: 'running', outcome: '', result: '', retryOf, documents: [],
  }
  if (queued) {
    queued.status = 'preparing'
    queued.sessionId = run.sessionId
    delete queued.retryOf
  }
  const original = state.requirements.find(value => value.id === item.id) ?? item
  delete original.manualResume
  delete original.registered
  const activeNode = original.workflow?.nodes.find(node => node.visit === item.visit)
  if (activeNode) delete activeNode.held
  state.runs.push(run)
  return { run, prompt: version.prompt }
}
