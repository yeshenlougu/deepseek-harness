/** Owner-only browser access to the experimental Host media service. */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchMethod } from '@deepseek-ai/dsh-client-connection'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { z } from 'zod'
import { type CanvasNodeId, type CanvasRunId, parseCanvasGraph } from './canvas-plan.ts'
import { MediaError, type MediaErrorCode } from './errors.ts'
import type MediaGeneration from './index.ts'
import { operationSchema, optionsSchema } from './schema.ts'
import type { MediaScope } from './types.ts'

/** Cordis plugin name for the optional Web routes. */
export const name = 'media-generation-web'

/** Connection admits owner Peers; mediaGeneration checks Workspace and object access. */
export const inject = ['connection', 'mediaGeneration']

const RESPONSE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
}
const MAX_JSON_BYTES = 256 * 1024
const ASSET_CHUNK_BYTES = 64 * 1024
const id = z.string().min(1).max(1024).regex(/^[^\s\p{Cc}]+$/u)
const submitBody = z.strictObject({
  operationId: id,
  request: z.strictObject({
    operation: operationSchema,
    modelConfigId: z.string().min(1).optional(),
    prompt: z.string().min(1),
    input: id.optional(),
    options: optionsSchema.optional(),
  }),
})
const emptyBody = z.strictObject({})
const modelsQuery = z.strictObject({ workspaceId: id, operation: operationSchema.optional() })
const workspaceQuery = z.strictObject({ workspaceId: id })
const taskQuery = z.strictObject({ workspaceId: id, taskId: id })
const assetQuery = z.strictObject({ workspaceId: id, assetId: id, download: z.literal('1').optional() })
const canvasRunQuery = z.strictObject({ workspaceId: id, runId: z.uuid() })
const revision = z.int().nonnegative()
const canvasSaveBody = z.strictObject({ expectedRevision: revision, graph: z.strictObject({ nodes: z.unknown(), edges: z.unknown() }) })
const canvasStartBody = z.strictObject({
  expectedRevision: revision,
  targetNodeId: z.string().min(1).max(128).optional(),
  runId: z.uuid(),
})

type Asset = ReturnType<MediaGeneration['openAsset']>
const assetExtensions = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['video/mp4', 'mp4'],
])

const errorStatuses: ReadonlyMap<string, number> = new Map([
  ['MEDIA_BAD_REQUEST', 400],
  ['MEDIA_NOT_FOUND', 404],
  ['MEDIA_CONFLICT', 409],
  ['MEDIA_UNAVAILABLE', 503],
  ['MEDIA_STORAGE_BUSY', 503],
  ['MEDIA_STORAGE_UNAVAILABLE', 503],
  ['MEDIA_PROVIDER_REJECTED', 500],
  ['MEDIA_PROVIDER_FAILED', 500],
  ['MEDIA_SUBMISSION_UNKNOWN', 500],
  ['MEDIA_ASSET_INVALID', 500],
] satisfies ReadonlyArray<readonly [MediaErrorCode, number]>)

function json(value: unknown): Response {
  return Response.json(value, { headers: RESPONSE_HEADERS })
}

function failure(request: Request, status: number, error: string): Response {
  return request.method === 'HEAD'
    ? new Response(null, { status, headers: RESPONSE_HEADERS })
    : Response.json({ error }, { status, headers: RESPONSE_HEADERS })
}

function query<T>(request: Request, schema: z.ZodType<T>): T {
  const params = new URL(request.url).searchParams
  const values = Object.fromEntries(params)
  const parsed = schema.safeParse(values)
  if (!parsed.success || Object.keys(values).length !== params.size) {
    throw new MediaError('MEDIA_BAD_REQUEST', 'Invalid media query')
  }
  return parsed.data
}

function ownerScope(workspaceId: string): MediaScope {
  return { actorId: 'owner', workspaceId }
}

