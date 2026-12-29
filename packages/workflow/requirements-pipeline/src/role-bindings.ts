/** Role defaults, selectable prompt versions and published node choices. */
import { discussionStage } from './discussions.ts'
import type { ActiveStage, Binding, PipelineState, RoleProfile, Trigger, WorkflowNode } from './types.ts'

/** Resolve one execution role for a pinned visit.
 * @param node - Published node for the visit.
 * @returns The role family, or undefined for a human decision or an unbound end.
 */
export function executionRole(node: WorkflowNode | undefined): ActiveStage | undefined {
  if (node?.kind === 'agent' || node?.kind === 'discussion') return node.stage
  if (node?.kind === 'end') return node.completionRole
}

type RoleCatalog = Pick<PipelineState, 'roles' | 'roleProfiles'>
type RolePrompts = Pick<RoleProfile, 'calls' | 'alternatives'>

/** Select only a role belonging to the node's stage.
 * @param state - Stage defaults and saved role profiles.
 * @param node - Executable workflow node, including a completion action.
 * @returns Configured profile or implicit stage defaults. An unresolved explicit role has no fallback.
 */
export function nodeRole(state: RoleCatalog, node: WorkflowNode | undefined): RolePrompts | undefined {
  const stage = executionRole(node)
  if (!stage) return undefined
  const profile = state.roleProfiles?.find(role => role.id === (node?.role ?? stage) && role.stage === stage)
  return node?.role ? profile : profile ?? state.roles[stage]
}

/** List the operations a workflow node can actually invoke.
 * @param node - Workflow node with its stage or optional completion role.
 * @returns One terminal operation and, for a discussion visit, its chat operation.
 */
export function nodeTriggers(node: WorkflowNode): readonly Trigger[] {
  const stage = executionRole(node)
  if (!stage) return []
  if (!discussionStage(stage)) return ['run']
  return node.kind === 'end' ? ['finalize'] : ['chat', 'finalize']
}

/** List distinct prompt choices for one operation, with the default first.
 * @param role - Saved or draft execution role.
 * @param trigger - Operation for which a prompt is selected.
 * @returns The default followed by the additional bindings, or no choices for an unsupported trigger.
 */
export function promptChoices(role: RolePrompts, trigger: Trigger): Binding[] {
  const primary = role.calls[trigger]
  return primary ? [primary, ...(role.alternatives?.[trigger] ?? [])] : []
}

/** List the role's bindings that can be pinned in a new workflow version.
 * @param state - Template histories including their latest saved versions.
 * @param role - Execution role for the selected node.
 * @param trigger - Operation consuming the prompt.
 * @returns Current bindings only. Older versions remain available to published nodes and retries.
 */
export function selectablePrompts(state: Pick<PipelineState, 'templates'>, role: RolePrompts, trigger: Trigger): Binding[] {
  return promptChoices(role, trigger).filter(binding =>
    state.templates.find(entry => entry.id === binding.template)?.versions.at(-1)?.version === binding.version)
}
