import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { expect, it, onTestFinished, vi } from 'vitest'
import { CanvasRuntime } from '../src/canvas-runtime.ts'
import { MediaError } from '../src/errors.ts'
import type { MediaAssetId, MediaScope, MediaTask, MediaTaskId } from '../src/types.ts'
import * as Web from '../src/web.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'test-media-http-guest': { readonly kind: 'test-media-http-guest' }
  }
}

const origin = 'http://127.0.0.1:3080'
const host = '127.0.0.1:3080'
const taskId = brandString<MediaTaskId>('task-1')
const assetId = brandString<MediaAssetId>('asset-1')
const bytes = Uint8Array.from({ length: 160_000 }, (_, i) => i % 256)
const asset = { id: assetId, mime: 'video/mp4', size: bytes.byteLength }
const task: MediaTask = { id: taskId, operation: 'video.generate', state: 'succeeded', updatedAt: 1, assets: [asset] }
const scope: MediaScope = { actorId: 'owner', workspaceId: 'studio' }
const taskPath = '/api/media.task?workspaceId=studio&taskId=task-1'
const assetPath = '/api/media.asset?workspaceId=studio&assetId=asset-1'
const submitPath = '/api/media.submit?workspaceId=studio'
const cancelPath = '/api/media.cancel?workspaceId=studio&taskId=task-1'
const retryPath = '/api/media.retryFetch?workspaceId=studio&taskId=task-1'
const modelsPath = '/api/media.models?workspaceId=studio'
const jsonHeaders = { host, origin, 'content-type': 'application/json' }
const generation = { operation: 'video.generate', prompt: 'A seaside house', options: { seconds: 5 } } as const
const body = JSON.stringify({ operationId: 'once', request: generation })

async function mounted(enableCanvas = false) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(Connection)
  const auth = ctx['connection.authentication']
  const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const guest = ctx.connection.createPeer({ principal: { kind: 'test-media-http-guest' } })
  auth.register({ authenticate: (request) => {
    if (!(request.headers instanceof Headers)) return undefined
    const cookie = request.headers.get('cookie')
    if (cookie === 'fixture=owner') return owner
    if (cookie === 'fixture=guest') return guest
    return undefined
  } })

  function assertStudio(input: MediaScope): void {
    if (input.workspaceId !== scope.workspaceId || input.actorId !== scope.actorId) {
      throw new MediaError('MEDIA_NOT_FOUND', '/private/database')
    }
  }
  const read = vi.fn((offset: number, length: number) => bytes.slice(offset, offset + length))
  const openAsset = vi.fn<Context['mediaGeneration']['openAsset']>((input, id) => {
    assertStudio(input)
    if (id !== assetId) throw new MediaError('MEDIA_NOT_FOUND', 'private storage locator')
    return { ...asset, read }
  })
  const getTask = vi.fn<Context['mediaGeneration']['getTask']>((input, id) => {
    assertStudio(input)
    if (id !== taskId) throw new MediaError('MEDIA_NOT_FOUND', 'private provider locator')
    return task
  })
  const models = { models: [], defaults: {} }
  const listModels = vi.fn<Context['mediaGeneration']['listModels']>((input) => { assertStudio(input); return models })
  const resolve = vi.fn<Context['mediaGeneration']['resolve']>((input, request) => {
    assertStudio(input)
    return { ...request, model: 'remote-model', connectionId: 'private', connectionVersion: '1', options: request.options ?? {} }
  })
  const submit = vi.fn<Context['mediaGeneration']['submit']>(() => task)
  const cancel = vi.fn<Context['mediaGeneration']['cancel']>((input, id) => { getTask(input, id); return 'settled' })
  const retryFetch = vi.fn<Context['mediaGeneration']['retryFetch']>((input, id) => getTask(input, id))
  const directory = enableCanvas ? mkdtempSync(join(tmpdir(), 'dsh-media-web-')) : undefined
  let canvas = directory ? new CanvasRuntime(directory, { resolve, submit, getTask, cancel, openAsset }, {
    checkScope: assertStudio,
    pollIntervalMs: 1,
    onFailure: (error) => { throw error },
  }) : undefined
  function disableCanvas(): void {
    canvas?.close()
    canvas = undefined
  }
  if (directory) {
    onTestFinished(() => {
      try { disableCanvas() } finally { rmSync(directory, { recursive: true, force: true }) }
    })
  }
  ctx.provide('mediaGeneration', {
    listModels, getTask, openAsset, resolve, submit, cancel, retryFetch,
    get canvas() { return canvas },
  })
  const fiber = await ctx.plugin(Web)
  const shared = ctx.connection.createSharedFetchHandler('/api')
  function dispatch(path: string, init?: RequestInit): Promise<Response> {
    return shared.fetch(new Request(new URL(path, origin), init), owner)
  }
  return { ctx, fiber, shared, dispatch, read, openAsset, getTask, listModels, models, resolve, submit, cancel, retryFetch, disableCanvas }
}

