/**
 * Projection helpers for the MCP capability inventory. Everything here is
 * Host-side and read-only: it turns a managed entry or a profile-row
 * configuration into the redacted row the Client renders. Header values,
 * environment values, argument contents, URL credentials, query, and fragment
 * never leave this module.
 *
 * @module
 */

import { win32 } from 'node:path'
import type { McpConnectionStatus } from '@deepseek-ai/dsh-mcp-client/types'
import type {
  McpManagedServerStatus,
  McpServerAction,
  McpServerEndpoint,
  McpServerEntry,
  McpServerStatus,
  McpServerTransport,
} from './types.ts'

/** The `@deepseek-ai/dsh-mcp-client` Loader row a profile patch inserts directly. */
export const PROFILE_ROW_MODULE = '@deepseek-ai/dsh-mcp-client'

/** Managed server row registered by the profile Loader. */
export const MANAGED_PROFILE_ROW_MODULE = '@deepseek-ai/dsh-mcp-manager/server'

/** Severity order; lower sorts first. Equal severities fall back to the server name. */
const SEVERITY: Record<McpServerStatus, number> = {
  failed: 0,
  'waiting-authorization': 1,
  'waiting-credentials': 2,
  reconnecting: 3,
  connecting: 4,
  starting: 4,
  connected: 5,
  disabled: 6,
  closed: 7,
  unknown: 8,
}

/**
 * Strip credentials, query, and fragment from a connection URL.
 * @param raw - declared endpoint URL, possibly malformed.
 * @returns origin plus path, or `undefined` when the value is not a URL.
 */
export function sanitizeEndpointUrl(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === '') return undefined
  try {
    const url = new URL(raw)
    return `${url.origin}${url.pathname}`
  } catch {
    return undefined
  }
}

/**
 * Reduce a stdio executable to its file name.
 * @param raw - declared command path.
 * @returns the file name, or `undefined` when unset.
 */
export function commandFileBase(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === '') return undefined
  return win32.basename(raw)
}

/**
 * Normalize a declared transport to the inventory vocabulary.
 * @param raw - declared transport value.
 * @returns the matching transport, or `unknown`.
 */
export function transportOf(raw: unknown): McpServerTransport {
  return raw === 'stdio' || raw === 'streamable-http' || raw === 'sse' ? raw : 'unknown'
}

/**
 * Map an MCP instance connection status to the inventory vocabulary.
 * @param status - status a profile row's cell publishes.
 * @returns the inventory status.
 */
export function statusOfConnection(status: McpConnectionStatus): McpServerStatus {
  return status.state
}

/**
 * Map a managed server status to the inventory vocabulary.
 * @param status - status `mcpManager/list()` reports.
 * @returns the inventory status.
 */
export function statusOfManaged(status: McpManagedServerStatus): McpServerStatus {
  return status.state
}

/**
 * Build the redacted endpoint projection.
 * @param transport - normalized transport.
 * @param url - declared streamable-http URL.
 * @param command - declared stdio command.
 * @param args - declared stdio arguments; only the count is projected.
 * @returns the endpoint without any credential-bearing field.
 */
export function endpointOf(
  transport: McpServerTransport,
  url: string | undefined,
  command: string | undefined,
  args: readonly string[] | undefined,
): McpServerEndpoint {
  if (transport === 'streamable-http' || transport === 'sse') {
    const sanitized = sanitizeEndpointUrl(url)
    return sanitized === undefined ? {} : { url: sanitized }
  }
  if (transport === 'stdio') {
    return {
      ...commandFileBase(command) === undefined ? {} : { command: commandFileBase(command) as string },
      argCount: args?.length ?? 0,
    }
  }
  return {}
}

/**
 * Project header names only; values never cross.
 * @param headers - declared header dictionary.
 * @returns the header names in declaration order.
 */
export function headerKeysOf(headers: Readonly<Record<string, unknown>> | undefined): string[] {
  return headers === undefined ? [] : Object.keys(headers)
}

/**
 * v1 actions for one row. `restart` and `probe` exist for managed entries;
 * `authorize` is absent until the Host publishes an authorization Remote.
 * @param managed - whether the mcp-manager operates the entry.
 * @returns the actions the Client renders, with unavailability reasons.
 */
export function actionsOf(managed: boolean): McpServerAction[] {
  return [
    { id: 'restart', enabled: managed, ...managed ? {} : { disabledReason: 'unmanaged' as const } },
    { id: 'probe', enabled: managed, ...managed ? {} : { disabledReason: 'unmanaged' as const } },
  ]
}

/**
 * Sort inventory rows by severity, then by server name.
 * @param entries - rows in observation order.
 * @returns a new severity-ordered list; the input is not mutated.
 */
export function sortInventoryEntries(entries: readonly McpServerEntry[]): McpServerEntry[] {
  return [...entries].sort((left, right) =>
    SEVERITY[left.status] - SEVERITY[right.status]
    || (left.serverName < right.serverName ? -1 : left.serverName > right.serverName ? 1 : 0))
}
