// @vitest-environment jsdom
/** MCP panel rendering: loading, empty, error, rows with their actions, and the viewer's read-only state. */
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { McpServerEntry } from '@deepseek-ai/dsh-mcp-manager/types'
import { McpPage, type McpPanelProps } from '../src/client/mcp/page.tsx'
import { createMcpStore } from '../src/client/mcp/store.ts'
import { zh } from '../src/client/locales.ts'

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
  const face = { refresh: vi.fn(), restart: vi.fn(), probe: vi.fn() }
  const props: Partial<McpPanelProps> = {
    t: makeTranslate(zh),
    useStore: (selector: (state: ReturnType<typeof instance.getSnapshot>) => unknown) => {
      return useSyncExternalStore(
        listener => instance.subscribe(listener),
        () => selector(instance.getSnapshot()),
      )
    },
    actions: instance.actions,
    useRemoteAccess: () => !readOnly,
    usePanelInfo: () => ({ activePanelId: null }),
    ...face,
  }
  return { instance, face, view: render(<McpPage {...props as McpPanelProps} />) }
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
