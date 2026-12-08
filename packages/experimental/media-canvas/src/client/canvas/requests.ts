/** Same-origin canvas requests and validation of run records received from the Host. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { z } from 'zod'
import { CanvasPlanError, parseCanvasGraph, type CanvasGraph, type CanvasNodeId } from '../../canvas-graph.ts'
import type { CanvasRunId } from '../../canvas-graph.ts'
import { canvasMediaAction, canvasMediaState, canvasOperationSchema, canvasOptionsSchema } from '../../canvas-media-schema.ts'
import type { MediaAssetId, MediaRequest, MediaTaskId } from '@deepseek-ai/dsh-media-generation/types'

const nodeId = z.string().min(1).max(128).transform(id => brandString<CanvasNodeId>(id))
const runId = z.string().min(1).max(128).transform(id => brandString<CanvasRunId>(id))
const summarySchema = z.object({
  id: runId,
  revision: z.int().nonnegative(),
  createdAt: z.number().nonnegative(),
  targetNodeId: nodeId.optional(),
  state: z.enum(['running', 'stopping', 'succeeded', 'failed', 'stopped']),
})
const runSchema = summarySchema.extend({
  graph: z.unknown().transform((raw, context) => {
    try { return parseCanvasGraph(raw) } catch (error) {
      if (!(error instanceof CanvasPlanError)) throw error
      context.issues.push({ code: 'custom', input: raw, message: 'Invalid saved run graph' })
      return z.NEVER
    }
  }),
  nodes: z.array(z.object({
    nodeId,
    state: z.enum(['waiting', 'running', 'succeeded', 'failed', 'blocked', 'stopped']),
    taskId: z.uuid().transform(id => brandString<MediaTaskId>(id)).optional(),
    mediaState: canvasMediaState.optional(),
    assetId: z.uuid().transform(id => brandString<MediaAssetId>(id)).optional(),
    failure: z.object({
      name: z.string(), code: z.string(), action: canvasMediaAction.optional(),
    }).optional(),
    cancellation: z.enum(['cancelled', 'pending', 'unavailable', 'settled', 'submission_unconfirmed']).optional(),
  })),
})

/** Public fields shown for one recent run without fetching its snapshot. */
export type RunSummary = z.infer<typeof summarySchema>
/** Authorized run and its immutable graph revision. */
export type RunView = z.infer<typeof runSchema>
/** A failed request with mutation outcome unknown only when the response is unavailable. */
export type CanvasFailure = 'denied' | 'conflict' | 'invalid' | 'unavailable'
type Result<T> = { readonly kind: 'success'; readonly value: T } | { readonly kind: CanvasFailure }

type Route = 'canvasGraph' | 'canvasRuns' | 'canvasRun' | 'canvasStart' | 'canvasStop' | 'models' | 'tasks' | 'submission' | 'submit'

const mediaModelSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  model: z.string().min(1),
  operations: z.array(canvasOperationSchema),
  sizes: z.array(z.string().min(1)),
  formats: z.array(canvasOptionsSchema.shape.format.unwrap()),
  seconds: z.array(z.int().positive()),
  ratios: z.array(z.string().min(1)),
  resolutions: z.array(z.string().min(1)),
})
const mediaCatalogSchema = z.object({
  models: z.array(mediaModelSchema),
  defaults: z.partialRecord(canvasOperationSchema, z.string().min(1)),
})
const mediaTaskSchema = z.object({
  id: z.uuid().transform(id => brandString<MediaTaskId>(id)),
  operation: canvasOperationSchema,
  state: canvasMediaState,
  updatedAt: z.number().nonnegative(),
  assets: z.array(z.object({
    id: z.uuid().transform(id => brandString<MediaAssetId>(id)), mime: z.string(), size: z.int().positive(),
  })),
  failure: z.object({ code: z.string(), stage: canvasMediaState, action: canvasMediaAction }).optional(),
})
const mediaTasksSchema = z.array(mediaTaskSchema).max(50)

