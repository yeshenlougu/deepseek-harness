/** Persisted graph fields and cross-reference checks for published workflow versions. */
import { z } from 'zod'
import { workflowLimits } from './workflow-files.ts'
import { publishedWorkflow, validateGraph } from './graph.ts'
import { promptChoices } from './role-bindings.ts'
import type { PipelineState, RunId, WorkflowDefinition, WorkflowId } from './types.ts'

const id = z.string().regex(/^[\w-]{1,80}$/u)
const template = id.transform(value => value as WorkflowId)
const positive = z.int().positive()
/** Named operations supported by role and node prompt lists. */
export const triggerSchema = z.enum(['run', 'chat', 'finalize'])
/** An immutable template version used by one operation. */
export const bindingSchema = z.object({ template: z.string(), version: positive })
/** Only registered model coordinates belong to a profile. */
export const modelSchema = z.object({
  provider: z.string().min(1).max(200), model: z.string().min(1).max(300), reasoningEffort: z.string().min(1).max(100).optional(),
}).strict()
/** Restrictions are additive and never grant access to a tool. */
export const deniedToolsSchema = z.array(z.string().regex(/^[a-zA-Z0-9_.-]{1,120}$/u)).max(200)
  .refine(values => new Set(values).size === values.length)
const stage = z.enum(['analysis', 'design', 'development', 'audit', 'acceptance', 'rework'])
const coordinate = z.number().min(-workflowLimits.maxCoordinate).max(workflowLimits.maxCoordinate)
const fileName = z.string().max(workflowLimits.maxDocumentNameLength)
const node = z.object({
  id, name: z.string().trim().min(1).max(100),
  kind: z.enum(['start', 'end', 'agent', 'discussion', 'human', 'condition', 'split', 'join']),
  stage: stage.optional(), completionRole: stage.optional(),
  position: z.object({ x: coordinate, y: coordinate }).strict().optional(),
  promptBindings: z.partialRecord(triggerSchema, bindingSchema.strict()).optional(),
  role: id.optional(), model: modelSchema.optional(), deniedTools: deniedToolsSchema.optional(),
  workspace: z.enum(['none', 'primary', 'all', 'related']).optional(), relatedIndex: z.int().min(0).max(49).optional(),
  automatic: z.boolean().optional(), approval: z.enum(['manual', 'automatic']).optional(),
  autoRework: z.boolean().optional(), reworkLimit: z.int().min(1).max(10).optional(),
  evidence: z.array(z.enum(['tests', 'commit', 'pull-request', 'checks'])).max(4).optional(),
  documents: z.array(z.union([fileName, z.object({
    nodeId: id, name: z.string().max(workflowLimits.maxNameLength), fileName,
  }).strict()])).max(workflowLimits.maxNodes).optional(),
  condition: z.enum(['has-repository', 'has-related', 'has-criteria', 'high-priority']).optional(), pair: id.optional(),
}).strict()

/** Only bounded serializable graph instructions are accepted. */
export const definitionSchema: z.ZodType<WorkflowDefinition> = z.object({
  purpose: z.enum(['code', 'research']), nodes: z.array(node).min(2).max(workflowLimits.maxNodes),
  routes: z.array(z.object({ source: id, target: id, port: z.enum(['pass', 'return', 'yes', 'no', 'branch']) }).strict()).max(workflowLimits.maxRoutes),
}).strict()

/** Reusable version reference for published templates. */
export const workflowReferenceSchema = z.object({ template, version: positive })
/** Templates retain their full published history, including disabled entries. */
export const workflowsSchema = z.array(z.object({
  id: template, name: z.string().trim().min(1).max(100), revision: positive, disabled: z.boolean(),
  draft: definitionSchema.optional(),
  versions: z.array(z.object({ version: positive, publishedAt: z.number(), definition: definitionSchema })),
}))
/** Durable workflow visits and arrivals within nested splits. */
export const instanceSchema = workflowReferenceSchema.extend({
  lastVisit: positive,
  nodes: z.array(z.object({
    nodeId: id, visit: positive, status: z.enum(['active', 'approved', 'returned', 'invalidated', 'historical']),
    held: z.literal(true).optional(), feedback: z.string().max(4_000).optional(),
    parents: z.array(positive), path: z.array(z.object({ group: positive, branch: z.int().nonnegative() })),
    actor: z.enum(['automatic', 'owner']).optional(), reason: z.string().max(4_000).optional(), at: z.number().optional(),
    runId: z.uuid().transform(value => value as RunId).optional(),
  })).min(1),
  groups: z.array(z.object({
    id: positive, split: id, join: id, expected: z.int().min(2).max(50), closed: z.boolean(),
    arrivals: z.array(z.object({ branch: z.int().nonnegative(), parents: z.array(positive) })),
  })),
  reworks: z.array(z.object({ nodeId: id, count: z.int().nonnegative() })),
})

