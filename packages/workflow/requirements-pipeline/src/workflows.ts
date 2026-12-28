/** Version publication, migration and execution cursors owned by a single pipeline profile. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-storage'
import { beginWorkflow, nodeFor, publishedWorkflow, routeInputs, standardWorkflow, starterWorkflows, validateGraph, workNode } from './graph.ts'
import { definitionSchema, workflowReferenceSchema } from './graph-storage.ts'
import { activeStagePath } from './milestones.ts'
import { openDiscussion, holdsCheckout } from './discussions.ts'
import { requireCondition } from './errors.ts'
import type {
  NodeInstance, PipelineState, Requirement, WorkflowEdit, WorkflowId, WorkflowInstance, WorkflowMigration, WorkflowReference,
  WorkflowTemplate, ReviewId, Stage, WorkflowDefinition,
} from './types.ts'

/** Persist a draft or publish an immutable graph under optimistic concurrency.
 * @param state - Profile being edited.
 * @param edit - Template ID, last observed revision, graph and publication choice.
 * @returns The new or updated template ID.
 */
export function saveWorkflow(state: PipelineState, edit: WorkflowEdit): WorkflowId {
  const name = edit.name.trim()
  const parsed = definitionSchema.safeParse(edit.definition)
  requireCondition(parsed.success && name && name.length <= 100, 'invalid', 'Check the workflow name and node fields.')
  const workflows = state.workflows ??= []
  const current = workflows.find(value => value.id === edit.template)
  requireCondition(edit.template === null || current, 'missing', 'Refresh the workflow list.')
  requireCondition(!current?.disabled && (current?.revision ?? 0) === edit.revision, 'documentChanged', 'Reopen the latest workflow draft.')
  requireCondition(!workflows.some(value => value !== current && value.name.toLowerCase() === name.toLowerCase()),
    'invalid', 'Choose a distinct workflow name.')
  const template: WorkflowTemplate = current ?? { id: randomUUID() as WorkflowId, name, versions: [], revision: 0, disabled: false }
  if (edit.publish) {
    const issue = validateGraph(parsed.data, state.roleProfiles?.map(role => role.id))
    for (const node of parsed.data.nodes) {
      if (node.role) requireCondition(state.roleProfiles?.some(value => value.id === node.role && value.stage === node.stage),
        'invalid', 'Choose a role from the same stage family.')
    }
    requireCondition(!issue, 'invalid', `Review workflow node ${issue?.nodeId} (${issue?.reason}).`)
    template.versions.push({ version: template.versions.length + 1, publishedAt: Date.now(), definition: parsed.data })
    delete template.draft
  } else template.draft = parsed.data
  template.name = name
  template.revision++
  if (!current) workflows.push(template)
  return template.id
}

/** Resolve an enabled workflow version for a new requirement.
 * @param state - Published templates.
 * @param reference - Explicit selection or the current default.
 * @returns Published version and validated reference.
 */
export function selectedWorkflow(
  state: PipelineState, reference = state.defaultWorkflow,
): { reference: WorkflowReference; graph: WorkflowDefinition } {
  const parsed = workflowReferenceSchema.safeParse(reference)
  requireCondition(parsed.success, 'invalid', 'Select a published workflow version.')
  const ref = parsed.data
  const version = publishedWorkflow(state, ref)
  requireCondition(version && state.workflows?.some(workflow => workflow.id === ref.template && !workflow.disabled),
    'missing', 'The selected workflow version is unavailable for new requirements.')
  return { reference: ref, graph: version.definition }
}

/** Project a branch visit without changing the requirement's selected board lane.
 * @param state - Profile holding immutable graphs.
 * @param item - Requirement owning the visit.
 * @param visit - Requested active visit.
 * @returns A visit-specific view with the original workflow cursor.
 */
export function atVisit(state: PipelineState, item: Requirement, visit: number): Requirement {
  if (visit === item.visit) return item
  const active = item.workflow?.nodes.find(value => value.visit === visit && value.status === 'active')
  requireCondition(active, 'documentChanged', 'This workflow visit is no longer active.')
  const projected = { ...item, visit }
  const node = nodeFor(state, projected)
  requireCondition(node, 'missing', 'The pinned workflow node is unavailable.')
  projected.stage = node.stage ?? 'done'
  return projected
}

/** Choose the oldest unfinished branch as the board lane while retaining every branch.
 * @param state - Profile containing the definition.
 * @param item - Original requirement record.
 * @param cursor - Committed cursor to select from.
 */
export function selectActive(state: PipelineState, item: Requirement, cursor: WorkflowInstance): void {
  const active = cursor.nodes.find(value => value.status === 'active')
  requireCondition(active, 'missing', 'The workflow has no active node.')
  item.visit = active.visit
  const node = nodeFor(state, item)
  requireCondition(node, 'missing', 'The active workflow node was removed.')
  item.stage = node.stage ?? 'done'
}

