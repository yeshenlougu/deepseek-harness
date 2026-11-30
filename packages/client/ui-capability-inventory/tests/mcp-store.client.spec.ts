/** MCP panel store: one sort per snapshot, in-place stream merge, and the action progress. */
import { describe, expect, it } from 'vitest'
import type { McpInventory, McpServerEntry } from '@deepseek-ai/dsh-mcp-manager/types'
import { createMcpStore, mergeInPlace, sortBySeverity } from '../src/client/mcp/store.ts'

function entry(serverName: string, status: McpServerEntry['status']): McpServerEntry {
  return {
    serverName,
    entryId: null,
    source: 'settings',
    managed: true,
    enabled: true,
    transport: 'streamable-http',
    endpoint: {},
    headerKeys: [],
    status,
    fiberPhase: null,
    actions: [],
  }
}

function inventory(...entries: McpServerEntry[]): McpInventory {
  return { profileId: 'desktop', entries, generatedAt: 1 }
}

describe('MCP panel store', () => {
  it('sorts the loaded snapshot and keeps the order on a pushed update', () => {
    const store = createMcpStore().create()
    store.actions.load(inventory(entry('beta', 'connected'), entry('alpha', 'failed')))
    expect(store.getSnapshot().phase).toBe('ready')
    expect(store.getSnapshot().entries.map(row => row.serverName)).toEqual(['alpha', 'beta'])

    store.actions.update(inventory(entry('beta', 'failed'), entry('alpha', 'connected'), entry('gamma', 'disabled')))
    expect(store.getSnapshot().entries.map(row => row.serverName)).toEqual(['alpha', 'beta', 'gamma'])
  })

  it('merges a push by name: known rows keep their place and removed rows disappear', () => {
    expect(mergeInPlace(
      [entry('a', 'connected'), entry('b', 'failed')],
      [entry('c', 'disabled'), entry('b', 'connected')],
    ).map(row => [row.serverName, row.status])).toEqual([['b', 'connected'], ['c', 'disabled']])
  })

  it('sorts equal severities by name', () => {
    expect(sortBySeverity([entry('z', 'connected'), entry('a', 'connected')]).map(row => row.serverName)).toEqual(['a', 'z'])
  })

  it('records the failure and returns to loading for a retry', () => {
    const store = createMcpStore().create()
    store.actions.fail('boom')
    expect(store.getSnapshot().phase).toBe('error')
    expect(store.getSnapshot().error).toBe('boom')
    store.actions.relayLoaded()
    expect(store.getSnapshot().phase).toBe('loading')
    expect(store.getSnapshot().error).toBeUndefined()
  })

  it('tracks expansion, busy rows, stream loss, and the latest notice', () => {
    const store = createMcpStore().create()
    store.actions.toggleExpanded('a')
    store.actions.toggleExpanded('b')
    expect(store.getSnapshot().expanded).toEqual(['a', 'b'])
    store.actions.toggleExpanded('a')
    expect(store.getSnapshot().expanded).toEqual(['b'])

    store.actions.setBusy('a', true)
    expect(store.getSnapshot().busy).toEqual(['a'])
    store.actions.setBusy('a', false)
    expect(store.getSnapshot().busy).toEqual([])

    store.actions.markStreamFailed()
    expect(store.getSnapshot().streamFailed).toBe(true)
    store.actions.clearStreamFailed()
    expect(store.getSnapshot().streamFailed).toBe(false)

    store.actions.showNotice({ kind: 'probe-ok', server: 'a' })
    expect(store.getSnapshot().notice).toEqual({ kind: 'probe-ok', server: 'a' })
    store.actions.dismissNotice()
    expect(store.getSnapshot().notice).toBeUndefined()
  })

  it('keeps the degraded marker only while the Host reports it', () => {
    const store = createMcpStore().create()
    store.actions.load({ profileId: '', entries: [], generatedAt: 1, degraded: 'loader-unavailable' })
    expect(store.getSnapshot().degraded).toBe('loader-unavailable')
    store.actions.update(inventory())
    expect(store.getSnapshot().degraded).toBeUndefined()
  })
})
