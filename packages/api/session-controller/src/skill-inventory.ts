/**
 * Scope-addressed skill inventory Remote (`skills/inventory`): every skill a
 * preset and workspace see, independent of the invocation filter the
 * session-addressed `skills/list` applies. Non-owner callers get the default
 * scope without local paths or preset failure diagnostics.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry/types'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-working-directory'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import { Remote, RemoteError, TypertRemoteService, principalOf } from '@deepseek-ai/dsh-typert-protocol'
import type {
  SkillInventory,
  SkillInventoryEntry,
  SkillInventoryLayer,
  SkillInventoryRequest,
} from './types.ts'

/** Precedence rank per discovery layer; runtime registrations sort last. */
const LAYER_PRIORITY: Record<SkillInventoryLayer, number> = {
  'project-dsh': 100,
  'project-agents': 200,
  custom: 300,
  'user-dsh': 400,
  'user-agents': 500,
  bundled: 600,
  runtime: 700,
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host owner of the scope-addressed `skills/inventory` Remote method. */
    skillInventory: SkillCatalogInventory
  }
}

/**
 * Return the inventory layer a registry source belongs to.
 * @param source - the winning provider's `SkillSummary.source`.
 * @returns the declared layer, or `runtime` for any source the file layers do not name.
 */
export function layerOf(source: string): SkillInventoryLayer {
  return Object.hasOwn(LAYER_PRIORITY, source) ? source as SkillInventoryLayer : 'runtime'
}

/** Host service backing `skills/inventory` without activating a cold Agent. */
export class SkillCatalogInventory extends TypertRemoteService {
  static inject = ['typert', 'workingDirectory']

  /** @param ctx - Host context carrying the skill registry and preset roster. */
  constructor(ctx: Context) {
    super(ctx, 'skillInventory', { namespace: 'skills' })
  }

  /**
   * List every skill visible in one preset and workspace scope.
   * @param request - optional preset identity and workspace directory.
   * @param signal - caller lifetime; cancels provider discovery.
   * @returns discovered skills with layer, priority, provider, invocation flags, and (owner-only) path.
   * @throws RemoteError when the Host mounts no skill registry.
   */
  @Remote
  async inventory(request: SkillInventoryRequest, signal: AbortSignal): Promise<SkillInventory> {
    const skills = this.ctx.get('skills')
    if (skills === undefined) {
      throw new RemoteError(
        'gateway/internal',
        'skill registry is absent: the Host composition mounts no @deepseek-ai/dsh-skill',
        {},
      )
    }
    const owner = principalOf(this.ctx.invocation) === undefined
    const presets = this.ctx.get('agentPresets')
    const presetId = (owner ? request.presetId : undefined) ?? presets?.defaultId ?? null
    let broken: string | undefined
    let lease: ({ key: ScopeKey } & AsyncDisposable) | undefined
    if (presetId !== null) {
      if (presets === undefined) {
        broken = 'agent preset roster is not mounted'
      } else {
        try {
          lease = await presets.acquireScope(presetId)
        } catch (error: unknown) {
          // A preset that cannot compose still lists the host layer.
          broken = error instanceof Error ? error.message : String(error)
        }
      }
    }
    const cwd = (owner ? request.cwd : undefined) ?? this.ctx.workingDirectory.defaultDirectory
    try {
      const snapshot = await skills.snapshot({ cwd, scope: lease?.key, signal })
      const entries: SkillInventoryEntry[] = snapshot.skills.map((skill) => {
        const layer = layerOf(skill.source)
        return {
          name: skill.name,
          description: skill.description,
          ...skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse },
          layer,
          priority: LAYER_PRIORITY[layer],
          provider: skill.provider,
          ...skill.path === undefined || !owner ? {} : { path: skill.path },
          modelInvocable: skill.invocation.modelInvocable,
          userInvocable: skill.invocation.userInvocable,
        }
      })
      return {
        presetId,
        cwd: owner ? cwd : null,
        ...broken === undefined || !owner ? {} : { broken },
        entries,
      }
    } catch (error: unknown) {
      if (!owner) throw new RemoteError('gateway/internal', 'Skill inventory is unavailable', {})
      throw new RemoteError('gateway/internal', `skill inventory failed: ${String(error)}`, {})
    } finally {
      await lease?.[Symbol.asyncDispose]()
    }
  }
}

export default SkillCatalogInventory
