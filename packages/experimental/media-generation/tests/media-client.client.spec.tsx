// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { createMediaReads, mediaModelsAddress, mediaTaskAddress } from '../src/client/MediaRead.ts'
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
    const provider = createMediaReads({ readTask, readModels: vi.fn() })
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
    const provider = createMediaReads({ readTask, readModels: vi.fn() })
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
    const readModels = vi.fn<typeof mediaRequests.readModels>()
      .mockResolvedValueOnce({ kind: 'unavailable' })
      .mockResolvedValueOnce({ kind: 'success', value: { models: [], defaults: {} } })
    const provider = createMediaReads({ readTask: vi.fn(), readModels })
    const controller = new AbortController()
    const address = mediaModelsAddress(WORKSPACE)
    const stream = provider.models.open(address, { signal: controller.signal })[Symbol.asyncIterator]()
    try {
      await stream.next()
      expect(await stream.next()).toMatchObject({ value: { ok: false, error: { code: 'media/unavailable' } } })
      expect(readModels).toHaveBeenCalledTimes(1)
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
    expect(fetch).toHaveBeenCalledWith(`/api/media.task?workspaceId=${WORKSPACE}&taskId=${TASK}`,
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
        { workspaceId: 'other-workspace' as WorkspaceId, path: '/other', title: 'Other', sessionIds: [], createdAt: timestamp, updatedAt: timestamp },
        { workspaceId: WORKSPACE, path: '/chat', title: 'Chat', sessionIds: [sessionId], createdAt: timestamp, updatedAt: timestamp },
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
    expect(screen.getByRole('img').getAttribute('src')).toBe(`/api/media.asset?workspaceId=${WORKSPACE}&assetId=${ASSET}`)
    expect(screen.getByRole('link', { name: 'Download output 1' }).getAttribute('href')).toBe(`/api/media.asset?workspaceId=${WORKSPACE}&assetId=${ASSET}&download=1`)
    expect(props.recoverTask).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /check media task/i }))
    expect(screen.queryByRole('img')).toBeNull()
    expect(useResource).toHaveBeenLastCalledWith('')
  })

  it('offers no model controls when the active chat has no Workspace', () => {
    type Props = Parameters<typeof MediaModels>[0]
    const useResource = vi.fn()
    render(<MediaModels {...{ useSessions: vi.fn(), useWorkspaces: vi.fn(), useResource, refresh: vi.fn(), t } as Props} />)
    expect(screen.getByRole('heading', { name: 'Media generation models' })).toBeTruthy()
    expect(screen.getByText('Open a workspace chat to see its configured media models.')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    expect(useResource).not.toHaveBeenCalled()
  })
})