/** An available generating model and its declared parameter choices. */
export type CanvasMediaModel = z.infer<typeof mediaModelSchema>
/** Workspace media model choices and defaults by generation operation. */
export type CanvasMediaCatalog = z.infer<typeof mediaCatalogSchema>
/** Workspace-authorized generation status and published artifacts. */
export type CanvasMediaTask = z.infer<typeof mediaTaskSchema>

async function request<T>(
  route: Route, workspaceId: WorkspaceId, signal: AbortSignal, decode: (value: unknown) => T, payload?: object,
  coordinates: Readonly<Record<string, string>> = {},
): Promise<Result<T>> {
  const query = new URLSearchParams({ workspaceId, ...coordinates })
  try {
    const response = await fetch(`/api/media.${route}?${query}`, {
      signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      ...(payload === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }),
    })
    if (response.status === 409) return { kind: 'conflict' }
    if ([400, 422].includes(response.status)) return { kind: 'invalid' }
    if ([401, 403, 404].includes(response.status)) return { kind: 'denied' }
    if (!response.ok) return { kind: 'unavailable' }
    return { kind: 'success', value: decode(await response.json()) }
  } catch {
    return { kind: 'unavailable' }
  }
}

const summaries = z.array(summarySchema)

/**
 * Address the published output through the owner-only media artifact endpoint.
 * @param workspaceId - Workspace supplied by the Canvas scope.
 * @param assetId - artifact published by media generation.
 * @param download - request attachment disposition instead of inline playback.
 * @returns the same-origin URL path.
 */
export function mediaAssetURL(workspaceId: WorkspaceId, assetId: MediaAssetId, download = false): string {
  return `/api/media.asset?${new URLSearchParams({ workspaceId, assetId, ...(download ? { download: '1' } : {}) })}`
}

/** Narrow reads and commands injected into the canvas; no automatic writes. */
export const canvasRequests = {
  readGraph: (workspaceId: WorkspaceId, signal: AbortSignal) =>
    request('canvasGraph', workspaceId, signal, parseCanvasGraph),
  saveGraph: (workspaceId: WorkspaceId, graph: CanvasGraph, signal: AbortSignal) =>
    request('canvasGraph', workspaceId, signal, parseCanvasGraph, { expectedRevision: graph.revision, graph: { nodes: graph.nodes, edges: graph.edges } }),
  readHistory: (workspaceId: WorkspaceId, signal: AbortSignal) =>
    request('canvasRuns', workspaceId, signal, raw => summaries.parse(raw)),
  readRun: (workspaceId: WorkspaceId, id: CanvasRunId, signal: AbortSignal) =>
    request('canvasRun', workspaceId, signal, raw => runSchema.refine(run => run.id === id).parse(raw), undefined, { runId: id }),
  startRun: (workspaceId: WorkspaceId, revision: number, targetNodeId: CanvasNodeId | undefined, id: CanvasRunId, signal: AbortSignal) =>
    request('canvasStart', workspaceId, signal, raw => runSchema.refine(run => run.id === id).parse(raw), { expectedRevision: revision, targetNodeId, runId: id }),
  stopRun: (workspaceId: WorkspaceId, id: CanvasRunId, signal: AbortSignal) =>
    request('canvasStop', workspaceId, signal, raw => runSchema.refine(run => run.id === id).parse(raw), {}, { runId: id }),
  readMediaModels: (workspaceId: WorkspaceId, signal: AbortSignal) =>
    request('models', workspaceId, signal, raw => mediaCatalogSchema.parse(raw)),
  readMediaTasks: (workspaceId: WorkspaceId, signal: AbortSignal) =>
    request('tasks', workspaceId, signal, raw => mediaTasksSchema.parse(raw)),
  readMediaSubmission: (workspaceId: WorkspaceId, operationId: string, signal: AbortSignal) =>
    request('submission', workspaceId, signal, raw => raw === null ? undefined : mediaTaskSchema.parse(raw), undefined, { operationId }),
  submitMedia: (workspaceId: WorkspaceId, operationId: string, input: MediaRequest, signal: AbortSignal) =>
    request('submit', workspaceId, signal, raw => mediaTaskSchema.parse(raw), { operationId, request: input }),
}
