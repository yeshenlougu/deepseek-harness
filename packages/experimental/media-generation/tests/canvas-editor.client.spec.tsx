// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { parseCanvasGraph } from '../src/canvas-graph.ts'
import { CanvasEditor } from '../src/client/canvas/CanvasPage.tsx'
import { canvasDictionaries } from '../src/client/canvas/locale.ts'
import { canvasRequests } from '../src/client/canvas/requests.ts'

const WORKSPACE = 'workspace 1' as WorkspaceId
const ASSET = 'd90db8fa-9dd4-4f2e-8ec3-b42984b46153'
const RUN = '091c5ed1-d22c-40e4-a177-36c7d8c30eab'
const empty = parseCanvasGraph({ revision: 0, nodes: [], edges: [] })
const saved = parseCanvasGraph({
  revision: 1,
  nodes: [{ id: 'prompt', kind: 'prompt', text: 'Seaside' }, { id: 'video', kind: 'video.generate' }, { id: 'preview', kind: 'preview' }],
  edges: [{ from: { nodeId: 'prompt', port: 'text' }, to: { nodeId: 'video', port: 'prompt' } },
    { from: { nodeId: 'video', port: 'video' }, to: { nodeId: 'preview', port: 'media' } }],
})

type Props = Parameters<typeof CanvasEditor>[0]
const translations: Readonly<Record<string, string>> = canvasDictionaries.en
const t: Props['t'] = (key, params) =>
  (translations[key] ?? key).replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params?.[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : name
  })

function view(initial = empty, api: Partial<typeof canvasRequests> = {}, inspect?: Props['useResource']): void {
  const useResource = inspect ?? (vi.fn((address: string) => ({
    status: 'live', value: address.includes('history') ? [] : undefined, failure: undefined,
  })) as Props['useResource'])
  render(<CanvasEditor t={t} initial={initial} workspaceId={WORKSPACE} requests={{ ...canvasRequests, ...api }}
    useResource={useResource} protectWorkspace={vi.fn()} />)
}

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })

