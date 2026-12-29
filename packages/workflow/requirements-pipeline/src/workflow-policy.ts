/** Node execution rules shared by the dispatcher and board. */
import { nodeFor, publishedWorkflow, standardWorkflow } from './graph.ts'
import type { ActiveStage, PipelineDefaults, PipelineState, Requirement, Stage, WorkflowNode, WorkflowReference } from './types.ts'

/** Identify the version that honors the original per-requirement analysis and audit preferences.
 * @param reference - The selected workflow version.
 * @returns Whether the profile preferences apply to this version.
 */
export function standardDelivery(reference: WorkflowReference | undefined): boolean {
  return reference?.template === standardWorkflow && reference.version === 1
}

/** Select the first visit when Standard delivery v1 explicitly skips initial analysis.
 * @param reference - Selected published version, absent for unpublished drafts.
 * @param defaults - Creation settings for the requirement or preview.
 * @returns The design node when analysis is disabled, otherwise the graph selects its start.
 */
export function workflowEntry(reference: WorkflowReference | undefined, defaults: PipelineDefaults | undefined): string | undefined {
  return standardDelivery(reference) && defaults?.analysis === false ? 'design' : undefined
}

/** Resolve one execution role for a pinned visit.
 * @param node - Published node for the visit.
 * @returns The role family, or undefined for a human decision or an unbound end.
 */
export function executionRole(node: WorkflowNode | undefined): ActiveStage | undefined {
  if (node?.kind === 'agent' || node?.kind === 'discussion') return node.stage
  if (node?.kind === 'end') return node.completionRole
}

/** Identify visits whose start mode belongs to the requirement.
 * @param node - A draft or published workflow node.
 * @returns Whether the node offers design chat and AI generation.
 */
export function designNode(node: WorkflowNode): boolean {
  return node.kind === 'discussion' && node.stage === 'design'
}

/** Check whether the selected version offers a design choice during creation.
 * @param state - Published workflow catalog.
 * @param reference - Version selected by the owner.
 * @returns Whether any design discussion can be reached.
 */
export function offersDesign(state: PipelineState, reference: WorkflowReference | undefined): boolean {
  return !!reference && publishedWorkflow(state, reference)?.definition.nodes.some(designNode) === true
}

/** Determine whether a board switch can affect a published or active workflow.
 * @param state - Published templates and active requirements.
 * @param stage - Board lane controlled by the switch.
 * @returns Whether an enabled or pinned version allows automatic starts in the lane.
 */
export function configurableStage(state: PipelineState, stage: Stage): boolean {
  return state.workflows?.some(template => template.versions.some((version) => {
    if (template.disabled && !state.requirements.some(item =>
      item.workflow?.template === template.id && item.workflow.version === version.version)) return false
    return version.definition.nodes.some(node => (node.automatic || designNode(node)) && (node.stage ?? 'done') === stage && executionRole(node))
  })) === true
}

/** Check node permission, board switches and requirement overrides before an automatic start.
 * @param state - Profile controls and published graphs.
 * @param item - Requirement at the visit being evaluated.
 * @returns Whether this visit permits automatic starts independently of capacity and repositories.
 */
export function automaticEnabled(state: PipelineState, item: Requirement): boolean {
  const node = nodeFor(state, item)
  const automatic = node && designNode(node) && item.flow?.designMode
    ? item.flow.designMode === 'automatic' : node?.automatic === true
  return automatic && !state.paused && !item.registered && !item.manualResume && !item.autoExcluded
    && !item.workflow?.nodes.some(node => node.visit === item.visit && node.held)
    && (!standardDelivery(item.workflow) || item.stage !== 'audit' || item.flow?.audit !== false)
    && !state.drainedStages?.includes(item.stage) && state.stageAutomation?.includes(item.stage) === true
}
