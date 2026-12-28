// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EnvironmentId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { createMediaReads, mediaSettingsAddress, mediaTaskAddress } from '../src/client/MediaRead.ts'
import { MediaToolRow } from '../src/client/MediaToolRow.tsx'
import { MediaModels } from '../src/client/MediaModels.tsx'
import { mediaDictionaries } from '../src/client/MediaLocale.ts'
import { mediaRequests } from '../src/client/MediaRequests.ts'

const WORKSPACE = 'chat-workspace' as WorkspaceId
const TASK = '68a451a0-a651-4aaa-a101-06940a5a9aa0'
const ASSET = 'd90db8fa-9dd4-4f2e-8ec3-b42984b46153'
const t = (key: keyof typeof mediaDictionaries.en, params?: Record<string, string | number>) =>
  mediaDictionaries.en[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? name))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('media reads', () => {
  it('polls an admitted active task and stops when the resource is released', async () => {
    vi.useFakeTimers()
    const readTask = vi.fn<typeof mediaRequests.readTask>().mockResolvedValue({ kind: 'success', value: { id: TASK, state: 'remote_running', assets: [] } })
    const provider = createMediaReads({ readTask, readSettings: vi.fn() })
    const controller = new AbortController()
    const { signal } = controller
    const stream = provider.task.open(mediaTaskAddress(WORKSPACE, TASK), { signal })[Symbol.asyncIterator]()
    try {
      expect(await stream.next()).toMatchObject({ value: { ok: true, value: { kind: 'checking' } } })
      expect(await stream.next()).toMatchObject({ value: { ok: true, value: { data: { state: 'remote_running' } } } })
      const next = stream.next()
      await vi.advanceTimersByTimeAsync(2500)
      expect(await next).toMatchObject({ value: { ok: true, value: { kind: 'checking' } } })
      await stream.next()
      const released = stream.next()
      expect(readTask.mock.calls).toEqual([[WORKSPACE, TASK, signal], [WORKSPACE, TASK, signal]])
      controller.abort()
      expect(await released).toMatchObject({ done: true })
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      controller.abort()
      await stream.return?.()
    }
  })

  it('does not start a read after release during the checking frame', async () => {
    const readTask = vi.fn<typeof mediaRequests.readTask>()
    const provider = createMediaReads({ readTask, readSettings: vi.fn() })
    const controller = new AbortController()
    const stream = provider.task.open(mediaTaskAddress(WORKSPACE, TASK), { signal: controller.signal })[Symbol.asyncIterator]()
    try {
      expect(await stream.next()).toMatchObject({ value: { ok: true, value: { kind: 'checking' } } })
      controller.abort()
      expect(await stream.next()).toMatchObject({ done: true })
      expect(readTask).not.toHaveBeenCalled()
    } finally {
      controller.abort()
      await stream.return?.()
    }
  })

  it('refreshes a failed roster only on demand', async () => {
    const readSettings = vi.fn<typeof mediaRequests.readSettings>()
      .mockResolvedValueOnce({ kind: 'unavailable' })
      .mockResolvedValueOnce({ kind: 'success', value: { models: [], defaults: {}, connections: [], writable: true, revision: '0'.repeat(64) } })
    const provider = createMediaReads({ readTask: vi.fn(), readSettings })
    const controller = new AbortController()
    const address = mediaSettingsAddress
    const stream = provider.settings.open(address, { signal: controller.signal })[Symbol.asyncIterator]()
    try {
      await stream.next()
      expect(await stream.next()).toMatchObject({ value: { ok: false, error: { code: 'media/unavailable' } } })
      expect(readSettings).toHaveBeenCalledTimes(1)
      provider.refresh(address)
      await stream.next()
      expect(await stream.next()).toMatchObject({ value: { ok: true, value: { data: { models: [] } } } })
    } finally {
      controller.abort()
      await stream.return?.()
    }
  })

  it('rejects a response for another task and confines asset coordinates to the host query', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ id: ASSET, state: 'succeeded', assets: [] }))
    vi.stubGlobal('fetch', fetch)
    const signal = new AbortController().signal
    expect(await mediaRequests.readTask(WORKSPACE, TASK, signal)).toEqual({ kind: 'unavailable' })
    expect(fetch).toHaveBeenCalledWith(`api/media.task?workspaceId=${WORKSPACE}&taskId=${TASK}`,
      { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal })
  })
})

function useDisclosure() {
  const [expanded, setExpanded] = useState(false)
  return { expanded, toggle: () => { setExpanded(value => !value) } }
}

