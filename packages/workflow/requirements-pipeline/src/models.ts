/** Model catalog, least-privilege role configuration and claim-time pinning. */
import { requirementsPreset } from './types.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { PipelineError, requireCondition } from './errors.ts'
import { nodeFor } from './graph.ts'
import { executionRole, promptChoices } from './role-bindings.ts'
import { roleSettingsSchema } from './storage.ts'
import type { Binding, PipelineModelCatalog, PipelineModel, PipelineModelOption, PipelineState, Requirement, RoleProfile, Run } from './types.ts'

/** Discover configured providers and isolate providers whose catalogs fail.
 * @param ctx - Host owning the provider registry.
 * @param signal - Owner request lifetime.
 * @returns Advertised model and reasoning choices without credentials.
 */
export async function discoverModels(ctx: Context, signal: AbortSignal): Promise<PipelineModelCatalog> {
  const options: PipelineModelOption[] = []
  const unavailable: string[] = []
  const current = ctx.agentDefaultModel.currentSelection()
  for (const provider of ctx.llm.listProviders()) {
    signal.throwIfAborted()
    try {
      const models = await ctx.llm.listModels(provider.id)
      for (const entry of models) {
        signal.throwIfAborted()
        const resolved = await ctx.llm.resolveModelInfo(provider.id, entry.id, signal)
        options.push({ provider: provider.id, model: entry.id, name: entry.name,
          efforts: resolved.reasoning?.efforts.map(effort => ({ id: effort.id, name: effort.name })) ?? [] })
      }
    } catch (cause) {
      signal.throwIfAborted()
      ctx.logger.warn('requirements pipeline: model catalog unavailable', provider.id, cause)
      unavailable.push(provider.id)
    }
  }
  return { current, options, unavailable }
}

/** Verify an explicit catalog choice or the default route that the Host already resolved.
 * @param ctx - Provider registry owner.
 * @param model - Selection to verify.
 * @param explicit - Whether the owner chose an advertised route in the pipeline.
 * @param signal - Invocation or editor cancellation.
 */
export async function verifyModel(ctx: Context, model: PipelineModel, explicit: boolean, signal: AbortSignal): Promise<void> {
  const message = 'The selected provider, model or reasoning effort is unavailable. Refresh the model catalog.'
  try {
    if (explicit) requireCondition(await ctx.llm.isModelInCatalog(model.provider, model.model), 'modelUnavailable', message)
    const resolved = await ctx.llm.resolveModelInfo(model.provider, model.model, signal)
    if (model.reasoningEffort !== undefined) {
      requireCondition(resolved.reasoning?.efforts.some(value => value.id === model.reasoningEffort), 'modelUnavailable', message)
    }
  } catch (cause) {
    signal.throwIfAborted()
    if (cause instanceof PipelineError) throw cause
    throw new PipelineError('modelUnavailable', message, { cause })
  }
}

/** Reject a stale selection when a newer prompt was saved while the editor was open.
 * @param state - Current profile.
 * @param binding - Version selected for a new binding.
 */
export function requireLatestPrompt(state: PipelineState, binding: Binding): void {
  const latest = state.templates.find(template => template.id === binding.template)?.versions.at(-1)
  requireCondition(latest, 'invalid', 'Choose an available prompt.')
  requireCondition(latest.version === binding.version, 'documentChanged', 'Select the latest prompt version and save again.')
}

/** Pin immutable prompt references, rejecting unsupported triggers and stale edits.
 * @param state - Profile transaction.
 * @param request - Named role and complete trigger bindings.
 */
export function storeRoleProfile(state: PipelineState, request: RoleProfile): void {
  const parsed = roleSettingsSchema.safeParse(request)
  requireCondition(parsed.success, 'invalid', 'Select a stage and configure each required prompt.')
  const profile = parsed.data
  requireCondition(!profile.deniedTools.some(name => ['submit_pipeline_result', 'save_pipeline_document'].includes(name)),
    'invalid', 'Keep the required pipeline result and document tools available.')
  const profiles = state.roleProfiles ??= []
  const existing = profiles.find(value => value.id === profile.id)
  requireCondition((existing?.revision ?? 0) === profile.revision && (!existing || existing.stage === profile.stage),
    'documentChanged', 'Reload the role before editing its bindings.')
  requireCondition(!Object.hasOwn(state.roles, profile.id) || profile.id === profile.stage, 'invalid', 'This ID belongs to a different stage.')
  const current = existing ?? (profile.id === profile.stage ? state.roles[profile.stage] : undefined)
  for (const trigger of ['run', 'chat', 'finalize'] as const) {
    const pins = new Map(current && promptChoices(current, trigger).map(binding => [binding.template, binding.version]))
    for (const binding of promptChoices(profile, trigger)) {
      const promoted = binding === profile.calls[trigger] && binding.template !== current?.calls[trigger]?.template
      if (promoted || pins.get(binding.template) !== binding.version) requireLatestPrompt(state, binding)
    }
  }
  if (profile.id === profile.stage) state.roles[profile.stage].calls = structuredClone(profile.calls)
  const saved = { ...profile, revision: profile.revision + 1 }
  if (!saved.model) delete saved.model
  if (existing) profiles[profiles.indexOf(existing)] = saved
  else profiles.push(saved)
}

/** Capture effective model selection and deny list before the reservation is committed.
 * @param ctx - Host model and preset services.
 * @param state - Profile transaction containing the new run.
 * @param item - Requirement at its selected node.
 * @param run - New reservation.
 */
export async function pinExecution(ctx: Context, state: PipelineState, item: Requirement, run: Run): Promise<void> {
  const node = nodeFor(state, item)
  const role = node?.role ?? executionRole(node)
  requireCondition(role, 'missing', 'Choose a role for the current workflow node.')
  const profile = state.roleProfiles?.find(value => value.id === role)
  const prior = run.retryOf && state.runs.find(value => value.id === run.retryOf)?.execution
  if (prior) {
    run.execution = structuredClone(prior)
    return
  }
  const model = node?.model ?? profile?.model ?? ctx.agentDefaultModel.currentSelection()
  let source: 'host' | 'node' | 'role' = 'host'
  if (node?.model) source = 'node'
  else if (profile?.model) source = 'role'
  const deniedTools = [...new Set([...(profile?.deniedTools ?? []), ...(node?.deniedTools ?? [])])]
  const preset = await ctx.agentPresets.resolve(requirementsPreset)
  requireCondition(!preset.broken, 'modelUnavailable', 'The requirements Agent preset is unavailable.')
  run.execution = { role, deniedTools, model: { ...model }, preset: preset.id, source }
}

/** Project a verified route onto DSH's Agent options.
 * @param model - Stored selection.
 * @returns Provider, model, and optional adapter-owned effort.
 */
export function agentSelection(model: PipelineModel): ModelSelection {
  return { provider: model.provider, model: model.model,
    ...(model.reasoningEffort === undefined ? {} : { reasoningEffort: model.reasoningEffort as ReasoningEffortId }) }
}
