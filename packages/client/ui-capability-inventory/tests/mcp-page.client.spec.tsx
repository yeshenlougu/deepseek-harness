// @vitest-environment jsdom
/** MCP panel rendering: loading, empty, error, rows with their actions, and the viewer's read-only state. */
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { McpServerEntry } from '@deepseek-ai/dsh-mcp-manager/types'
import { McpPage, type McpPanelProps } from '../src/client/mcp/page.tsx'
import { createMcpStore } from '../src/client/mcp/store.ts'
import { zh } from '../src/client/locales.ts'
import { mcpManagementLocales } from '../src/client/mcp/locales.ts'
import type { McpEditProblem, McpSettingsRead } from '../src/client/mcp/settings.ts'

const labels = { ...zh, ...mcpManagementLocales.zh }
const settingsView: McpSettingsRead = {
  view: {
    ns: 'mcp-manager', autoGenerate: false, schema: {}, applies: 'live', secrets: [], revision: 17,
    value: { servers: { alpha: { transport: 'streamable-http', url: 'https://host/openapi/mcp', enabled: true } } },
  },
}

afterEach(cleanup)

function entry(serverName: string, overrides: Partial<McpServerEntry> = {}): McpServerEntry {
  return {
    serverName,
    entryId: null,
    source: 'settings',
    managed: true,
    enabled: true,
    transport: 'streamable-http',
    endpoint: { url: 'https://host/openapi/mcp' },
    headerKeys: ['authorization'],
    status: 'connected',
    toolCount: 3,
    fiberPhase: null,
    actions: [{ id: 'restart', enabled: true }, { id: 'probe', enabled: true }],
    ...overrides,
  }
}

function setup(readOnly = false) {
  const instance = createMcpStore().create()
  const face = {
    refresh: vi.fn(), restart: vi.fn(), probe: vi.fn(),
    settings: {
      readSettings: vi.fn<() => Promise<McpSettingsRead>>().mockResolvedValue(settingsView),
      writeSettings: vi.fn<() => Promise<McpEditProblem | undefined>>().mockResolvedValue(undefined),
    },
  }
  const props = {
    t: makeTranslate(labels),
    useStore: <T,>(selector: (state: ReturnType<typeof instance.getSnapshot>) => T) => {
      return useSyncExternalStore(
        listener => instance.subscribe(listener),
        () => selector(instance.getSnapshot()),
      )
    },
    actions: instance.actions,
    useRemoteAccess: () => !readOnly,
    ...face,
  }
  const slotProps: Partial<McpPanelProps> = props
  return { instance, face, view: render(<McpPage {...slotProps as McpPanelProps} />) }
}