describe('media views', () => {
  it('shows a saved status until disclosure and mounts only the authorized result preview', () => {
    type Props = Parameters<typeof MediaToolRow>[0]
    const useResource = vi.fn(address => address === '' ? { status: 'none' } : { status: 'live', value: { kind: 'ready', data: {
      id: TASK, state: 'succeeded', assets: [{ id: ASSET, mime: 'image/png', size: 12 }],
    } } })
    const sessionId = 'media-chat' as Props['sessionId']
    const timestamp = '2026-01-01T00:00:00.000Z'
    const useWorkspaces: Props['useWorkspaces'] = select => select({
      items: [
        { workspaceId: 'other-workspace' as WorkspaceId, defaultEnvironmentId: 'other-env' as EnvironmentId,
          path: '/other', title: 'Other', sessionIds: [], createdAt: timestamp, updatedAt: timestamp },
        { workspaceId: WORKSPACE, defaultEnvironmentId: 'chat-env' as EnvironmentId,
          path: '/chat', title: 'Chat', sessionIds: [sessionId], createdAt: timestamp, updatedAt: timestamp },
      ],
      archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
    })
    const props = {
      phase: 'result', toolName: 'get_media_task', useDisclosure, t, useResource, recoverTask: vi.fn(),
      sessionId, useWorkspaces,
      block: { isError: false, meta: { taskId: TASK, state: 'queued', assets: [] },
        call: { argsRaw: '{"task_id":"invented","workspace_id":"other-workspace"}' }, content: [] },
    } as Props
    render(<MediaToolRow {...props} />)
    expect(screen.getByText('Last known status: Queued')).toBeTruthy()
    expect(useResource).not.toHaveBeenCalledWith(mediaTaskAddress(WORKSPACE, TASK))
    fireEvent.click(screen.getByRole('button', { name: /check media task/i }))
    expect(useResource).toHaveBeenLastCalledWith(mediaTaskAddress(WORKSPACE, TASK))
    expect(screen.getByRole('img').getAttribute('src')).toBe(`api/media.asset?workspaceId=${WORKSPACE}&assetId=${ASSET}`)
    expect(screen.getByRole('link', { name: 'Download output 1' }).getAttribute('href')).toBe(`api/media.asset?workspaceId=${WORKSPACE}&assetId=${ASSET}&download=1`)
    expect(props.recoverTask).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /check media task/i }))
    expect(screen.queryByRole('img')).toBeNull()
    expect(useResource).toHaveBeenLastCalledWith('')
  })

  it('configures media for a profile with no open Workspace', async () => {
    type Props = Parameters<typeof MediaModels>[0]
    const revision = '0'.repeat(64)
    const useResource = vi.fn(() => ({ status: 'live', value: { kind: 'ready', data: {
      revision, connections: [], models: [], defaults: {}, writable: true,
    } } }))
    const refresh = vi.fn()
    const saveSettings = vi.fn<Props['saveSettings']>().mockResolvedValue({ kind: 'success' })
    render(<MediaModels {...{ useResource, saveSettings, allowEditing: true, refresh, t } as Props} />)
    expect(screen.getByRole('heading', { name: 'Media generation models' })).toBeTruthy()
    expect(screen.getByText('No media models are configured.')).toBeTruthy()
    expect(useResource).toHaveBeenCalledWith(mediaSettingsAddress)
    fireEvent.click(screen.getByRole('button', { name: 'Edit media settings' }))
    fireEvent.click(screen.getByRole('button', { name: 'Add connection' }))
    fireEvent.change(screen.getByLabelText('Connection ID'), { target: { value: 'studio' } })
    fireEvent.change(screen.getByLabelText('Provider origin'), { target: { value: 'https://media.example' } })
    const password = screen.getByLabelText('API key')
    expect(password.getAttribute('type')).toBe('password')
    fireEvent.change(password, { target: { value: 'example-key' } })
    fireEvent.click(screen.getByText('Connection options'))
    fireEvent.change(screen.getByLabelText(/allowed download origins/i), { target: { value: 'https://files.example' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add model' }))
    fireEvent.change(screen.getByLabelText('Configuration ID'), { target: { value: 'studio-video' } })
    fireEvent.change(screen.getByLabelText('Provider model ID'), { target: { value: 'remote-video' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Text to video' }))
    fireEvent.click(screen.getByText('Model options'))
    fireEvent.change(screen.getByLabelText('Duration (seconds)'), { target: { value: '5, bad' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save media settings' }))
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(saveSettings).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Duration (seconds)'), { target: { value: '5, 10' } })
    const defaultSelect = screen.getByRole('combobox', { name: 'Text to video' })
    const option = screen.getByRole('option', { name: 'studio-video' })
    fireEvent.change(defaultSelect, { target: { value: option.getAttribute('value') } })
    fireEvent.click(screen.getByRole('button', { name: 'Save media settings' }))
    await waitFor(() => { expect(screen.getByText('Media settings saved.')).toBeTruthy() })
    expect(saveSettings).toHaveBeenCalledExactlyOnceWith({
      revision, connections: [{ id: 'studio', baseUrl: 'https://media.example', apiKey: 'example-key', downloadOrigins: ['https://files.example'], remoteCancellation: false }],
      models: [{ id: 'studio-video', connectionId: 'studio', model: 'remote-video', operations: ['video.generate'], sizes: [], formats: [], seconds: [5, 10], ratios: [], resolutions: [] }],
      defaults: { 'video.generate': 'studio-video' },
    })
    expect(refresh).toHaveBeenCalledExactlyOnceWith(mediaSettingsAddress)
  })
})