it('keeps canvas routes gated and deduplicates a previously accepted run', async () => {
  const { dispatch, disableCanvas, submit } = await mounted(true)
  const graphUrl = '/api/media.canvasGraph?workspaceId=studio'
  const post = (path: string, value: object): Promise<Response> => dispatch(path, {
    method: 'POST', headers: jsonHeaders, body: JSON.stringify(value),
  })
  const graph = {
    nodes: [{ id: 'prompt', kind: 'prompt', text: 'Waves' }, { id: 'video', kind: 'video.generate' }],
    edges: [{ from: { nodeId: 'prompt', port: 'text' }, to: { nodeId: 'video', port: 'prompt' } }],
  }
  expect(await (await dispatch(graphUrl)).json()).toEqual({ revision: 0, nodes: [], edges: [] })
  expect((await post(graphUrl, { expectedRevision: 0, graph: { nodes: [], edges: graph.edges } })).status).toBe(400)
  expect(await (await post(graphUrl, { expectedRevision: 0, graph })).json()).toEqual({ revision: 1, ...graph })
  expect((await post(graphUrl, { expectedRevision: 0, graph })).status).toBe(409)
  const runId = 'c0daca4b-c714-47ed-833b-f8581a40b9a2'
  const runUrl = `/api/media.canvasRun?workspaceId=studio&runId=${runId}`
  const startUrl = '/api/media.canvasStart?workspaceId=studio'
  const start = { expectedRevision: 1, runId }
  expect((await post(startUrl, { expectedRevision: 1 })).status).toBe(400)
  expect(await (await post(startUrl, start)).json()).toMatchObject({ id: runId, revision: 1 })
  expect(await (await post(startUrl, start)).json()).toMatchObject({ id: runId, revision: 1 })
  expect((await post(startUrl, { ...start, targetNodeId: 'prompt' })).status).toBe(409)
  expect(await (await dispatch('/api/media.canvasRuns?workspaceId=studio')).json()).toEqual([expect.objectContaining({ id: runId })])
  expect((await dispatch(runUrl.replace('studio', 'other'))).status).toBe(404)
  await vi.waitFor(async () => {
    expect(await (await dispatch(runUrl)).json()).toMatchObject({ state: 'succeeded' })
  })
  expect(submit).toHaveBeenCalledTimes(1)
  expect(await (await post(runUrl.replace('canvasRun', 'canvasStop'), {})).json()).toMatchObject({ state: 'succeeded' })
  disableCanvas()
  expect((await dispatch(graphUrl)).status).toBe(404)
  expect((await post(startUrl, start)).status).toBe(404)
  expect(submit).toHaveBeenCalledTimes(1)
})

it('requires an admitted owner and removes all endpoints with their plugin', async () => {
  const { ctx, fiber, shared, getTask, openAsset, submit, dispatch } = await mounted()
  expect(ctx.connection.admit({ headers: new Headers({ host }) })).toEqual({ rejection: 401 })
  for (const [path, init] of [[taskPath], [assetPath], [submitPath, { method: 'POST', headers: jsonHeaders, body }]] as const) {
    const headers = new Headers(init?.headers)
    headers.set('host', host)
    headers.set('cookie', 'fixture=guest')
    const request = new Request(new URL(path, origin), { ...init, headers })
    const guest = ctx.connection.admit({ headers })
    if ('rejection' in guest) throw new Error('test guest not admitted')
    expect((await shared.fetch(request, guest.peer)).status).toBe(403)
  }
  expect(getTask).not.toHaveBeenCalled()
  expect(openAsset).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
  expect((await dispatch(taskPath)).status).toBe(200)
  await fiber.dispose()
  for (const path of [taskPath, assetPath, modelsPath]) expect((await dispatch(path)).status).toBe(404)
  for (const path of [submitPath, cancelPath, retryPath]) {
    expect((await dispatch(path, { method: 'POST', headers: jsonHeaders, body })).status).toBe(404)
  }
})

it('uses Workspace and object selectors for authorized reads and returns only public views', async () => {
  const { dispatch, getTask, listModels, models, read } = await mounted()
  const response = await dispatch(taskPath)
  expect(await response.json()).toEqual(task)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(getTask).toHaveBeenCalledExactlyOnceWith(scope, taskId)
  expect(await (await dispatch(modelsPath + '&operation=video.generate')).json()).toEqual(models)
  expect(listModels).toHaveBeenCalledExactlyOnceWith(scope, 'video.generate')
  for (const path of [taskPath, modelsPath, assetPath, assetPath.replace('asset-1', 'missing')]) {
    const missing = await dispatch(path.replace('studio', 'other'), { headers: { range: 'bytes=999999-' } })
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ error: 'MEDIA_NOT_FOUND' })
    expect(missing.headers.has('content-range')).toBe(false)
  }
  const head = await dispatch(assetPath.replace('asset-1', 'missing'), { method: 'HEAD' })
  expect(head.status).toBe(404)
  expect(head.body).toBeNull()
  expect(read).not.toHaveBeenCalled()
  for (const path of [taskPath + '&workspaceId=studio', taskPath + '&actorId=owner', taskPath.replace('task-1', '%00'), modelsPath + '&operation=unknown']) {
    expect((await dispatch(path)).status).toBe(400)
  }
})