/** Pin the published workflow to a newly created item.
 * @param state - Profile and published graphs.
 * @param item - Newly created requirement.
 * @param selected - Optional explicit version.
 */
export function pinWorkflow(state: PipelineState, item: Requirement, selected?: WorkflowReference): void {
  const { reference, graph } = selectedWorkflow(state, selected)
  if (reference.template === 'multi-repo' && reference.version === 1) {
    requireCondition(item.repo && item.relatedRepos?.length, 'repositoryRequired', 'Choose a primary repository and a related checkout.')
  }
  const skip = reference.template === standardWorkflow && reference.version === 1 && item.flow?.analysis === false
  item.workflow = beginWorkflow(graph, reference, routeInputs(item), skip ? 'design' : undefined)
  selectActive(state, item, item.workflow)
  item.transitions = item.workflow.nodes.map(node => ({ visit: node.visit, stage: atVisit(state, item, node.visit).stage, actor: 'owner' }))
}

/** Map an idle serial visit explicitly. Parallel groups require completion or rollback before migration.
 * @param state - Profile transaction.
 * @param request - Exact visit and compatible destination.
 */
export function migrateRequirement(state: PipelineState, request: WorkflowMigration): void {
  const item = state.requirements.find(value => value.id === request.id)
  requireCondition(item && item.visit === request.visit && item.stage !== 'done' && request.reason.trim()
    && request.reason.length <= 4_000, 'invalid', 'Review the current visit and enter a migration reason.')
  requireCondition(!state.runs.some(run => run.item === item.id && (holdsCheckout(run) || openDiscussion(run)))
    && !item.workflow?.groups.some(group => !group.closed), 'running', 'Finish active branches and discussions before migration.')
  const { reference, graph } = selectedWorkflow(state, request.target)
  const node = graph.nodes.find(value => value.id === request.nodeId)
  const source = item.workflow && publishedWorkflow(state, item.workflow)
  requireCondition(node && workNode(node) && node.stage === item.stage
    && (source?.definition.purpose !== 'code' || graph.purpose === 'code'), 'invalid', 'Choose a compatible workflow purpose and stage.')
  const validated = validateGraph(graph, state.roleProfiles?.map(role => role.id))
  requireCondition(!validated, 'invalid', 'The selected workflow cannot be executed.')
  const branchNodes = new Set<string>()
  for (const split of graph.nodes.filter(value => value.kind === 'split')) {
    const scope = new Set([split.id])
    for (const id of scope) {
      for (const route of graph.routes.filter(value => value.source === id && value.target !== split.pair)) scope.add(route.target)
    }
    for (const id of scope) branchNodes.add(id)
  }
  requireCondition(!branchNodes.has(request.nodeId), 'invalid', 'Migration cannot enter an open parallel branch.')
  if (item.stage === 'acceptance' && graph.purpose === 'code') {
    const signed = state.runs.some(run => run.item === item.id && run.stage === 'audit' && run.approval === 'approved')
    requireCondition(signed, 'result', 'Recheck the audit before entering acceptance in another delivery workflow.')
  }
  const last = item.workflow?.lastVisit ?? item.visit
  item.workflow = beginWorkflow(graph, reference, routeInputs(item), node.id, last)
  selectActive(state, item, item.workflow)
  item.manualResume = true
  item.transitions ??= []
  item.transitions.push({ stage: item.stage, visit: item.visit, actor: 'owner', reason: request.reason.trim() })
}

/** Back up untouched v1 data before upgrading the original storage unit. Existing work awaits owner action.
 * @param ctx - Profile storage owner.
 * @param raw - Original JSON value prior to schema normalization.
 * @param state - Decoded profile, mutated only after a durable backup.
 * @returns Whether the original unit requires an atomic versioned write.
 */
