/**
 * MCP panel state: the severity-sorted snapshot, the live stream's in-place
 * refresh, per-row action progress, and the panels' notice line. Sorting runs
 * once per loaded snapshot; a stream push replaces rows by name and keeps the
 * existing order, so a status change never moves a row under the pointer.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { RemoteStream } from '@deepseek-ai/dsh-api-gateway/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { defineStore, type EngineStoreHandle, type EngineStoreInstance } from '@deepseek-ai/dsh-client-store'
import type { McpInventory, McpServerEntry } from '@deepseek-ai/dsh-mcp-manager/types'

/** One notice the panel shows after an action or probe. */
export interface McpNotice {
  readonly kind: 'probe-ok' | 'probe-failed' | 'action-failed'
  readonly server: string
  /** Host diagnostic for a failed probe or action. */
  readonly detail?: string
}

/** What the MCP panel reads. */
export interface McpPanelState {
  /** Loading covers the first read of one activation; a later refresh keeps the list. */
  phase: 'loading' | 'ready' | 'error'
  /** Rows in their loaded order; a stream push never reorders them. */
  entries: readonly McpServerEntry[]
  /** Failure of the snapshot read. */
  error?: string
  /** The live stream stopped; the list stays visible but may be stale. */
  streamFailed: boolean
  /** Profile rows could not be enumerated because the Loader is absent. */
  degraded?: 'loader-unavailable'
  /** Expanded row names. */
  expanded: readonly string[]
  /** Rows with an action in flight. */
  busy: readonly string[]
  /** The latest action or probe notice. */
  notice?: McpNotice
}

/** Writes the MCP panel performs; the component receives only these. */
type McpPanelActions = {
  load: (draft: McpPanelState, inventory: McpInventory) => void
  update: (draft: McpPanelState, inventory: McpInventory) => void
  fail: (draft: McpPanelState, reason: string) => void
  relayLoaded: (draft: McpPanelState) => void
  markStreamFailed: (draft: McpPanelState) => void
  clearStreamFailed: (draft: McpPanelState) => void
  toggleExpanded: (draft: McpPanelState, serverName: string) => void
  setBusy: (draft: McpPanelState, serverName: string, busy: boolean) => void
  showNotice: (draft: McpPanelState, notice: McpNotice) => void
  dismissNotice: (draft: McpPanelState) => void
}

/**
 * Sort a snapshot by severity, then name.
 * @param entries - rows in Host observation order.
 * @returns a new severity-ordered list.
 */
