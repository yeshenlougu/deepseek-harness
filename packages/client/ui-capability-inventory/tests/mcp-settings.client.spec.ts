/** MCP editing changes only the selected fields and respects inherited settings. */
import { describe, expect, it } from 'vitest'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import { buildMcpEdit, readMcpDraft } from '../src/client/mcp/settings.ts'

const view: SettingsNamespaceView = {
  ns: 'mcp-manager', autoGenerate: false, schema: {}, applies: 'live', secrets: [], revision: 8,
  base: { servers: { local: { transport: 'stdio', command: '/bin/example', env: { INHERITED: 'yes' } } } },
  value: {
    servers: {
      local: {
        transport: 'stdio', command: '/bin/example', args: ['--fixture'], enabled: false,
        env: { INHERITED: 'yes', KEEP: '${credential:EXAMPLE}', REMOVE: 'no' },
        startupTimeoutMs: 60_000, toolLoading: 'on-demand',
      },
      unrelated: { transport: 'streamable-http', url: 'https://example.invalid/elsewhere' },
    },
  },
}

describe('MCP Settings edits', () => {
  it('preserves unrelated entries, advanced fields, and unchanged credential templates', () => {
    const request = { kind: 'edit', name: 'local' } as const
    const source = readMcpDraft(view, request)
    if ('problem' in source) throw new Error(source.problem)
    const draft = {
      ...source.draft, args: '["--fixture", "a b"]', variables: '{"INHERITED":"yes","KEEP":"${credential:EXAMPLE}","NEW":"ok"}',
    }
    expect(buildMcpEdit(view, request, source, draft, [])).toEqual({ ops: [
      { op: 'set', path: ['servers', 'local', 'args'], value: ['--fixture', 'a b'] },
      { op: 'unset', path: ['servers', 'local', 'env', 'REMOVE'] },
      { op: 'set', path: ['servers', 'local', 'env', 'NEW'], value: 'ok' },
    ] })
  })

  it('allows enabling an inherited server but does not pretend an inherited server or field can be removed', () => {
    expect(readMcpDraft(view, { kind: 'remove', name: 'local' })).toEqual({ problem: 'mcpInheritedServer' })
    const request = { kind: 'toggle', name: 'local' } as const
    const source = readMcpDraft(view, request)
    if ('problem' in source) throw new Error(source.problem)
    expect(buildMcpEdit(view, request, source, source.draft, [])).toEqual({ ops: [
      { op: 'set', path: ['servers', 'local', 'enabled'], value: true },
    ] })
    expect(buildMcpEdit(view, { ...request, kind: 'edit' }, source, { ...source.draft, variables: '{}' }, []))
      .toEqual({ problem: 'mcpInheritedVariable' })
  })

  it('leaves redacted fields untouched even when a draft attempts to add a value at a protected path', () => {
    const masked = { ...view, secrets: [{ path: ['servers', 'local', 'env', 'SECRET'], set: true }] }
    const request = { kind: 'edit', name: 'local' } as const
    const source = readMcpDraft(masked, request)
    if ('problem' in source) throw new Error(source.problem)
    expect(buildMcpEdit(masked, request, source, { ...source.draft, endpoint: '/bin/new' }, []))
      .toEqual({ ops: [{ op: 'set', path: ['servers', 'local', 'command'], value: '/bin/new' }] })
    expect(buildMcpEdit(masked, request, source, {
      ...source.draft, variables: '{"INHERITED":"yes","SECRET":"replacement"}',
    }, [])).toEqual({ problem: 'mcpProtectedField' })
  })

  it('rejects duplicate inventory names and invalid transport fields before a write', () => {
    const request = { kind: 'add' } as const
    const source = readMcpDraft(view, request)
    if ('problem' in source) throw new Error(source.problem)
    const draft = { ...source.draft, name: 'demo', transport: 'stdio' as const, endpoint: '/bin/example' }
    expect(buildMcpEdit(view, request, source, draft, ['demo'])).toEqual({ problem: 'mcpDuplicateName' })
    expect(buildMcpEdit(view, request, source, { ...draft, name: 'bad name' }, [])).toEqual({ problem: 'mcpBadName' })
    expect(buildMcpEdit(view, request, source, { ...draft, endpoint: ' ' }, [])).toEqual({ problem: 'mcpMissingEndpoint' })
    expect(buildMcpEdit(view, request, source, { ...draft, args: '[1]' }, [])).toEqual({ problem: 'mcpBadArgs' })
    expect(buildMcpEdit(view, request, source, { ...draft, variables: '{"invalid":true}' }, [])).toEqual({ problem: 'mcpBadVariables' })
  })
})
