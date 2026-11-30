/** MCP inventory projection: redacted endpoints, status mapping, action gating, and severity order. */
import { describe, expect, it } from 'vitest'
import {
  actionsOf, commandFileBase, endpointOf, headerKeysOf, sanitizeEndpointUrl,
  sortInventoryEntries, statusOfConnection, statusOfManaged, transportOf,
} from '../src/inventory.ts'
import type { McpServerEntry } from '../src/types.ts'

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

describe('MCP inventory projection', () => {
  it('removes credentials, query, and fragment from an endpoint URL', () => {
    expect(sanitizeEndpointUrl('https://user:secret@example.com:8443/openapi/mcp?key=1#frag'))
      .toBe('https://example.com:8443/openapi/mcp')
    expect(sanitizeEndpointUrl('not a url')).toBeUndefined()
    expect(sanitizeEndpointUrl('')).toBeUndefined()
    expect(sanitizeEndpointUrl(undefined)).toBeUndefined()
  })

  it('reduces a stdio command to its file name', () => {
    expect(commandFileBase('/usr/local/bin/node')).toBe('node')
    expect(commandFileBase('C:\\tools\\server.cmd')).toBe('server.cmd')
    expect(commandFileBase('')).toBeUndefined()
    expect(commandFileBase(undefined)).toBeUndefined()
  })

  it('normalizes a declared transport and projects only the count of arguments', () => {
    expect(transportOf('stdio')).toBe('stdio')
    expect(transportOf('streamable-http')).toBe('streamable-http')
    expect(transportOf('sse')).toBe('sse')
    expect(transportOf('websocket')).toBe('unknown')
    expect(endpointOf('stdio', undefined, '/bin/node', ['a', 'b'])).toEqual({ command: 'node', argCount: 2 })
    expect(endpointOf('streamable-http', 'https://host/x?q=1', undefined, undefined)).toEqual({ url: 'https://host/x' })
    expect(endpointOf('unknown', undefined, undefined, undefined)).toEqual({})
  })

  it('projects header names and never their values', () => {
    expect(headerKeysOf({ authorization: 'Bearer secret', 'x-key': 'v' })).toEqual(['authorization', 'x-key'])
    expect(headerKeysOf(undefined)).toEqual([])
  })

  it('maps statuses and disables actions for unmanaged rows', () => {
    expect(statusOfConnection({ state: 'connected', toolCount: 2, connectedAt: 1 })).toBe('connected')
    expect(statusOfManaged({ state: 'disabled' })).toBe('disabled')
    expect(statusOfManaged({ state: 'failed', reason: 'load', lastError: 'boom' })).toBe('failed')
    expect(actionsOf(true).every(action => action.enabled)).toBe(true)
    expect(actionsOf(false)).toEqual([
      { id: 'restart', enabled: false, disabledReason: 'unmanaged' },
      { id: 'probe', enabled: false, disabledReason: 'unmanaged' },
    ])
  })

  it('orders rows by severity, then by name', () => {
    const sorted = sortInventoryEntries([
      entry('zeta', 'connected'),
      entry('beta', 'failed'),
      entry('alpha', 'failed'),
      entry('omega', 'disabled'),
      entry('gamma', 'unknown'),
    ])
    expect(sorted.map(row => row.serverName)).toEqual(['alpha', 'beta', 'zeta', 'omega', 'gamma'])
  })
})
