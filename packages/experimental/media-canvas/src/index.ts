/** Optional Host Canvas scheduler and owner-only routes. */
import type { Context } from '@deepseek-ai/cordis'
import type { ConnectionFetchMethod } from '@deepseek-ai/dsh-client-connection'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-media-generation/web'
import z from '@deepseek-ai/schemastery'
import { z as wire } from 'zod'
import { type CanvasNodeId, type CanvasRunId, parseCanvasGraph } from './canvas-graph.ts'
import { CanvasRuntime } from './canvas-runtime.ts'

/** Cordis plugin name for the optional Workspace Canvas. */
export const name = 'media-canvas'

/** The media executor supplies authorization and durable tasks; its Web plugin supplies the owner transport. */
export const inject = ['mediaGeneration', 'mediaWeb']

/** Canvas scheduler configuration. */
export interface Config {
  /** Interval between observations of unsettled runs, in milliseconds. */
  readonly pollIntervalMs: number
}

/** Canvas scheduler configuration schema. */
export const Config = z.object({
  pollIntervalMs: z.natural().min(1).max(60_000).default(2_000),
})

const emptyBody = wire.strictObject({})
const revision = wire.int().nonnegative()
const saveBody = wire.strictObject({
  expectedRevision: revision,
  graph: wire.strictObject({ nodes: wire.unknown(), edges: wire.unknown() }),
})
const startBody = wire.strictObject({
  expectedRevision: revision,
  targetNodeId: wire.string().min(1).max(128).optional(),
  runId: wire.uuid(),
})

/**
 * Schedule durable Canvas runs and expose their owner-only browser endpoints while the plugin is mounted.
 * @param ctx - Host plugin context with media execution and owner route registration.
 * @param config - Canvas run observation interval.
 */
export function apply(ctx: Context, config: Config): void {
  const media = ctx.mediaGeneration
  const web = ctx.mediaWeb
  ctx.effect(function* () {
    const canvas = new CanvasRuntime(media.storageDirectory, media, {
      pollIntervalMs: config.pollIntervalMs,
      checkScope: (scope) => { media.checkScope(scope) },
      onFailure: (error) => { ctx.logger(name).error(error.message) },
    })
    yield ctx.effect(() => () => { canvas.close() })

    // Routes are retired before storage closes. A body already being read must still pass the runtime's admission check.
    const register = (endpoint: string, methods: readonly ConnectionFetchMethod[], handle: Parameters<typeof web.register>[3]) => (
      ctx.effect(() => web.register(name, endpoint, methods, handle), `media-canvas: /api/media.${endpoint}`)
    )
    const { workspaceIdSchema } = web
    const workspaceQuery = wire.strictObject({ workspaceId: workspaceIdSchema })
    const runQuery = wire.strictObject({ workspaceId: workspaceIdSchema, runId: wire.uuid() })
    yield register('canvasGraph', ['GET', 'POST'], (request, { json, query, ownerScope, write }) => {
      const scope = () => ownerScope(query(request, workspaceQuery).workspaceId)
      if (request.method === 'GET') return json(canvas.getGraph(scope()))
      return write(request, saveBody, ({ expectedRevision, graph }) => {
        const parsed = parseCanvasGraph({ ...graph, revision: expectedRevision })
        return json(canvas.saveGraph(scope(), expectedRevision, parsed))
      })
    })
    yield register('canvasStart', ['POST'], (request, { json, query, ownerScope, write }) => write(
      request,
      startBody,
      ({ expectedRevision, targetNodeId, runId }) => json(canvas.startRun(
        ownerScope(query(request, workspaceQuery).workspaceId), expectedRevision,
        targetNodeId === undefined ? undefined : brandString<CanvasNodeId>(targetNodeId),
        brandString<CanvasRunId>(runId),
      )),
    ))
    yield register('canvasRuns', ['GET'], (request, { json, query, ownerScope }) =>
      json(canvas.listRuns(ownerScope(query(request, workspaceQuery).workspaceId))))
    yield register('canvasRun', ['GET'], (request, { json, query, ownerScope }) => {
      const { workspaceId, runId } = query(request, runQuery)
      return json(canvas.getRun(ownerScope(workspaceId), brandString<CanvasRunId>(runId)))
    })
    yield register('canvasStop', ['POST'], (request, { json, query, ownerScope, write }) => write(request, emptyBody, () => {
      const { workspaceId, runId } = query(request, runQuery)
      return json(canvas.stopRun(ownerScope(workspaceId), brandString<CanvasRunId>(runId)))
    }))
  })
}
