/** Revision-aware MCP Settings operations and field edits for the inventory editor. */
import type { Context } from '@deepseek-ai/cordis'
import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'

type Json = SettingsNamespaceView['value']
type JsonObject = { [key: string]: Json }

const NAMESPACE = 'mcp-manager'

/** The editor's requested change, identified by the inventory row when applicable. */
export type McpEditRequest = { kind: 'add' } | { kind: 'edit' | 'toggle' | 'remove'; name: string }

/** Localizable failure codes for reading, writing and validating edits. */
export type McpEditProblem = 'mcpSettingsUnavailable' | 'mcpSettingsReadOnly' | 'mcpSettingsConflict'
  | 'mcpSettingsRejected' | 'mcpSettingsUnknown' | 'mcpMissingServer' | 'mcpInheritedServer'
  | 'mcpBadName' | 'mcpDuplicateName' | 'mcpMissingEndpoint' | 'mcpBadArgs' | 'mcpBadVariables'
  | 'mcpInheritedVariable' | 'mcpProtectedField'

/** A Settings namespace read at the revision the dialog will use. */
export type McpSettingsRead = { view: SettingsNamespaceView } | { problem: McpEditProblem }

/** Narrow owner-only callbacks for the panel's editor. */
export interface McpSettingsOperations {
  /** Read the writable settings and capture the revision before displaying editor fields. */
  readonly readSettings: () => Promise<McpSettingsRead>
  /** Write the supplied paths at the captured revision. */
  readonly writeSettings: (ops: SettingsPathOpView[], revision: number) => Promise<McpEditProblem | undefined>
}

/**
 * Bind the MCP editor to the existing Settings Remotes.
 * @param ctx - browser context with the Settings Remotes.
 * @param refresh - refresh the inventory after a committed change.
 * @returns callbacks that report localized failure codes and omit potentially sensitive diagnostics.
 */
export function createMcpSettingsOperations(ctx: Context, refresh: () => void): McpSettingsOperations {
  const settings = ctx.get('remote.settings') as Context['remote']['settings'] | undefined
  return {
    readSettings: async () => {
      if (settings === undefined) return { problem: 'mcpSettingsUnavailable' }
      try {
        const result = await settings.describe()
        if (!result.ok) return { problem: 'mcpSettingsUnavailable' }
        if (!result.value.writable) return { problem: 'mcpSettingsReadOnly' }
        const view = result.value.namespaces.find(candidate => candidate.ns === NAMESPACE)
        return view === undefined ? { problem: 'mcpSettingsUnavailable' } : { view }
      } catch (error: unknown) {
        ctx.logger.debug('Could not read MCP settings', error instanceof Error ? error.name : typeof error)
        return { problem: 'mcpSettingsUnavailable' }
      }
    },
    writeSettings: async (ops, revision) => {
      if (settings === undefined) return 'mcpSettingsUnavailable'
      try {
        const result = await settings.mutate(NAMESPACE, ops, revision)
        if (!result.ok) {
          if (result.error.code === 'settings/conflict') return 'mcpSettingsConflict'
          if (result.error.code === 'settings/rejected') return 'mcpSettingsRejected'
          return 'mcpSettingsUnknown'
        }
      } catch (error: unknown) {
        ctx.logger.debug('Could not confirm the MCP settings write', error instanceof Error ? error.name : typeof error)
        return 'mcpSettingsUnknown'
      }
      refresh()
      return undefined
    },
  }
}

function object(value: Json | undefined): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function own(value: JsonObject, key: string): Json | undefined {
  return Object.hasOwn(value, key) ? value[key] : undefined
}

function server(section: Json | undefined, name: string): Json | undefined {
  return own(object(object(section).servers), name)
}

/** Editable fields displayed for a server's transport. */
export interface McpServerDraft {
  name: string
  transport: 'stdio' | 'streamable-http'
  endpoint: string
  cwd: string
  args: string
  variables: string
}

/** The revision's resolved fields and the editor's initial validation outcome. */
export type McpEditSource = { draft: McpServerDraft; enabled: boolean } | { problem: McpEditProblem }

/**
 * Resolve the selected row against Settings, including whether it can be removed.
 * @param view - current redacted Settings namespace.
 * @param request - action selected in the inventory.
 * @returns prefilled fields or the refusal to open the action.
 */
