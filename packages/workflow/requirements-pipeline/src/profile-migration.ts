/** Back up earlier pipeline storage and freeze the settings previously applied at dispatch. */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-storage'
import { requireCondition } from './errors.ts'
import { publishedWorkflow, standardWorkflow, starterWorkflows } from './graph.ts'
import { activeStagePath } from './milestones.ts'
import type { StoredProfile } from './storage.ts'
import type { NodeInstance, Requirement, ReviewId, Run, WorkflowDiagram, WorkflowReference } from './types.ts'
import { allowsStageAutomation, documentsForStage } from './workflow-diagram.ts'

const standard: WorkflowReference = { template: standardWorkflow, version: 1 }

function pinHistory(item: Requirement, runs: Run[]): void {
  const nodes: NodeInstance[] = []
  const path = activeStagePath(item)
  const before = path[0]?.visit ?? item.visit
  const earlier = item.transitions?.some(value => value.rollback) ? [] : runs.filter(run =>
    run.visit < before && run.status === 'success')
  const history = [...new Map([...earlier, ...path].map(value => [value.visit, value])).values()].sort((a, b) => a.visit - b.visit)
  for (const entry of history) {
    if (entry.visit >= item.visit) continue
    const previous = nodes.at(-1)
    nodes.push({ visit: entry.visit, nodeId: entry.stage, status: 'historical', parents: previous ? [previous.visit] : [], path: [] })
  }
  const previous = nodes.at(-1)
  nodes.push({ visit: item.visit, nodeId: item.stage, status: 'active', parents: previous ? [previous.visit] : [], path: [] })
  item.workflow = { ...standard, lastVisit: item.visit, nodes, groups: [], reworks: [] }
  item.manualResume = true
  if (item.analysis) delete item.analysis.retryOf
  for (const run of runs) {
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

// Earlier readers inferred missing archives from the last invocation before a change of stage.
function restoreArchives(item: Requirement, runs: Run[], diagram: WorkflowDiagram | undefined): void {
  let nextStage = item.stage
  let nextVisit = item.visit
  for (const run of runs.toReversed()) {
    if (run.visit >= nextVisit) continue
    if (run.stage !== nextStage && run.status === 'success' && run.trigger !== 'chat') {
      run.documents ??= run.archiveTargets ?? documentsForStage(diagram, run.stage)
    }
    nextStage = run.stage
    nextVisit = run.visit
  }
}

function freezeSettings(state: StoredProfile, diagram: WorkflowDiagram): void {
  const graph = publishedWorkflow(state, standard)?.definition
  requireCondition(graph, 'storage', 'Restore Standard delivery v1 to import the saved milestone settings.')
  for (const node of graph.nodes) {
    const stage = node.kind === 'end' ? 'done' : node.stage
    if (!stage) continue
    const saved = diagram.nodes.find(entry => entry.id === stage)
    if (stage === 'done') {
      const role = saved?.roleStages[0]
      if (!role) continue
      node.completionRole = role
    } else if (saved?.approval) node.approval = saved.approval
    node.automatic = allowsStageAutomation(diagram, stage)
    node.documents = documentsForStage(diagram, stage)
  }
}

/** Preserve the original JSON before merging effective settings into the published standard workflow.
 * @param ctx - Profile storage owner.
 * @param raw - Original JSON value prior to schema normalization.
 * @param state - Decoded profile, mutated only after a durable backup.
 * @returns Whether the original unit requires an atomic versioned write.
 */
export async function migrateProfile(ctx: Context, raw: unknown, state: StoredProfile): Promise<boolean> {
  if (state.version === 3) return false
  const backend = ctx.storage.backend.get('json')
  requireCondition(backend.kv, 'storage', 'The profile backup requires JSON storage.')
  const backup = `requirements_pipeline_v${state.version}_backup`
  const unit = await backend.kv.open({ name: backup, version: 1, tables: [], hasGlobal: true })
  try {
    const existing = (await unit.loadAll()).global
    if (existing === null) await unit.setGlobal(raw)
    else requireCondition(JSON.stringify(existing) === JSON.stringify(raw), 'storage', 'A different pipeline backup already exists.')
  } finally { await unit.close() }
  if (state.version === 1) {
    state.workflows = starterWorkflows()
    state.defaultWorkflow = { ...standard }
  }
  if (state.workflowDiagram) freezeSettings(state, state.workflowDiagram)
  const runsByItem = Map.groupBy(state.runs, run => run.item)
  for (const item of state.requirements) {
    const runs = runsByItem.get(item.id) ?? []
    restoreArchives(item, runs, state.workflowDiagram)
    if (state.version === 1 || !item.workflow) pinHistory(item, runs)
  }
  delete state.workflowDiagram
  state.version = 3
  state.migration = { at: Date.now(), backup }
  return true
}
