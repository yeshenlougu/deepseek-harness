/** Locale keys and path folding for one skill inventory row. */

import type { SkillInventoryEntry, SkillInventoryLayer } from '@deepseek-ai/dsh-api-session-controller/types'
import type { CapabilityInventoryLocaleKey } from '../locales.ts'

/** Group heading keys per layer. */
const LAYER_LABEL: Record<SkillInventoryLayer, CapabilityInventoryLocaleKey> = {
  'project-dsh': 'layerProjectDsh',
  'project-agents': 'layerProjectAgents',
  custom: 'layerCustom',
  'user-dsh': 'layerUserDsh',
  'user-agents': 'layerUserAgents',
  bundled: 'layerBundled',
  runtime: 'layerRuntime',
}

/**
 * Wording key for one layer heading.
 * @param layer - the discovery layer.
 * @returns the dictionary key that names the layer.
 */
export function layerLabel(layer: SkillInventoryLayer): CapabilityInventoryLocaleKey {
  return LAYER_LABEL[layer]
}

/**
 * Wording key for the three invocation policies; a skill that neither surface
 * may invoke still renders as model-only, matching the Host's earliest filter.
 * @param entry - the skill row.
 * @returns the policy wording key.
 */
export function invocationPolicyKey(entry: Pick<SkillInventoryEntry, 'modelInvocable' | 'userInvocable'>): CapabilityInventoryLocaleKey {
  if (entry.modelInvocable && entry.userInvocable) return 'policyBoth'
  if (entry.modelInvocable) return 'policyModel'
  return 'policyUser'
}

/**
 * Fold a home-directory prefix to `~`, leaving any other path unchanged.
 * @param path - absolute instruction-file path.
 * @param home - Host home directory, absent before the first ready frame.
 * @returns the display path.
 */
export function foldHome(path: string, home: string | undefined): string {
  if (home === undefined || home === '') return path
  const normalized = path.replaceAll('\\', '/')
  const prefix = home.replaceAll('\\', '/').replace(/\/+$/, '')
  if (prefix === '' || !normalized.startsWith(`${prefix}/`)) return path
  return `~${normalized.slice(prefix.length)}`
}