export async function migrateProfile(ctx: Context, raw: unknown, state: PipelineState): Promise<boolean> {
  if (state.version === 2) return false
  const backend = ctx.storage.backend.get('json')
  requireCondition(backend.kv, 'storage', 'The profile backup requires JSON storage.')
  const backup = 'requirements_pipeline_v1_backup'
  const unit = await backend.kv.open({ name: backup, version: 1, tables: [], hasGlobal: true })
  try {
    const existing = (await unit.loadAll()).global
    if (existing === null) await unit.setGlobal(raw)
    else requireCondition(JSON.stringify(existing) === JSON.stringify(raw), 'storage', 'A different pipeline backup already exists.')
  } finally { await unit.close() }
  state.workflows = starterWorkflows()
  state.defaultWorkflow = { template: standardWorkflow, version: 1 }
  state.version = 2
  state.migration = { at: Date.now(), backup }
  for (const item of state.requirements) {
    const nodes: NodeInstance[] = []
    const path = activeStagePath(item)
    const before = path[0]?.visit ?? item.visit
    const earlier = item.transitions?.some(value => value.rollback) ? [] : state.runs.filter(run =>
      run.item === item.id && run.visit < before && run.status === 'success')
    const history = [...new Map([...earlier, ...path].map(value => [value.visit, value])).values()].sort((a, b) => a.visit - b.visit)
    for (const entry of history) {
      if (entry.visit >= item.visit) continue
      const previous = nodes.at(-1)
      nodes.push({ visit: entry.visit, nodeId: entry.stage, status: 'historical', parents: previous ? [previous.visit] : [], path: [] })
    }
    const previous = nodes.at(-1)
    nodes.push({ visit: item.visit, nodeId: item.stage, status: 'active', parents: previous ? [previous.visit] : [], path: [] })
    item.workflow = { ...state.defaultWorkflow, lastVisit: item.visit, nodes, groups: [], reworks: [] }
    item.manualResume = true
    if (item.analysis) delete item.analysis.retryOf
    for (const run of state.runs.filter(run => run.item === item.id)) {
      run.nodeId = run.stage
      if (run.status !== 'success' || run.trigger === 'chat' || run.reviewId) continue
      run.stageResult = { verdict: 'unverified', summary: '', criteria: [], tests: [] }
      if (run.visit === item.visit && item.stage !== 'done') {
        run.approval = 'pending'
        run.reviewId = randomUUID() as ReviewId
        run.criteria = structuredClone(item.tasks)
        if (!run.archiveTargets?.length && run.documents?.length) run.archiveTargets = run.documents
        if (!run.documents?.length && run.archiveTargets) run.documents = run.archiveTargets
      }
    }
  }
  return true
}

/** Return the actual input visits of a workflow step, including the inputs of a completed join.
 * @param state - Published definition.
 * @param item - Current requirement and its dependency history.
 * @returns Visits the owner may reopen without guessing from stage names.
 */
export function predecessors(state: PipelineState, item: Requirement): { visit: number; nodeId: string; stage: Stage }[] {
  const cursor = item.workflow
  if (!cursor) return []
  const graph = publishedWorkflow(state, cursor)?.definition
  const current = cursor.nodes.find(node => node.visit === item.visit)
  return (current?.parents ?? []).flatMap((visit) => {
    const entry = cursor.nodes.find(node => node.visit === visit)
    const node = graph?.nodes.find(value => value.id === entry?.nodeId)
    return node?.stage ? [{ visit, stage: node.stage, nodeId: node.id }] : []
  })
}

/** Invalidate one visit and its dependent results. Other branches retain their approvals and arrivals.
 * @param state - Transaction draft.
 * @param item - Requirement owning the workflow.
 * @param target - Actual visit to repeat.
 * @param reason - Explanation visible to the next invocation.
 * @returns New active visit number.
 */
export function reopenVisit(state: PipelineState, item: Requirement, target: number, reason: string): number {
  const cursor = item.workflow
  const prior = cursor?.nodes.find(node => node.visit === target)
  requireCondition(cursor && prior && prior.status !== 'invalidated', 'invalid', 'Choose a valid previous visit.')
  const invalid = new Set([target])
  for (const node of cursor.nodes) {
    if (node.parents.some(visit => invalid.has(visit))) invalid.add(node.visit)
    if (invalid.has(node.visit)) node.status = 'invalidated'
  }
  const reopened = new Set(prior.path.map(slot => slot.group))
  for (const group of cursor.groups) {
    const slot = prior.path.find(slot => slot.group === group.id)
    const affected = group.arrivals.some(value => value.parents.some(visit => invalid.has(visit)))
    const abandoned = cursor.nodes.some(node => invalid.has(node.visit) && node.path.some(value => value.group === group.id))
    if (reopened.has(group.id)) {
      group.closed = false
      group.arrivals = group.arrivals.filter(value => value.branch !== slot?.branch && !value.parents.some(visit => invalid.has(visit)))
    } else if (affected || abandoned) {
      group.closed = true
      group.arrivals = []
    }
  }
  for (const run of state.runs) {
    if (run.item === item.id && invalid.has(run.visit) && run.reviewId) run.approval = 'invalidated'
  }
  const visit = ++cursor.lastVisit
  cursor.nodes.push({ nodeId: prior.nodeId, visit, parents: [...prior.parents], path: structuredClone(prior.path),
    status: 'active', held: true, ...(reason ? { feedback: reason } : {}) })
  selectActive(state, item, cursor)
  item.transitions ??= []
  item.transitions.push({ stage: atVisit(state, item, visit).stage, visit, actor: 'owner', rollback: true, ...(reason ? { reason } : {}) })
  return visit
}
