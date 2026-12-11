/** Resource providers for workspace graphs, recent runs, and a run's live status. */
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { CanvasGraph } from '../../canvas-graph.ts'
import type { CanvasRunId } from '../../canvas-graph.ts'
import { canvasRequests, type CanvasFailure, type CanvasMediaCatalog, type CanvasMediaTask, type RunSummary, type RunView } from './requests.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'media-canvas/denied': Record<string, never>
  }
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface ResourceProtocolMap {
    /** The workspace's saved graph. */
    'media-canvas-graph': CanvasGraph
    /** Recent runs visible to the current caller. */
    'media-canvas-history': readonly RunSummary[]
    /** A selected run's current state. */
    'media-canvas-run': RunView
    /** Available models and their parameter choices in this workspace. */
    'media-canvas-media-models': CanvasMediaCatalog
    /** Recent media task receipts and their published outputs. */
    'media-canvas-media-tasks': readonly CanvasMediaTask[]
  }
}

type CanvasResource = 'graph' | 'history' | 'run' | 'media-models' | 'media-tasks'

/**
 * Make a resource address scoped to the current workspace and optionally a run.
 * @param type - resource protocol suffix.
 * @param workspaceId - authorized workspace coordinates.
 * @param id - run ID for status reads.
 * @returns a stable resource address.
 */
export function canvasAddress(type: CanvasResource, workspaceId: WorkspaceId, id?: CanvasRunId): string {
  return `dsh-resource://media-canvas-${type}/${encodeURIComponent(workspaceId)}${id === undefined ? '' : `/${encodeURIComponent(id)}`}`
}

function coordinates(address: string): readonly [WorkspaceId, CanvasRunId] {
  const [, workspace = '', run = ''] = new URL(address).pathname.split('/')
  return [brandString<WorkspaceId>(decodeURIComponent(workspace)), brandString<CanvasRunId>(decodeURIComponent(run))]
}

function remoteFailure(kind: CanvasFailure) {
  return kind === 'denied'
    ? new RemoteError('media-canvas/denied', 'The canvas resource is unavailable to this caller', {})
    : new RemoteError('gateway/internal', 'Could not read the canvas resource', {})
}

function delay(signal: AbortSignal, duration: number): Promise<void> {
  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', wake)
      resolve()
    }
    const timer = setTimeout(wake, duration)
    if (signal.aborted) wake()
    else signal.addEventListener('abort', wake, { once: true })
  })
}

type RequestResult<T> = { readonly kind: 'success'; readonly value: T } | { readonly kind: CanvasFailure }

async function* watch<T>(
  signal: AbortSignal, read: () => Promise<RequestResult<T>>, next: (value: T) => number | undefined,
): AsyncIterable<RemoteResult<T>> {
  const isAborted = () => signal.aborted
  while (!isAborted()) {
    const result = await read()
    if (isAborted()) return
    if (result.kind === 'success') {
      yield { ok: true, value: result.value }
      const interval = next(result.value)
      if (interval === undefined) return
      await delay(signal, interval)
    } else {
      yield { ok: false, error: remoteFailure(result.kind) }
      await delay(signal, 4000)
    }
  }
}

/**
 * Supply resource-owned reads while the opt-in canvas contribution is active.
 * @param ctx - Client plugin lifetime with the resources service.
 */
export function registerCanvasResources(ctx: Context): void {
  ctx.effect(() => ctx.resources.register({
    protocol: 'media-canvas-graph',
    open: (address, { signal }) => watch(signal, () => canvasRequests.readGraph(coordinates(address)[0], signal), () => undefined),
  }), 'media canvas: graph resource')
  ctx.effect(() => ctx.resources.register({
    protocol: 'media-canvas-history',
    open: (address, { signal }) => watch(signal, () => canvasRequests.readHistory(coordinates(address)[0], signal), () => 4000),
  }), 'media canvas: history resource')
  ctx.effect(() => ctx.resources.register({
    protocol: 'media-canvas-run',
    open: (address, { signal }) => {
      const [workspaceId, id] = coordinates(address)
      return watch(signal, () => canvasRequests.readRun(workspaceId, id, signal),
        run => run.state === 'running' || run.state === 'stopping' ? 1400 : undefined)
    },
  }), 'media canvas: run resource')
  ctx.effect(() => ctx.resources.register({
    protocol: 'media-canvas-media-models',
    open: (address, { signal }) => watch(signal, () => canvasRequests.readMediaModels(coordinates(address)[0], signal), () => 4000),
  }), 'media canvas: models resource')
  ctx.effect(() => ctx.resources.register({
    protocol: 'media-canvas-media-tasks',
    open: (address, { signal }) => watch(signal, () => canvasRequests.readMediaTasks(coordinates(address)[0], signal), () => 2000),
  }), 'media canvas: tasks resource')
}
