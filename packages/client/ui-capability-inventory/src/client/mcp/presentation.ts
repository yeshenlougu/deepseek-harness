/** Locale keys and state-dot mapping for one MCP inventory row's status and source. */

import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { McpServerEntry, McpServerSource, McpServerStatus } from '@deepseek-ai/dsh-mcp-manager/types'
import type { CapabilityInventoryLocaleKey } from '../locales.ts'

/** Status wording keys. */
const STATUS_LABEL: Record<McpServerStatus, CapabilityInventoryLocaleKey> = {
  connected: 'statusConnected',
  connecting: 'statusConnecting',
  starting: 'statusStarting',
  reconnecting: 'statusReconnecting',
  'waiting-authorization': 'statusWaitingAuthorization',
  'waiting-credentials': 'statusWaitingCredentials',
  closed: 'statusClosed',
  failed: 'statusFailed',
  disabled: 'statusDisabled',
  unknown: 'statusUnknown',
}

/** Status dot appearance; every dot is paired with its wording. */
const STATUS_DOT: Record<McpServerStatus, StateDotState> = {
  connected: 'done',
  connecting: 'ongoing',
  starting: 'ongoing',
  reconnecting: 'ongoing',
  'waiting-authorization': 'warning',
  'waiting-credentials': 'warning',
  closed: 'idle',
  failed: 'error',
  disabled: 'idle',
  unknown: 'idle',
}

/** Source wording keys. */
const SOURCE_LABEL: Record<McpServerSource, CapabilityInventoryLocaleKey> = {
  settings: 'sourceSettings',
  plugin: 'sourcePlugin',
  profileRow: 'sourceProfileRow',
}

/**
 * Wording key for one status.
 * @param status - the inventory status.
 * @returns the dictionary key that names it.
 */
export function statusLabel(status: McpServerStatus): CapabilityInventoryLocaleKey {
  return STATUS_LABEL[status]
}

/**
 * Dot appearance for one status.
 * @param status - the inventory status.
 * @returns the state-dot appearance paired with its wording.
 */
export function statusDot(status: McpServerStatus): StateDotState {
  return STATUS_DOT[status]
}

/**
 * Wording key for one source.
 * @param source - where the row comes from.
 * @returns the dictionary key that names it.
 */
export function sourceLabel(source: McpServerSource): CapabilityInventoryLocaleKey {
  return SOURCE_LABEL[source]
}

/**
 * Redacted endpoint text for one row.
 * @param entry - the inventory row.
 * @returns the URL or executable name, or `undefined` when the row declares neither.
 */
export function endpointText(entry: McpServerEntry): string | undefined {
  return entry.endpoint.url ?? entry.endpoint.command
}