it('serves HEAD metadata without reading bytes and streams the complete download on demand', async () => {
  const { dispatch, read, openAsset } = await mounted()
  const meta = await dispatch(assetPath, { method: 'HEAD', headers: { range: 'bytes=100-200' } })
  expect(meta.status).toBe(200)
  expect(meta.body).toBeNull()
  expect(meta.headers.get('content-type')).toBe('video/mp4')
  expect(meta.headers.get('content-length')).toBe(String(bytes.byteLength))
  expect(meta.headers.get('content-range')).toBeNull()
  expect(meta.headers.get('content-disposition')).toBe('inline; filename="media.mp4"')
  expect(meta.headers.get('accept-ranges')).toBe('bytes')
  expect(meta.headers.get('cross-origin-resource-policy')).toBe('same-origin')
  expect(openAsset).toHaveBeenCalledExactlyOnceWith(scope, assetId)

  const response = await dispatch(assetPath + '&download=1', { headers: { range: 'bytes=100-', 'if-range': '"old"' } })
  expect(response.status).toBe(200)
  expect(response.headers.get('content-disposition')).toBe('attachment; filename="media.mp4"')
  expect(read).not.toHaveBeenCalled()
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
  expect(read.mock.calls).toEqual([[0, 65_536], [65_536, 65_536], [131_072, 28_928]])
})

it.each([
  ['bytes=9-70000', 9, 70_001], ['bytes=159990-', 159_990, 160_000], ['Bytes=-11', 159_989, 160_000],
  ['bytes=159999-99999999999999999999999', 159_999, 160_000], ['bytes=-9999999999999999999999', 0, 160_000],
])('serves one bounded byte range: %s', async (range, start, end) => {
  const { dispatch, read } = await mounted()
  const response = await dispatch(assetPath, { headers: { range } })
  expect(response.status).toBe(206)
  expect(response.headers.get('content-range')).toBe(`bytes ${start}-${end - 1}/${bytes.byteLength}`)
  expect(response.headers.get('content-length')).toBe(String(end - start))
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes.slice(start, end))
  expect(read.mock.calls.every(([, length]) => length <= 65_536)).toBe(true)
  expect(read.mock.calls[0]?.[0]).toBe(start)
})

it('rejects invalid and multiple ranges without opening asset bytes', async () => {
  const { dispatch, read, openAsset } = await mounted()
  for (const range of ['items=1-2', 'bytes=0-1,2-3', 'bytes=24-6', 'bytes=160000-', 'bytes=-0', 'bytes=-']) {
    const response = await dispatch(assetPath, { headers: { range } })
    expect(response.status).toBe(416)
    expect(response.headers.get('content-range')).toBe(`bytes */${bytes.byteLength}`)
    expect(response.body).toBeNull()
  }
  openAsset.mockReturnValueOnce({ ...asset, size: 0, read })
  expect((await dispatch(assetPath, { headers: { range: 'bytes=0-' } })).status).toBe(416)
  expect(read).not.toHaveBeenCalled()
})

it('stops asset reads after disconnect and rejects unsafe types and incomplete segments', async () => {
  const { dispatch, read, openAsset } = await mounted()
  const controller = new AbortController()
  const response = await dispatch(assetPath, { signal: controller.signal })
  const reader = response.body!.getReader()
  expect(await reader.read()).toEqual({ done: false, value: bytes.slice(0, 65_536) })
  controller.abort()
  expect(await reader.read()).toEqual({ done: true, value: undefined })
  expect(read).toHaveBeenCalledOnce()
  openAsset.mockReturnValueOnce({ ...asset, mime: 'image/svg+xml', read })
  const unsafe = await dispatch(assetPath)
  expect(unsafe.status).toBe(500)
  expect(await unsafe.json()).toEqual({ error: 'MEDIA_ASSET_INVALID' })
  const broken = await dispatch(assetPath)
  read.mockReturnValueOnce(new Uint8Array())
  await expect(broken.arrayBuffer()).rejects.toMatchObject({ code: 'MEDIA_ASSET_INVALID' })
})