export function sortBySeverity(entries: readonly McpServerEntry[]): McpServerEntry[] {
  const rank: Record<McpServerEntry['status'], number> = {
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
  return [...entries].sort((left, right) =>
    rank[left.status] - rank[right.status]
    || (left.serverName < right.serverName ? -1 : left.serverName > right.serverName ? 1 : 0))
}

/**
 * Merge a pushed snapshot into the current order: known rows keep their
 * position, new rows append, and rows the Host dropped disappear.
 * @param current - the order shown now.
 * @param pushed - the complete pushed snapshot.
 * @returns the merged order.
 */
export function mergeInPlace(current: readonly McpServerEntry[], pushed: readonly McpServerEntry[]): McpServerEntry[] {
  const byName = new Map(pushed.map(entry => [entry.serverName, entry]))
  const kept: McpServerEntry[] = []
  for (const entry of current) {
    const next = byName.get(entry.serverName)
    if (next !== undefined) kept.push(next)
  }
  const seen = new Set(kept.map(entry => entry.serverName))
  for (const entry of pushed) {
    if (!seen.has(entry.serverName)) kept.push(entry)
  }
  return kept
}

/**
 * Create the MCP panel store.
 * @returns the registration-owned store handle.
 */
export function createMcpStore(): EngineStoreHandle<McpPanelState, McpPanelActions> {
  return defineStore({
    init: (): McpPanelState => ({
      phase: 'loading',
      entries: [],
      streamFailed: false,
      expanded: [],
      busy: [],
    }),
    actions: {
      load: (draft, inventory) => {
        draft.phase = 'ready'
        draft.entries = sortBySeverity(inventory.entries)
        delete draft.error
        if (inventory.degraded === undefined) delete draft.degraded
        else draft.degraded = inventory.degraded
      },
      update: (draft, inventory) => {
        if (draft.phase !== 'ready') {
          draft.phase = 'ready'
          draft.entries = sortBySeverity(inventory.entries)
        } else {
          draft.entries = mergeInPlace(draft.entries, inventory.entries)
        }
        delete draft.error
        if (inventory.degraded === undefined) delete draft.degraded
        else draft.degraded = inventory.degraded
      },
      fail: (draft, reason) => {
        draft.phase = 'error'
        draft.error = reason
      },
      relayLoaded: (draft) => {
        draft.phase = 'loading'
        delete draft.error
      },
      markStreamFailed: (draft) => { draft.streamFailed = true },
      clearStreamFailed: (draft) => { draft.streamFailed = false },
      toggleExpanded: (draft, serverName) => {
        draft.expanded = draft.expanded.includes(serverName)
          ? draft.expanded.filter(name => name !== serverName)
          : [...draft.expanded, serverName]
      },
      setBusy: (draft, serverName, busy) => {
        const without = draft.busy.filter(name => name !== serverName)
        draft.busy = busy ? [...without, serverName] : without
      },
      showNotice: (draft, notice) => { draft.notice = notice },
      dismissNotice: (draft) => { delete draft.notice },
    },
  })
}

/**
 * The apply-world controller: owns the snapshot read, the live subscription,
 * and the two write actions. The page component receives only its callbacks.
 */
export class McpPanelController {
  private active = false
  private stream: RemoteStream<McpInventory> | undefined

  /**
   * @param ctx - the browser context carrying the Remote client.
   * @param store - the page's shared store instance.
   */
  constructor(
    private readonly ctx: Context,
    private readonly store: EngineStoreInstance<McpPanelState, McpPanelActions>,
  ) {}

  /** Start reading only while the panel is visible; the stream opens on first activation. */
  activate(): void {
    if (this.active) return
    this.active = true
    void this.refresh()
    this.follow()
  }

  /** Stop the live stream when the panel loses focus. */
  deactivate(): void {
    this.active = false
    const stream = this.stream
    this.stream = undefined
    void stream?.dispose()
  }

  /** Read one snapshot; a first read shows the loading state, a later refresh keeps the list. */
  async refresh(): Promise<void> {
    if (this.store.getSnapshot().phase === 'error') this.store.actions.relayLoaded()
    let result: Awaited<ReturnType<Context['remote']['mcpManager']['inventory']>>
    try {
      result = await this.ctx.remote.mcpManager.inventory()
    } catch (error: unknown) {
      this.store.actions.fail(String(error))
      return
    }
    if (!result.ok) {
      this.store.actions.fail(result.error.message)
      return
    }
    this.store.actions.update(result.value)
  }

  /**
   * Restart one managed server.
   * @param serverName - the row's server name.
   */
  async restart(serverName: string): Promise<void> {
    await this.run(serverName, () => this.ctx.remote.mcpManager.restart(serverName))
  }

  /**
   * Probe one managed server and report the outcome.
   * @param serverName - the row's server name.
   */
  async probe(serverName: string): Promise<void> {
    this.store.actions.setBusy(serverName, true)
    try {
      const result = await this.ctx.remote.mcpManager.probe(serverName)
      if (!result.ok) {
        this.store.actions.showNotice({ kind: 'action-failed', server: serverName, detail: result.error.message })
      } else if (result.value.ok) {
        this.store.actions.showNotice({ kind: 'probe-ok', server: serverName })
      } else {
        this.store.actions.showNotice({ kind: 'probe-failed', server: serverName, detail: result.value.message })
      }
    } catch (error: unknown) {
      this.store.actions.showNotice({ kind: 'action-failed', server: serverName, detail: String(error) })
    } finally {
      this.store.actions.setBusy(serverName, false)
    }
  }

  /** Release the stream; a panel leaving the page never keeps a subscription. */
  dispose(): void {
    this.deactivate()
  }

  private async run(
    serverName: string,
    action: () => Promise<{ readonly ok: true } | { readonly ok: false; readonly error: { readonly message: string } }>,
  ): Promise<void> {
    this.store.actions.setBusy(serverName, true)
    try {
      const result = await action()
      if (!result.ok) this.store.actions.showNotice({ kind: 'action-failed', server: serverName, detail: result.error.message })
    } catch (error: unknown) {
      this.store.actions.showNotice({ kind: 'action-failed', server: serverName, detail: String(error) })
    } finally {
      this.store.actions.setBusy(serverName, false)
    }
  }

  private follow(): void {
    const stream = this.ctx.remote.$stream<McpInventory>({
      name: 'MCP inventory',
      open: signal => this.ctx.remote.mcpManager.watchInventory(signal),
      ended: () => new Error('MCP inventory stream ended'),
      carrierFailed: () => { this.store.actions.markStreamFailed() },
    })
    this.stream = stream
    void this.consume(stream)
  }

  private async consume(stream: RemoteStream<McpInventory>): Promise<void> {
    try {
      for await (const item of stream) {
        if (!this.active || this.stream !== stream) return
        this.store.actions.clearStreamFailed()
        this.store.actions.update(item.value)
        item.accept()
      }
    } catch (error: unknown) {
      if (!this.active || this.stream !== stream) return
      this.store.actions.markStreamFailed()
      this.ctx.logger.error('MCP inventory stream failed')
      this.ctx.logger.error(error)
    }
  }
}