/** Reject unresolved versions and damaged execution cursors before any automatic dispatch.
 * @param state - Structurally decoded durable profile.
 * @returns Whether all graph and workflow references are safe to execute.
 */
export function validWorkflowReferences(state: PipelineState): boolean {
  if (state.version === 1) return true
  const workflows = state.workflows
  if (!workflows?.length || !state.defaultWorkflow || !publishedWorkflow(state, state.defaultWorkflow)) return false
  if (new Set(workflows.map(value => value.id)).size !== workflows.length) return false
  const roles = state.roleProfiles ?? []
  const ids = roles.map(role => role.id)
  if (new Set(ids).size !== ids.length) return false
  for (const role of roles) {
    for (const binding of triggerSchema.options.flatMap(trigger => promptChoices(role, trigger))) {
      if (!state.templates.some(template => template.id === binding.template
        && template.versions.some(value => value.version === binding.version))) return false
    }
  }
  for (const workflow of workflows) {
    if (workflow.disabled && workflow.id === state.defaultWorkflow.template) return false
    if (workflow.versions.some((value, index) => value.version !== index + 1
      || validateGraph(value.definition, { state, source: 'published' }))) return false
  }
  const repositories = new Set(state.repositories.map(value => value.id))
  const requirements = new Map(state.requirements.map(item => [item.id, item]))
  if (requirements.size !== state.requirements.length || repositories.size !== state.repositories.length) return false
  const runs = new Map(state.runs.map(run => [run.id, run]))
  if (runs.size !== state.runs.length) return false
  for (const run of state.runs) {
    const item = requirements.get(run.item)
    if (!item || (run.repo !== null && !repositories.has(run.repo)) || run.repositories?.some(id => !repositories.has(id))) return false
    if (run.retryOf && runs.get(run.retryOf)?.item !== run.item) return false
    if (run.decisions?.some(entry => entry.runId !== run.id || entry.id !== run.item || entry.visit !== run.visit)) return false
    if (run.inputs?.some((input) => {
      const origin = runs.get(input.runId)
      if (!origin || origin.item !== run.item || origin.visit >= run.visit) return true
      return input.revision && !origin.revisions?.some(entry => entry.id === input.revision && entry.nodeId === input.nodeId)
    })) return false
    if (item.workflow && (run.status === 'running' || run.discussionOpen)
      && !item.workflow.nodes.some(entry => entry.visit === run.visit && entry.status === 'active')) return false
  }
  for (const item of state.requirements) {
    const cursor = item.workflow
    if (!cursor) {
      if (state.version === 3) return false
      continue
    }
    if ((item.repo !== null && !repositories.has(item.repo)) || item.relatedRepos?.some(id => !repositories.has(id))) return false
    const graph = publishedWorkflow(state, cursor)?.definition
    const current = cursor.nodes.find(node => node.visit === item.visit && node.status === 'active')
    const pinned = graph?.nodes.find(node => node.id === current?.nodeId)
    if (!current || !pinned || !graph || (pinned.stage ?? 'done') !== item.stage) return false
    const visits = new Set<number>()
    for (const node of cursor.nodes) {
      if (visits.has(node.visit) || node.visit > cursor.lastVisit || node.parents.some(parent => !visits.has(parent))) return false
      const entry = graph.nodes.find(value => value.id === node.nodeId)
      if (!entry || (entry.kind !== 'end' && !entry.stage)) return false
      if (node.runId) {
        const run = runs.get(node.runId)
        if (!run || run.item !== item.id || run.visit !== node.visit) return false
      }
      if (node.status === 'active' && node.path.some(slot =>
        cursor.groups.some(group => group.id === slot.group && group.closed))) return false
      if (node.path.some(slot => !cursor.groups.some(group => group.id === slot.group && slot.branch < group.expected))) return false
      visits.add(node.visit)
    }
    if (cursor.groups.some((group, index) => group.id !== index + 1 || group.arrivals.length > group.expected
      || group.arrivals.some(value => value.branch >= group.expected || value.parents.some(parent => !visits.has(parent)))
      || new Set(group.arrivals.map(value => value.branch)).size !== group.arrivals.length
      || graph.routes.filter(route => route.source === group.split && route.port === 'branch').length !== group.expected
      || !graph.nodes.some(value => value.id === group.split && value.pair === group.join))) return false
  }
  return true
}