it('fences mutations by Origin, MIME, size, and JSON schema before reaching the media service', async () => {
  const { ctx, shared, dispatch, resolve, submit, cancel, retryFetch } = await mounted()
  for (const headers of [{ ...jsonHeaders, origin: 'https://other.invalid' }, { ...jsonHeaders, 'sec-fetch-site': 'cross-site' }]) {
    expect(ctx.connection.admit({ headers: new Headers({ ...headers, cookie: 'fixture=owner' }) })).toEqual({ rejection: 403 })
  }
  expect(shared.requestBodyMode({ method: 'POST', url: new URL(submitPath, origin) })).toBe('streaming')
  const cases: { status: number; headers: HeadersInit; body?: BodyInit }[] = [
    { status: 403, headers: { ...jsonHeaders, origin: '' }, body },
    { status: 403, headers: { host, 'content-type': 'application/json' }, body },
    { status: 403, headers: { ...jsonHeaders, origin: 'null' }, body },
    { status: 403, headers: { ...jsonHeaders, origin: 'http://127.0.0.1:3081' }, body },
    { status: 415, headers: { ...jsonHeaders, 'content-type': 'text/plain' }, body },
    { status: 400, headers: jsonHeaders },
    { status: 400, headers: jsonHeaders, body: '{invalid' },
    { status: 400, headers: jsonHeaders, body: new Uint8Array([0xfe]) },
    { status: 400, headers: jsonHeaders, body: JSON.stringify({ operationId: 'once', request: { ...generation, connectionId: 'untrusted' } }) },
    { status: 400, headers: jsonHeaders, body: JSON.stringify({ operationId: 'once', actorId: 'owner', workspaceId: 'other', request: generation }) },
    { status: 413, headers: jsonHeaders, body: 'é'.repeat(131_073) },
  ]
  for (const { status, headers, body: requestBody } of cases) {
    const response = await dispatch(submitPath, { method: 'POST', headers, ...(requestBody === undefined ? {} : { body: requestBody }) })
    expect(response.status).toBe(status)
  }
  for (const path of [cancelPath, retryPath]) {
    expect((await dispatch(path, { method: 'POST', headers: jsonHeaders, body })).status).toBe(400)
  }
  expect(resolve).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
  expect(cancel).not.toHaveBeenCalled()
  expect(retryFetch).not.toHaveBeenCalled()
})

it('resolves submission on the Host and calls only the requested authorized operation', async () => {
  const { dispatch, resolve, submit, cancel, retryFetch, getTask } = await mounted()
  const submitted = await dispatch(submitPath, { method: 'POST', headers: jsonHeaders, body })
  expect(await submitted.json()).toEqual(task)
  expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, generation)
  expect(submit).toHaveBeenCalledExactlyOnceWith(scope, 'once', {
    ...generation, model: 'remote-model', connectionId: 'private', connectionVersion: '1',
  })
  expect((await dispatch(submitPath.replace('studio', 'other'), { method: 'POST', headers: jsonHeaders, body })).status).toBe(404)
  expect(submit).toHaveBeenCalledOnce()
  const opts = { method: 'POST', headers: jsonHeaders, body: '{}' }
  expect(await (await dispatch(cancelPath, opts)).json()).toEqual({ disposition: 'settled' })
  expect(await (await dispatch(retryPath, opts)).json()).toEqual(task)
  expect(cancel).toHaveBeenCalledExactlyOnceWith(scope, taskId)
  expect(retryFetch).toHaveBeenCalledExactlyOnceWith(scope, taskId)
  expect(getTask).toHaveBeenCalledTimes(2)
  retryFetch.mockImplementationOnce(() => { throw new MediaError('MEDIA_CONFLICT', 'private provider error') })
  const unavailable = await dispatch(retryPath, opts)
  expect(unavailable.status).toBe(409)
  expect(await unavailable.json()).toEqual({ error: 'MEDIA_CONFLICT' })
})

it('passes configured model IDs and source assets to Host resolution and refuses aborted writes', async () => {
  const { dispatch, resolve, submit } = await mounted()
  const request = { operation: 'image.edit', modelConfigId: 'Studio image', prompt: 'At night', input: assetId }
  const init = { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ operationId: 'edit', request }) }
  const aborted = await dispatch(submitPath, { ...init, signal: AbortSignal.abort() })
  expect(aborted.status).toBe(400)
  expect(resolve).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
  expect((await dispatch(submitPath, init)).status).toBe(200)
  expect(resolve).toHaveBeenCalledExactlyOnceWith(scope, request)
})

it('reports an unexpected service failure without exposing private error text', async () => {
  const { dispatch, getTask } = await mounted()
  getTask.mockImplementationOnce(() => { throw new Error('/private/storage') })
  const response = await dispatch(taskPath)
  expect(response.status).toBe(500)
  expect(await response.json()).toEqual({ error: 'MEDIA_INTERNAL' })
})