export function readMcpDraft(view: SettingsNamespaceView, request: McpEditRequest): McpEditSource {
  const name = request.kind === 'add' ? '' : request.name
  const entry = server(view.value, name)
  if (request.kind !== 'add' && entry === undefined) return { problem: 'mcpMissingServer' }
  if (request.kind === 'remove' && server(view.base, name) !== undefined) return { problem: 'mcpInheritedServer' }
  const values = object(entry)
  const transport = values.transport === 'stdio' ? 'stdio' : 'streamable-http'
  const endpoint = transport === 'stdio' ? values.command : values.url
  return {
    draft: {
      name, transport,
      endpoint: typeof endpoint === 'string' ? endpoint : '',
      cwd: typeof values.cwd === 'string' ? values.cwd : '',
      args: JSON.stringify(values.args ?? []),
      variables: JSON.stringify(values[transport === 'stdio' ? 'env' : 'headers'] ?? {}, null, 2),
    },
    enabled: values.enabled !== false,
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

/**
 * Build minimal path changes so omitted fields and other servers survive a write.
 * @param view - Settings namespace captured when the dialog opened.
 * @param request - action selected in the inventory.
 * @param original - the fields shown when the editor opened.
 * @param draft - the submitted values.
 * @param knownNames - inventory names, including plugin and direct profile rows.
 * @returns the write's path operations or a localized validation failure.
 */
export function buildMcpEdit(
  view: SettingsNamespaceView, request: McpEditRequest,
  original: Extract<McpEditSource, { draft: McpServerDraft }>, draft: McpServerDraft, knownNames: readonly string[],
): { ops: SettingsPathOpView[] } | { problem: McpEditProblem } {
  const name = request.kind === 'add' ? draft.name.trim() : request.name
  const path = ['servers', name]
  if (request.kind === 'remove') return { ops: [{ op: 'unset', path }] }
  if (request.kind === 'toggle') return { ops: [{ op: 'set', path: [...path, 'enabled'], value: !original.enabled }] }
  if (request.kind === 'add') {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(name)) return { problem: 'mcpBadName' }
    if (knownNames.includes(name) || server(view.value, name) !== undefined) return { problem: 'mcpDuplicateName' }
  }
  const endpoint = draft.endpoint.trim()
  if (endpoint === '') return { problem: 'mcpMissingEndpoint' }
  const stdio = draft.transport === 'stdio'
  const endpointKey = stdio ? 'command' : 'url'
  const variablesKey = stdio ? 'env' : 'headers'
  const args = stdio ? parse(draft.args || '[]') : []
  if (!Array.isArray(args) || !args.every((arg): arg is string => typeof arg === 'string')) return { problem: 'mcpBadArgs' }
  const variables = parse(draft.variables || '{}')
  if (typeof variables !== 'object' || variables === null || Array.isArray(variables)
    || !Object.values(variables).every(value => typeof value === 'string')) return { problem: 'mcpBadVariables' }
  const entries = Object.entries(variables as Record<string, string>)
  if (request.kind === 'add') {
    return { ops: [{ op: 'set', path, value: {
      transport: draft.transport,
      [endpointKey]: endpoint,
      [variablesKey]: Object.fromEntries(entries),
      ...stdio ? { args, cwd: draft.cwd.trim() } : {},
    } }] }
  }
  const ops: SettingsPathOpView[] = []
  const set = (key: string, value: Json): void => { ops.push({ op: 'set', path: [...path, key], value }) }
  const current = object(server(view.value, name))
  if (draft.endpoint !== original.draft.endpoint) set(endpointKey, endpoint)
  if (stdio && draft.cwd !== original.draft.cwd) set('cwd', draft.cwd.trim())
  if (stdio && JSON.stringify(args) !== original.draft.args) set('args', args)
  const before = object(current[variablesKey])
  const inherited = object(object(server(view.base, name))[variablesKey])
  const after = new Map(entries)
  for (const key of Object.keys(before)) {
    if (after.has(key)) continue
    if (Object.hasOwn(inherited, key)) return { problem: 'mcpInheritedVariable' }
    ops.push({ op: 'unset', path: [...path, variablesKey, key] })
  }
  for (const [key, value] of entries) {
    if (own(before, key) !== value) ops.push({ op: 'set', path: [...path, variablesKey, key], value })
  }
  if (ops.some(op => view.secrets.some(({ path: secret }) =>
    op.path.slice(0, Math.min(op.path.length, secret.length)).every((segment, i) => segment === secret[i])))) {
    return { problem: 'mcpProtectedField' }
  }
  return { ops }
}