function writeOriginMatches(request: Request): boolean {
  // Connection supplies a synthetic request URL; the vetted Host header names the origin.
  const origin = request.headers.get('origin')
  const host = request.headers.get('host')
  if (origin === null || host === null) return false
  const originUrl = URL.parse(origin)
  return originUrl !== null && originUrl.origin === origin
    && (originUrl.protocol === 'https:' || originUrl.protocol === 'http:')
    && URL.parse(`${originUrl.protocol}//${host}`)?.origin === origin
}

async function write<T>(request: Request, schema: z.ZodType<T>, run: (value: T) => Response): Promise<Response> {
  if (!writeOriginMatches(request)) return failure(request, 403, 'MEDIA_ORIGIN_REQUIRED')
  const mime = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
  if (mime !== 'application/json') return failure(request, 415, 'MEDIA_JSON_REQUIRED')
  const reader = request.body?.getReader()
  if (reader === undefined) return failure(request, 400, 'MEDIA_BAD_REQUEST')
  let value: unknown
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let bytes = 0
    let text = ''
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > MAX_JSON_BYTES) return failure(request, 413, 'MEDIA_REQUEST_TOO_LARGE')
      text += decoder.decode(chunk.value, { stream: true })
    }
    value = JSON.parse(text + decoder.decode())
  } catch {
    return failure(request, 400, 'MEDIA_BAD_REQUEST')
  } finally {
    // The carrier closes unread request bodies after responding; cancelling here can close the socket first.
    reader.releaseLock()
  }
  if (request.signal.aborted) return failure(request, 400, 'MEDIA_BAD_REQUEST')
  const parsed = schema.safeParse(value)
  return parsed.success ? run(parsed.data) : failure(request, 400, 'MEDIA_BAD_REQUEST')
}

function byteRange(header: string, size: number): { start: number; end: number } | undefined {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header)
  if (match === null || size === 0) return undefined
  const [, first, last] = match
  if (first === '') {
    const suffix = Number(last)
    return suffix > 0 ? { start: Math.max(0, size - suffix), end: size } : undefined
  }
  const start = Number(first)
  const end = last === '' ? size : Math.min(size, Number(last) + 1)
  return start < end ? { start, end } : undefined
}

function streamAsset(asset: Asset, start: number, end: number, signal: AbortSignal): ReadableStream<Uint8Array> {
  let position = start
  return new ReadableStream({
    pull(controller) {
      if (position === end || signal.aborted) {
        controller.close()
        return
      }
      const length = Math.min(end - position, ASSET_CHUNK_BYTES)
      const part = asset.read(position, length)
      if (part.byteLength !== length) throw new MediaError('MEDIA_ASSET_INVALID', 'Media asset segment is incomplete')
      position += length
      controller.enqueue(part)
      if (position === end) controller.close()
    },
  }, { highWaterMark: 0 })
}

function serveAsset(request: Request, media: MediaGeneration): Response {
  const { workspaceId, assetId, download } = query(request, assetQuery)
  const asset = media.openAsset(ownerScope(workspaceId), assetId)
  const extension = assetExtensions.get(asset.mime)
  if (extension === undefined) throw new MediaError('MEDIA_ASSET_INVALID', 'Unsupported media asset type')
  const head = request.method === 'HEAD'
  // Range only affects GET, and this route supplies no validator for If-Range.
  const range = head || request.headers.has('if-range') ? null : request.headers.get('range')
  const span = range === null ? { start: 0, end: asset.size } : byteRange(range, asset.size)
  const headers = new Headers({ ...RESPONSE_HEADERS, 'Accept-Ranges': 'bytes' })
  if (span === undefined) {
    headers.set('Content-Range', `bytes */${asset.size}`)
    return new Response(null, { status: 416, headers })
  }
  const status = range === null ? 200 : 206
  if (status === 206) headers.set('Content-Range', `bytes ${span.start}-${span.end - 1}/${asset.size}`)
  headers.set('Content-Type', asset.mime)
  headers.set('Content-Length', String(span.end - span.start))
  headers.set('Content-Disposition', `${download === '1' ? 'attachment' : 'inline'}; filename="media.${extension}"`)
  return new Response(head ? null : streamAsset(asset, span.start, span.end, request.signal), { status, headers })
}

/**
 * Register owner-only reads and same-origin JSON mutations on the authenticated Connection.
 * @param ctx - Host plugin context with the media service and Connection.
 */
