/**
 * Per-server runtime status, list views, and the MCP manager's Cordis event.
 * Types only — no runtime code.
 *
 * @module @deepseek-ai/dsh-mcp-manager/types
 */

import type { McpCloseResult, McpConnectionStatus, McpOAuthAttemptView } from '@deepseek-ai/dsh-mcp-client/types'

/**
 * Status of one managed server. Extends the mcp-client connection status with
 * manager-owned conditions: `disabled` when the configured entry requests no
 * live instance, `load` when plugin activation failed, and `cleanup` when an
 * instance or probe could not confirm closure or finish local cleanup.
 * Cleanup results retain any unconfirmed closure and the first diagnostic.
 */
export type McpManagedServerStatus =
  | McpConnectionStatus
  | { state: 'disabled' }
  | { state: 'failed'; reason: 'load'; lastError: string }
  | { state: 'failed'; reason: 'cleanup'; result: McpCloseResult }

/** One managed server as a management surface lists it. */
export interface McpManagedServerView {
  /** The latest explicit authorization attempt for an OAuth entry, until its owner is retired. */
  authorization?: McpOAuthAttemptView
  /** The configured `servers` key or registered name; also the instance's `serverName` tool namespace. */
  name: string
  /** Whether a configured or registered entry still exists; false for retained cleanup failures after removal. */
  configured: boolean
  /** Current runtime status. */
  status: McpManagedServerStatus
}

/** Where one inventory row comes from: Settings, a plugin registration, or a profile patch row. */
export type McpServerSource = 'settings' | 'plugin' | 'profileRow'

/** Transport an inventory row connects through; `unknown` covers unrecognized profile rows. */
export type McpServerTransport = 'streamable-http' | 'stdio' | 'sse' | 'unknown'

/**
 * Inventory status: the connection states an MCP instance reports plus the
 * manager-owned `disabled`, `failed`, and the `unknown` a profile row reports
 * before its instance registers a status cell.
 */
export type McpServerStatus =
  | 'connected'
  | 'connecting'
  | 'starting'
  | 'reconnecting'
  | 'waiting-authorization'
  | 'waiting-credentials'
  | 'closed'
  | 'failed'
  | 'disabled'
  | 'unknown'

/** Action a management surface may invoke on an inventory row. */
export type McpServerActionId = 'restart' | 'probe' | 'authorize'

/** Stable reason an action is unavailable; the Client owns the localized wording. */
export type McpServerActionDisabledReason = 'unmanaged' | 'viewer'

/** One action an inventory row offers, with its availability. */
export interface McpServerAction {
  /** Action identity the Client invokes. */
  id: McpServerActionId
  /** Whether the current caller may invoke it. */
  enabled: boolean
  /** Why it is unavailable; present only when `enabled` is false. */
  disabledReason?: McpServerActionDisabledReason
}

/**
 * Redacted connection endpoint. Header values, environment values, argument
 * contents, URL credentials, query, and fragment never cross this contract.
 */
export interface McpServerEndpoint {
  /** Streamable HTTP endpoint with user information, query, and fragment removed. */
  url?: string
  /** stdio executable file name only. */
  command?: string
  /** stdio argument count only. */
  argCount?: number
}

/** One MCP server as the capability inventory lists it. */
export interface McpServerEntry {
  /** Server name, also the `mcp__<serverName>__<tool>` namespace. */
  serverName: string
  /** Loader entry id; present for a profile row and `null` for managed entries. */
  entryId: string | null
  /** Where the entry comes from. */
  source: McpServerSource
  /** Whether the mcp-manager operates this entry. */
  managed: boolean
  /** Whether the entry asks for a running instance. */
  enabled: boolean
  /** Transport, or `unknown` for an unrecognized profile row. */
  transport: McpServerTransport
  /** Redacted endpoint projection. */
  endpoint: McpServerEndpoint
  /** Header names only; values are never projected. */
  headerKeys: string[]
  /** Current status. */
  status: McpServerStatus
  /** Registered tool count; present only while connected. */
  toolCount?: number
  /** Loader fiber phase of a profile row; `null` for managed entries. */
  fiberPhase: 'pending' | 'loading' | 'active' | 'failed' | 'unloading' | null
  /** Actions the row offers; unimplemented actions are absent. */
  actions: McpServerAction[]
  /** A profile row duplicates a managed server name; the managed entry is listed. */
  warning?: 'duplicate-server-name'
}

/** One snapshot of every MCP server the profile can see. */
export interface McpInventory {
  /** Launching profile name, or `''` outside a profile. */
  profileId: string
  /** Entries sorted by severity, then name. */
  entries: McpServerEntry[]
  /** Observation time in epoch milliseconds. */
  generatedAt: number
  /** Set when the Loader is unavailable, so profile rows could not be enumerated. */
  degraded?: 'loader-unavailable'
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * A managed server's connection status or authorization view changed;
     * read `list()` for the current authorization view. Emitted while the
     * manager is live and either the entry is configured or registered, or a
     * runtime record remains. Removed entries may emit cleanup
     * failures; `watch` and `list()` report removals.
     * Lifecycle operations do not wait for listeners. Synchronous throws and
     * returned promise rejections are logged without skipping other listeners.
     * @param name - the configured `servers` key or registered name.
     * @param status - the status now current for that server.
     * @mode parallel
     */
    'mcp-manager/status'(name: string, status: McpManagedServerStatus): void | Promise<void>
  }
}
