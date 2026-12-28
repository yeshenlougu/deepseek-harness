// @vitest-environment jsdom
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MediaAssetId, MediaTaskId } from '@deepseek-ai/dsh-media-generation/types'
import type { EnvironmentId, WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { parseCanvasGraph } from '../src/canvas-graph.ts'
import { CanvasPage } from '../src/client/canvas/CanvasPage.tsx'
import { GenerationWorkbench } from '../src/client/canvas/GenerationWorkbench.tsx'
import { canvasDictionaries } from '../src/client/canvas/locale.ts'
import { canvasRequests, type CanvasMediaCatalog, type CanvasMediaTask } from '../src/client/canvas/requests.ts'

type Props = Parameters<typeof GenerationWorkbench>[0]
const workspaceId = brandString<WorkspaceId>('workbench test')
const storageKey = `dsh:media-canvas:submission:${workspaceId}`
const t: Props['t'] = (key, params) => {
  const label = canvasDictionaries.en[key as keyof typeof canvasDictionaries.en] ?? key
  return label.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params?.[name]
    return typeof value === 'string' || typeof value === 'number' ? String(value) : name
  })
}
const catalog: CanvasMediaCatalog = {
  models: [{ id: 'studio', model: 'model', operations: ['image.generate', 'video.generate'], sizes: [], formats: [], seconds: [], ratios: [], resolutions: [] }],
  defaults: {},
}
const image: CanvasMediaTask = {
  id: brandString<MediaTaskId>('d90db8fa-9dd4-4f2e-8ec3-b42984b46153'),
  operation: 'image.generate', state: 'succeeded', updatedAt: 1,
  assets: [{ id: brandString<MediaAssetId>('964aeb36-2ae1-4576-845a-a7268f0fb311'), mime: 'image/png', size: 16 }],
}
const video: CanvasMediaTask = {
  id: brandString<MediaTaskId>('a2805b26-9a32-47dd-af89-fff9a803888c'),
  operation: 'video.generate', state: 'succeeded', updatedAt: 2,
  assets: [{ id: brandString<MediaAssetId>('abaa3738-09fc-4b87-85e7-f30ef89b5d81'), mime: 'video/mp4', size: 16 }],
}

function fixture(tasks: CanvasMediaTask[], requests = canvasRequests) {
  const useResource = ((address: string) => ({
    status: 'live', value: address.includes('media-models') ? catalog : tasks, failure: undefined,
  })) as Props['useResource']
  return (mode: Props['mode']) => <GenerationWorkbench mode={mode} workspaceId={workspaceId} scopeId="canvas-test" visible
    useResource={useResource} requests={requests} protectGeneration={vi.fn()} t={t} />
}

function prompt(): HTMLTextAreaElement {
  return within(screen.getByRole('tabpanel')).getByLabelText<HTMLTextAreaElement>('Prompt')
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', { name })
}

afterEach(() => {
  cleanup()
  window.sessionStorage.removeItem(storageKey)
})

it('recovers the same reservation after a lost response and reopening the workbench', async () => {
  const submitMedia = vi.fn<typeof canvasRequests.submitMedia>().mockResolvedValue({ kind: 'unavailable' })
  const readMediaSubmission = vi.fn<typeof canvasRequests.readMediaSubmission>().mockResolvedValueOnce({ kind: 'success', value: undefined })
    .mockResolvedValueOnce({ kind: 'success', value: image })
  const build = fixture([], { ...canvasRequests, submitMedia, readMediaSubmission })
  const first = render(build('image'))
  fireEvent.change(prompt(), { target: { value: 'A sea cabin' } })
  const generate = button('Generate image')
  fireEvent.click(generate)
  fireEvent.click(generate)
  await screen.findByText(/provider may have accepted and charged/i)
  expect(submitMedia).toHaveBeenCalledTimes(1)
  const operationId = submitMedia.mock.calls[0]?.[1]
  first.unmount()

  render(build('image'))
  fireEvent.change(prompt(), { target: { value: 'Another cabin' } })
  expect(button('Generate image').disabled).toBe(true)
  fireEvent.click(button('Check status'))
  await screen.findByText(/generating again may incur another charge/i)
  expect(button('Allow a new request')).toBeTruthy()
  expect(button('Generate image').disabled).toBe(true)
  fireEvent.click(button('Check status'))
  const preview = await screen.findByRole('img', { name: 'Image from Text to image' })
  expect(preview.getAttribute('src')).toContain(`assetId=${image.assets[0]?.id}`)
  expect(readMediaSubmission.mock.calls.map(([scope, id]) => [scope, id])).toEqual([[workspaceId, operationId], [workspaceId, operationId]])
  expect(submitMedia).toHaveBeenCalledTimes(1)
  expect(window.sessionStorage.getItem(storageKey)).toBeNull()
})

it('keeps each draft and shows only its mode’s recent results', () => {
  const build = fixture([video, image])
  const view = render(build('image'))
  fireEvent.change(prompt(), { target: { value: 'A sea cabin' } })
  expect(screen.getByRole('button', { name: /text to image/i })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /text to video/i })).toBeNull()

  view.rerender(build('video'))
  expect(prompt().value).toBe('')
  expect(screen.getByRole('button', { name: /text to video/i })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /text to image/i })).toBeNull()
  expect(screen.getByLabelText('Video from Text to video').tagName).toBe('VIDEO')

  view.rerender(build('image'))
  expect(prompt().value).toBe('A sea cabin')
})

it('reopens the graph with its unsaved draft after switching to generation', () => {
  type PageProps = Parameters<typeof CanvasPage>[0]
  const useWorkspaces: PageProps['useWorkspaces'] = selector => selector({
    items: [{ workspaceId, defaultEnvironmentId: brandString<EnvironmentId>('studio-env'),
      path: '/workspace', title: 'Studio', sessionIds: [], createdAt: '', updatedAt: '' }],
    archivedSessionIds: [], pinnedSessionIds: [], phase: 'ready', state: 'idle', error: null,
  })
  const resource = vi.fn((address: string) => ({
    status: 'live', failure: undefined, value: address.includes('media-models') ? catalog : address.includes('canvas-graph')
      ? parseCanvasGraph({ revision: 0, nodes: [], edges: [] }) : undefined,
  }))
  render(<CanvasPage useWorkspaces={useWorkspaces} useResource={resource as Props['useResource']} requests={canvasRequests} t={t} />)
  expect(screen.getByRole('tab', { name: 'Pictures' }).getAttribute('aria-selected')).toBe('true')
  expect(resource.mock.calls.some(([address]) => address.includes('canvas-graph'))).toBe(false)
  fireEvent.click(button('Open graph'))
  fireEvent.click(button('Prompt'))
  fireEvent.change(screen.getByLabelText('Prompt text'), { target: { value: 'Preserve the graph draft' } })
  expect(screen.getByLabelText<HTMLSelectElement>('Workspace').disabled).toBe(true)
  fireEvent.click(button('Back to generation'))
  fireEvent.click(screen.getByRole('tab', { name: 'Videos' }))
  fireEvent.click(button('Open graph'))
  expect(screen.getByLabelText<HTMLTextAreaElement>('Prompt text').value).toBe('Preserve the graph draft')
  expect(button('Save graph').disabled).toBe(false)
})