function click(name: string | RegExp): void { fireEvent.click(button(name)) }

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('canvas editor', () => {
  it('edits and persists a typed graph from the visible controls', async () => {
    const saveGraph = vi.fn<typeof canvasRequests.saveGraph>().mockImplementation(async (_workspace, graph) => ({ kind: 'success', value: { ...graph, revision: 1 } }))
    const startRun = vi.fn<typeof canvasRequests.startRun>()
    view(empty, { saveGraph, startRun })
    click('Prompt')
    fireEvent.change(screen.getByLabelText('Prompt text'), { target: { value: 'A sea cabin' } })
    click('Text to image')
    click('Preview')
    click('Prompt 1: Output (Text)')
    expect(button('Preview 3: Media input (Image or video)').disabled).toBe(true)
    click('Text to image 2: Prompt input (Text)')
    click('Text to image 2: Output (Image)')
    click('Preview 3: Media input (Image or video)')
    click('Undo')
    click('Redo')
    fireEvent.keyDown(button('Prompt 1'), { key: 'ArrowRight' })
    click('Zoom in')
    expect(screen.getByText('115%')).toBeTruthy()
    expect(button('Run all').disabled).toBe(true)
    click('Save graph')
    await waitFor(() => { expect(button('Run all').disabled).toBe(false) })
    const [workspaceId, graph] = saveGraph.mock.calls[0]!
    expect(workspaceId).toBe(WORKSPACE)
    expect(graph.nodes[0]).toMatchObject({ kind: 'prompt', text: 'A sea cabin', position: { x: 44 } })
    expect(graph.edges.map(edge => [edge.from.port, edge.to.port])).toEqual([['text', 'prompt'], ['image', 'media']])
    expect(startRun).not.toHaveBeenCalled()
  })

  it('keeps local edits when another writer saves a new revision', async () => {
    const saveGraph = vi.fn<typeof canvasRequests.saveGraph>().mockResolvedValue({ kind: 'conflict' })
    const readGraph = vi.fn<typeof canvasRequests.readGraph>().mockResolvedValue({ kind: 'success', value: saved })
    view(empty, { saveGraph, readGraph })
    click('Prompt')
    fireEvent.change(screen.getByLabelText('Prompt text'), { target: { value: 'Keep this edit' } })
    click('Save graph')
    await screen.findByRole('alert')
    expect(screen.getByLabelText<HTMLTextAreaElement>('Prompt text').value).toBe('Keep this edit')
    click('Review saved revision')
    expect(await screen.findByText('Saved revision: 1')).toBeTruthy()
    click('Load saved graph and discard edits')
    expect(button('Text to video 2')).toBeTruthy()
    expect(screen.queryByText('Unsaved edits')).toBeNull()
  })

  it('keeps the same run ID after an uncertain submission, and stops the returned run', async () => {
    const startRun = vi.fn<typeof canvasRequests.startRun>()
      .mockResolvedValueOnce({ kind: 'unavailable' })
      .mockImplementation(async (_workspace, revision, targetNodeId, id) => ({ kind: 'success', value: {
        id, revision, targetNodeId, state: 'running', graph: saved, nodes: [], createdAt: 0,
      } }))
    const stopRun = vi.fn<typeof canvasRequests.stopRun>().mockImplementation(async (_workspace, id) => ({ kind: 'success', value: {
      id, revision: saved.revision, state: 'stopped', graph: saved, nodes: [], createdAt: 0,
    } }))
    view(saved, { startRun, stopRun })
    click('Text to video 2')
    click('Run selected')
    expect(screen.getByText('Run 2 nodes, including 1 generation steps that may incur charges?')).toBeTruthy()
    expect(startRun).not.toHaveBeenCalled()
    click('Start run')
    expect(await screen.findByText(/could not confirm whether this run started/i)).toBeTruthy()
    click('Try again')
    await screen.findByRole('button', { name: 'Stop run' })
    const [first, second] = startRun.mock.calls
    expect(first?.slice(0, 4)).toEqual([WORKSPACE, 1, 'video', expect.stringMatching(/^[a-f\d-]{36}$/u)])
    expect(second?.slice(0, 4)).toEqual(first?.slice(0, 4))
    click('Stop run')
    await screen.findByText('Stopped')
    expect(stopRun.mock.calls[0]?.[1]).toBe(first?.[3])
  })

  it('loads outputs from a prior run by workspace after opening the page', () => {
    const inspect = vi.fn((address: string) => address.includes('history')
      ? { status: 'live', failure: undefined, value: [{ id: RUN, revision: 1, createdAt: 0, state: 'succeeded' }] }
      : { status: 'live', failure: undefined, value: {
        id: RUN, graph: saved, revision: 1, createdAt: 0, state: 'succeeded', nodes: [{ nodeId: 'preview', state: 'succeeded', assetId: ASSET }],
      } }) as Props['useResource']
    const startRun = vi.fn<typeof canvasRequests.startRun>()
    view(empty, { startRun }, inspect)
    const preview = screen.getByLabelText('Preview 3 output')
    expect(preview.tagName).toBe('VIDEO')
    expect(preview.getAttribute('src')).toBe(`/api/media.asset?workspaceId=workspace+1&assetId=${ASSET}`)
    expect(screen.getByRole('link', { name: 'Download' }).getAttribute('href')).toContain('download=1')
    expect(startRun).not.toHaveBeenCalled()
  })
})

describe('canvas transport', () => {
  it('writes with an explicit operation ID and rejects a receipt with a different ID', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      id: ASSET, state: 'succeeded', revision: 1, graph: saved, createdAt: 0, nodes: [],
    }))
    vi.stubGlobal('fetch', fetch)
    const { signal } = new AbortController()
    const result = await canvasRequests.startRun(WORKSPACE, 1, undefined, RUN as Parameters<typeof canvasRequests.startRun>[3], signal)
    expect(result).toEqual({ kind: 'unavailable' })
    expect(fetch).toHaveBeenCalledWith('/api/media.canvasStart?workspaceId=workspace+1', expect.objectContaining({
      method: 'POST', credentials: 'same-origin', body: JSON.stringify({ expectedRevision: 1, runId: RUN }),
    }))
  })
})
