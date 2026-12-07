import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import { MediaError, type MediaAssetId, type MediaScope, type MediaTask, type MediaTaskId } from '@deepseek-ai/dsh-media-generation'
import { storedSpecSchema } from '@deepseek-ai/dsh-media-generation/src/schema.ts'
import * as MediaWeb from '@deepseek-ai/dsh-media-generation/web'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as Canvas from '../src/index.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'test-canvas-http-guest': { readonly kind: 'test-canvas-http-guest' }
  }
}

const host = '127.0.0.1:3080'
const origin = `http://${host}`
const jsonHeaders = { host, origin, 'content-type': 'application/json' }
const graphUrl = '/api/media.canvasGraph?workspaceId=studio'
const modelsUrl = '/api/media.models?workspaceId=studio'
const startUrl = '/api/media.canvasStart?workspaceId=studio'
const runId = 'c0daca4b-c714-47ed-833b-f8581a40b9a2'
const runUrl = `/api/media.canvasRun?workspaceId=studio&runId=${runId}`
const graph = {
  nodes: [{ id: 'prompt', kind: 'prompt', text: 'Waves' }, { id: 'video', kind: 'video.generate' }],
  edges: [{ from: { nodeId: 'prompt', port: 'text' }, to: { nodeId: 'video', port: 'prompt' } }],
}

async function fixture() {
  const ctx = new Context()
  const directory = mkdtempSync(join(tmpdir(), 'dsh-canvas-web-'))
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { rmSync(directory, { recursive: true, force: true }) }
  })
  await ctx.plugin(Connection)
  const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const guest = ctx.connection.createPeer({ principal: { kind: 'test-canvas-http-guest' } })
  const checkScope = vi.fn(({ actorId, workspaceId }: MediaScope) => {
    if (actorId !== 'owner' || workspaceId !== 'studio') throw new MediaError('MEDIA_NOT_FOUND', 'Unknown Workspace')
  })
  const task: MediaTask = {
    id: brandString<MediaTaskId>('video'), operation: 'video.generate', state: 'succeeded', updatedAt: 1,
    assets: [{ id: brandString<MediaAssetId>('asset'), mime: 'video/mp4', size: 1 }],
  }
  const submit = vi.fn(() => task)
  const resolve: Context['mediaGeneration']['resolve'] = (_scope, request) => ({
    ...request, model: 'remote-model', connectionId: 'provider', connectionVersion: '1', options: request.options ?? {},
  })
  ctx.provide('mediaGeneration', {
    storageDirectory: directory,
    decodeSpec: (value: unknown) => storedSpecSchema.parse(value),
    checkScope,
    resolve,
    submit,
    getTask: () => task,
    listModels: () => ({ models: [], defaults: {} }),
  })
  await ctx.plugin(MediaWeb)
  const shared = ctx.connection.createSharedFetchHandler('/api')
  const request = (input: Request, peer = owner): Promise<Response> => shared.fetch(input, peer)
  const dispatch = (path: string, init?: RequestInit, peer = owner): Promise<Response> =>
    request(new Request(new URL(path, origin), init), peer)
  const post = (path: string, value: object, headers = jsonHeaders, peer = owner): Promise<Response> =>
    dispatch(path, { method: 'POST', headers, body: JSON.stringify(value) }, peer)
  return { enableCanvas: () => ctx.plugin(Canvas, { pollIntervalMs: 1 }), request, dispatch, post, guest, submit, checkScope }
}

it('registers Canvas independently, deduplicates an accepted run, and reopens its saved data', async () => {
  const { enableCanvas, dispatch, post, submit } = await fixture()
  expect((await dispatch(graphUrl)).status).toBe(404)
  expect((await dispatch(modelsUrl)).status).toBe(200)

  const canvas = await enableCanvas()
  expect(await (await dispatch(graphUrl)).json()).toEqual({ revision: 0, nodes: [], edges: [] })
  expect((await post(graphUrl, { expectedRevision: 0, graph: { nodes: [], edges: graph.edges } })).status).toBe(400)
  expect(await (await post(graphUrl, { expectedRevision: 0, graph })).json()).toEqual({ revision: 1, ...graph })
  expect((await post(graphUrl, { expectedRevision: 0, graph })).status).toBe(409)
  expect((await post(startUrl, { expectedRevision: 1 })).status).toBe(400)
  const start = { expectedRevision: 1, runId }
  expect(await (await post(startUrl, start)).json()).toMatchObject({ id: runId, revision: 1 })
  expect(await (await post(startUrl, start)).json()).toMatchObject({ id: runId, revision: 1 })
  expect((await post(startUrl, { ...start, targetNodeId: 'prompt' })).status).toBe(409)
  expect(await (await dispatch('/api/media.canvasRuns?workspaceId=studio')).json()).toEqual([expect.objectContaining({ id: runId })])
  expect((await dispatch(runUrl.replace('studio', 'other'))).status).toBe(404)
  await vi.waitFor(async () => {
    expect(await (await dispatch(runUrl)).json()).toMatchObject({ state: 'succeeded' })
  })
  expect(await (await post(runUrl.replace('canvasRun', 'canvasStop'), {})).json()).toMatchObject({ state: 'succeeded' })
  await canvas.dispose()

  expect((await dispatch(graphUrl)).status).toBe(404)
  expect((await post(startUrl, start)).status).toBe(404)
  expect((await dispatch(modelsUrl)).status).toBe(200)
  await enableCanvas()
  expect(await (await dispatch(graphUrl)).json()).toEqual({ revision: 1, ...graph })
  expect(await (await dispatch(runUrl)).json()).toMatchObject({ id: runId, state: 'succeeded' })
  expect(submit).toHaveBeenCalledTimes(1)
})

it('applies the owner and mutation guards and rejects writes still reading their body at unload', async () => {
  const { enableCanvas, request, dispatch, post, guest, checkScope } = await fixture()
  const canvas = await enableCanvas()
  const payload = { expectedRevision: 0, graph }
  expect((await dispatch(graphUrl, undefined, guest)).status).toBe(403)
  expect((await post(graphUrl, payload, jsonHeaders, guest)).status).toBe(403)
  expect((await post(graphUrl, payload, { ...jsonHeaders, origin: 'http://other.invalid' })).status).toBe(403)
  expect(checkScope).not.toHaveBeenCalled()

  const reading = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const incoming = new Request(new URL(graphUrl, origin), {
    method: 'POST', headers: jsonHeaders, ...{ duplex: 'half' },
    body: new ReadableStream({ async pull(controller) {
      reading.resolve(undefined)
      await release.promise
      controller.enqueue(new TextEncoder().encode(JSON.stringify(payload)))
      controller.close()
    } }, { highWaterMark: 0 }),
  })
  // With zero buffering the stream pulls only when the guarded route starts reading.
  const admitted = request(incoming)
  try {
    await reading.promise
    await canvas.dispose()
  } finally {
    release.resolve(undefined)
  }
  expect((await admitted).status).toBe(404)
  expect(checkScope).not.toHaveBeenCalled()
  await enableCanvas()
  expect(await (await dispatch(graphUrl)).json()).toEqual({ revision: 0, nodes: [], edges: [] })
})