export function apply(ctx: Context): void {
  const media = ctx.mediaGeneration
  const register = (
    endpoint: string,
    methods: readonly ConnectionFetchMethod[],
    handle: (request: Request) => Response | Promise<Response>,
  ): void => {
    const path = `/api/media.${endpoint}`
    ctx.effect(() => ctx.connection.fetch.register({
      path,
      methods,
      requestBody: methods.includes('POST') ? 'streaming' : 'buffered',
      async fetch(request) {
        try {
          return await handle(request)
        } catch (error) {
          if (error instanceof HarnessError) {
            const status = errorStatuses.get(error.code)
            if (status !== undefined) return failure(request, status, error.code)
          }
          ctx.logger('media-generation-web').error(error)
          return failure(request, 500, 'MEDIA_INTERNAL')
        }
      },
    }), `media-generation-web: ${path}`)
  }
  register('models', ['GET'], (request) => {
    const input = query(request, modelsQuery)
    return json(media.listModels(ownerScope(input.workspaceId), input.operation))
  })
  register('task', ['GET'], (request) => {
    const input = query(request, taskQuery)
    return json(media.getTask(ownerScope(input.workspaceId), input.taskId))
  })
  register('asset', ['GET', 'HEAD'], request => serveAsset(request, media))
  register('submit', ['POST'], request => write(request, submitBody, ({ operationId, request: input }) => {
    const workspace = ownerScope(query(request, workspaceQuery).workspaceId)
    const { operation, prompt, modelConfigId, options, input: source } = input
    const spec = media.resolve(workspace, {
      operation, prompt,
      ...(modelConfigId === undefined ? {} : { modelConfigId }),
      ...(options === undefined ? {} : { options }),
      ...(source === undefined ? {} : { input: source }),
    })
    return json(media.submit(workspace, operationId, spec))
  }))
  register('cancel', ['POST'], request => write(request, emptyBody, () => {
    const input = query(request, taskQuery)
    return json({ disposition: media.cancel(ownerScope(input.workspaceId), input.taskId) })
  }))
  register('retryFetch', ['POST'], request => write(request, emptyBody, () => {
    const input = query(request, taskQuery)
    return json(media.retryFetch(ownerScope(input.workspaceId), input.taskId))
  }))
  const getCanvas = (): NonNullable<MediaGeneration['canvas']> => {
    const { canvas } = media
    if (!canvas) throw new MediaError('MEDIA_NOT_FOUND', 'Media Canvas is unavailable')
    return canvas
  }
  const canvasScope = (request: Request): MediaScope => ownerScope(query(request, workspaceQuery).workspaceId)
  register('canvasGraph', ['GET', 'POST'], (request) => {
    if (request.method === 'GET') return json(getCanvas().getGraph(canvasScope(request)))
    return write(request, canvasSaveBody, ({ expectedRevision, graph }) => {
      const parsed = parseCanvasGraph({ ...graph, revision: expectedRevision })
      return json(getCanvas().saveGraph(canvasScope(request), expectedRevision, parsed))
    })
  })
  register('canvasStart', ['POST'], request => write(request, canvasStartBody, ({ expectedRevision, targetNodeId, runId }) => json(getCanvas().startRun(
    canvasScope(request), expectedRevision,
    targetNodeId === undefined ? undefined : brandString<CanvasNodeId>(targetNodeId),
    brandString<CanvasRunId>(runId),
  ))))
  register('canvasRuns', ['GET'], request => json(getCanvas().listRuns(canvasScope(request))))
  register('canvasRun', ['GET'], (request) => {
    const { workspaceId, runId } = query(request, canvasRunQuery)
    return json(getCanvas().getRun(ownerScope(workspaceId), brandString<CanvasRunId>(runId)))
  })
  register('canvasStop', ['POST'], request => write(request, emptyBody, () => {
    const { workspaceId, runId } = query(request, canvasRunQuery)
    return json(getCanvas().stopRun(ownerScope(workspaceId), brandString<CanvasRunId>(runId)))
  }))
}