describe('MCP panel', () => {
  it('renders the title and loading skeleton while the first read runs', () => {
    const { view } = setup()
    expect(view.getByRole('heading', { name: zh.panelMcp })).toBeTruthy()
    expect(view.getByText(zh.mcpIntro)).toBeTruthy()
  })

  it('lists rows, expands one, and invokes restart and probe', () => {
    const { instance, face, view } = setup()
    act(() => { instance.actions.load({ profileId: 'desktop', entries: [entry('alpha')], generatedAt: 1 }) })
    const row = view.getByRole('button', { name: /alpha/ })
    expect(view.getByText('已连接 · 3 个工具')).toBeTruthy()
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    const region = within(view.getByRole('region'))
    fireEvent.click(region.getByRole('button', { name: zh.actionRestart }))
    expect(face.restart).toHaveBeenCalledWith('alpha')
    fireEvent.click(region.getByRole('button', { name: zh.actionProbe }))
    expect(face.probe).toHaveBeenCalledWith('alpha')
  })

  it('keeps an unmanaged row action visible but disabled with its reason', () => {
    const { instance, view } = setup()
    act(() => {
      instance.actions.load({
        profileId: 'desktop',
        generatedAt: 1,
        entries: [entry('row', {
          source: 'profileRow',
          managed: false,
          entryId: 'row-entry',
          fiberPhase: 'active',
          actions: [
            { id: 'restart', enabled: false, disabledReason: 'unmanaged' },
            { id: 'probe', enabled: false, disabledReason: 'unmanaged' },
          ],
        })],
      })
    })
    fireEvent.click(view.getByRole('button', { name: /row/ }))
    const restart = within(view.getByRole('region')).getByRole('button', { name: zh.actionRestart })
    expect(restart.hasAttribute('disabled')).toBe(true)
    expect(restart.closest('span')?.getAttribute('title')).toBe(zh.reasonUnmanaged)
  })

  it('marks a viewer read-only and disables every action', () => {
    const { instance, view } = setup(true)
    act(() => { instance.actions.load({ profileId: 'desktop', entries: [entry('alpha')], generatedAt: 1 }) })
    expect(view.getByText(zh.readOnly)).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: /alpha/ }))
    expect(within(view.getByRole('region')).getByRole('button', { name: zh.actionRestart }).hasAttribute('disabled')).toBe(true)
  })

  it('shows the empty state, the error with retry, the degraded banner, and the notice', () => {
    const { instance, face, view } = setup()
    act(() => { instance.actions.load({ profileId: 'desktop', entries: [], generatedAt: 1 }) })
    expect(view.getByText(zh.emptyMcp)).toBeTruthy()

    act(() => { instance.actions.fail('boom') })
    expect(view.getByText('boom')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: zh.retry }))
    expect(face.refresh).toHaveBeenCalled()

    act(() => { instance.actions.load({ profileId: 'desktop', entries: [], generatedAt: 1, degraded: 'loader-unavailable' }) })
    expect(view.getByText(zh.degradedLoader)).toBeTruthy()
    act(() => { instance.actions.showNotice({ kind: 'probe-failed', server: 'alpha', detail: 'refused' }) })
    expect(view.getByText(zh.probeFailed.replace('{reason}', 'refused'))).toBeTruthy()
    act(() => { instance.actions.markStreamFailed() })
    expect(view.getByText(zh.streamFailed)).toBeTruthy()
  })

  it('adds a server from the inventory and writes the revision captured before editing', async () => {
    const { instance, face, view } = setup()
    act(() => { instance.actions.load({ profileId: 'desktop', entries: [], generatedAt: 1 }) })
    fireEvent.click(view.getByRole('button', { name: labels.mcpAdd }))
    const dialog = within(await screen.findByRole('dialog', { name: labels.mcpAdd }))
    fireEvent.change(await dialog.findByLabelText(labels.mcpName), { target: { value: 'fixture' } })
    fireEvent.change(dialog.getByLabelText(labels.mcpUrl), { target: { value: 'https://example.invalid/mcp' } })
    const transport = dialog.getByLabelText(labels.transport)
    fireEvent.change(transport, { target: { value: 'stdio' } })
    fireEvent.change(dialog.getByLabelText(labels.mcpCommand), { target: { value: 'fixture-command' } })
    fireEvent.change(transport, { target: { value: 'streamable-http' } })
    expect(dialog.getByLabelText<HTMLInputElement>(labels.mcpUrl).value).toBe('https://example.invalid/mcp')
    fireEvent.change(transport, { target: { value: 'stdio' } })
    expect(dialog.getByLabelText<HTMLInputElement>(labels.mcpCommand).value).toBe('fixture-command')
    fireEvent.change(transport, { target: { value: 'streamable-http' } })
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: labels.mcpSave })) })
    expect(face.settings.writeSettings).toHaveBeenCalledExactlyOnceWith([
      { op: 'set', path: ['servers', 'fixture'], value: { transport: 'streamable-http', url: 'https://example.invalid/mcp', headers: {} } },
    ], 17)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(view.getByText(labels.mcpSaved)).toBeTruthy()
  })

  it('keeps a stale draft visible and prevents resubmitting at the same revision', async () => {
    const { instance, face, view } = setup()
    act(() => { instance.actions.load({ profileId: 'desktop', entries: [entry('alpha')], generatedAt: 1 }) })
    face.settings.writeSettings.mockResolvedValueOnce('mcpSettingsConflict')
    fireEvent.click(view.getByRole('button', { name: /alpha/ }))
    fireEvent.click(view.getByRole('button', { name: labels.mcpEdit }))
    const dialog = within(await screen.findByRole('dialog', { name: labels.mcpEdit }))
    expect(dialog.queryByLabelText(labels.mcpUrl)).toBeNull()
    fireEvent.click(dialog.getByRole('button', { name: labels.mcpReveal }))
    const endpoint = await dialog.findByLabelText<HTMLInputElement>(labels.mcpUrl)
    fireEvent.change(endpoint, { target: { value: 'https://example.invalid/draft' } })
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: labels.mcpSave })) })
    expect(dialog.getByRole('alert').textContent).toBe(labels.mcpSettingsConflict)
    expect(endpoint.value).toBe('https://example.invalid/draft')
    expect(dialog.getByRole('button', { name: labels.mcpSave }).hasAttribute('disabled')).toBe(true)
  })

  it('confirms disable and remove and keeps the row when removal fails', async () => {
    const { instance, face, view } = setup()
    act(() => { instance.actions.load({ profileId: 'desktop', entries: [entry('alpha')], generatedAt: 1 }) })
    fireEvent.click(view.getByRole('button', { name: /alpha/ }))
    fireEvent.click(view.getByRole('button', { name: labels.mcpDisable }))
    const disable = within(await screen.findByRole('dialog', { name: labels.mcpDisable }))
    await act(async () => { fireEvent.click(disable.getByRole('button', { name: labels.mcpDisable })) })
    expect(face.settings.writeSettings).toHaveBeenLastCalledWith([{ op: 'set', path: ['servers', 'alpha', 'enabled'], value: false }], 17)
    face.settings.writeSettings.mockResolvedValueOnce('mcpSettingsRejected')
    fireEvent.click(view.getByRole('button', { name: labels.mcpRemove }))
    const remove = within(await screen.findByRole('dialog', { name: labels.mcpRemove }))
    await act(async () => { fireEvent.click(remove.getByRole('button', { name: labels.mcpRemove })) })
    expect(face.settings.writeSettings).toHaveBeenLastCalledWith([{ op: 'unset', path: ['servers', 'alpha'] }], 17)
    expect(remove.getByRole('alert').textContent).toBe(labels.mcpSettingsRejected)
    expect(view.getByText('alpha')).toBeTruthy()
  })

  it('renders a search box only when the list is long enough', () => {
    const { instance, view } = setup()
    act(() => { instance.actions.load({ profileId: 'desktop', entries: [entry('alpha')], generatedAt: 1 }) })
    expect(view.queryByRole('searchbox')).toBeNull()
    act(() => {
      instance.actions.load({
        profileId: 'desktop',
        generatedAt: 1,
        entries: Array.from({ length: 11 }, (_, index) => entry(`s${index}`)),
      })
    })
    const search = view.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 's10' } })
    expect(view.getByRole('button', { name: /s10/ })).toBeTruthy()
    expect(view.queryByRole('button', { name: 's1' })).toBeNull()
  })
})
