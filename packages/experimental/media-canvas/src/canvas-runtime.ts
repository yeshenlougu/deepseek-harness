/** Persists Workspace canvas revisions and advances frozen runs through the media service. */
import { randomUUID } from 'node:crypto'
import { closeSync, openSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { type Branded, brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type MediaGeneration from '@deepseek-ai/dsh-media-generation'
import type { MediaAssetId, MediaFailure, MediaRequest, MediaScope, MediaSpec, MediaTask } from '@deepseek-ai/dsh-media-generation/types'
import { z } from 'zod'
import {
  CANVAS_GRAPH_LIMITS, type CanvasGraph, type CanvasNodeId, type CanvasOperationId, type CanvasPlanStep,
  type CanvasRunId, parseCanvasGraph, planCanvas,
} from './canvas-plan.ts'
import { canvasMediaAction, canvasMediaState } from './canvas-media-schema.ts'

const SCHEMA_VERSION = 1
const RUN_BATCH = 32
const id = z.string().min(1)
const branded = <Id extends Branded<string>>(schema: z.ZodString) => schema.transform(value => brandString<Id>(value))
const nodeId = branded<CanvasNodeId>(id.max(128))
const runId = branded<CanvasRunId>(id)
const taskId = branded<MediaTask['id']>(id)
const assetId = branded<MediaAssetId>(id)
const operationId = branded<CanvasOperationId>(z.string().regex(/^canvas:[a-f0-9]{64}$/))
const createdAt = z.int().nonnegative()
const runState = z.enum(['running', 'stopping', 'succeeded', 'failed', 'stopped'])
const output = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), text: z.string() }),
  z.strictObject({ kind: z.enum(['image', 'video']), assetId }),
])
const failure = z.strictObject({ name: id, code: id, action: canvasMediaAction.optional() })
const cancellation = z.enum(['cancelled', 'pending', 'unavailable', 'settled', 'submission_unconfirmed'])
const tracked = { taskId, mediaState: canvasMediaState }
const optionalTracked = { taskId: taskId.optional(), mediaState: tracked.mediaState.optional() }
function progressSchema(decodeSpec: CanvasMedia['decodeSpec']) {
  return z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('waiting') }),
    z.strictObject({ state: z.literal('prepared'), spec: z.unknown().transform(decodeSpec) }),
    z.strictObject({ state: z.literal('submitted'), ...tracked }),
    z.strictObject({ state: z.literal('succeeded'), output, ...optionalTracked }),
    z.strictObject({ state: z.literal('failed'), failure, ...optionalTracked }),
    z.strictObject({ state: z.literal('blocked'), blockedBy: nodeId }),
    z.strictObject({ state: z.literal('stopped'), cancellation: cancellation.optional(), ...optionalTracked }),
  ])
}
const snapshot = z.strictObject({
  graph: z.unknown(),
  steps: z.array(z.strictObject({
    nodeId, operationId: operationId.optional(),
    inputs: z.strictObject({ prompt: nodeId.optional(), image: nodeId.optional(), media: nodeId.optional() }),
  })).max(CANVAS_GRAPH_LIMITS.nodes),
})
const summaryRow = z.object({
  id: runId, created_at: createdAt, state: runState, revision: z.int().nonnegative(), target: nodeId.nullable(),
})
const runRow = summaryRow.extend({ snapshot: z.string(), progress: z.string() })
const scopeRow = z.object({ id: runId, workspace: z.string(), actor: z.string(), ordinal: z.int().positive() })

type Progress = z.output<ReturnType<typeof progressSchema>>
type Output = z.output<typeof output>
type Submitted = Extract<Progress, { state: 'submitted' }>

/** A stable newest-first pagination cursor. */
export interface CanvasRunCursor {
  readonly id: CanvasRunId
  readonly createdAt: number
}

/** A run's frozen revision and current scheduling outcome. */
export interface CanvasRunSummary extends CanvasRunCursor {
  readonly revision: number
  readonly targetNodeId?: CanvasNodeId
  readonly state: 'running' | 'stopping' | 'succeeded' | 'failed' | 'stopped'
}

/** A public node outcome; resolved provider configuration stays private. */
export interface CanvasNodeRun {
  readonly nodeId: CanvasNodeId
  readonly state: 'waiting' | 'running' | 'succeeded' | 'failed' | 'blocked' | 'stopped'
  readonly taskId?: MediaTask['id'] | undefined
  /** The media task's last observation; use the media service for updates after the Canvas has stopped. */
  readonly mediaState?: MediaTask['state'] | undefined
  readonly assetId?: MediaAssetId
  readonly failure?: { readonly name: string; readonly code: string; readonly action?: MediaFailure['action'] | undefined }
  readonly blockedBy?: CanvasNodeId
  /** A stopped Canvas node may belong to a media task whose cancellation was not confirmed. */
  readonly cancellation?: 'cancelled' | 'pending' | 'unavailable' | 'settled' | 'submission_unconfirmed' | undefined
}

/** A detached run view with the exact source graph and selected node outcomes. */
export interface CanvasRun extends CanvasRunSummary {
  readonly graph: CanvasGraph
  readonly nodes: readonly CanvasNodeRun[]
}

interface StoredRun extends CanvasRunSummary {
  readonly graph: CanvasGraph
  readonly steps: readonly CanvasPlanStep[]
  readonly progress: Progress[]
}

type CanvasMedia = Pick<MediaGeneration, 'decodeSpec' | 'resolve' | 'submit' | 'getTask' | 'cancel' | 'openAsset'>

interface RuntimeOptions {
  readonly pollIntervalMs: number
  readonly checkScope: (scope: MediaScope) => void
  readonly onFailure: (failure: HarnessError) => void
}

function summarize({ target, created_at: createdAt, ...fields }: z.output<typeof summaryRow>): CanvasRunSummary {
  return { ...fields, createdAt, ...(target !== null && { targetNodeId: target }) }
}

function decodeRun(row: object, progress: ReturnType<typeof progressSchema>): StoredRun {
  const { snapshot: encoded, progress: rawProgress, ...fields } = runRow.parse(row)
  const summary = summarize(fields)
  const { graph: rawGraph, steps: storedSteps } = snapshot.parse(JSON.parse(encoded))
  const graph = parseCanvasGraph(rawGraph)
  const { steps } = planCanvas(graph, {
    runId: summary.id,
    ...(summary.targetNodeId !== undefined && { targetNodeId: summary.targetNodeId }),
  })
  const states = z.array(progress).length(steps.length).parse(JSON.parse(rawProgress))
  if (summary.revision !== graph.revision || steps.length !== storedSteps.length || steps.some((step, index) => {
    const stored = storedSteps[index]
    return !stored || step.node.id !== stored.nodeId || step.operationId !== stored.operationId
      || step.inputs.prompt !== stored.inputs.prompt
      || step.inputs.image !== stored.inputs.image
      || step.inputs.media !== stored.inputs.media
  })) throw new Error('Stored canvas plan does not match its saved graph')
  return { ...summary, graph, steps, progress: states }
}

function viewRun(run: StoredRun): CanvasRun {
  const { graph, steps, progress, ...summary } = run
  const nodes = steps.map(({ node }, index): CanvasNodeRun => {
    const current = progress[index]
    if (!current) throw new Error('Canvas node progress is missing')
    const nodeId = node.id
    switch (current.state) {
      case 'prepared': return { nodeId, state: 'running' }
      case 'submitted': return { nodeId, state: 'running', taskId: current.taskId, mediaState: current.mediaState }
      case 'succeeded': {
        const { output, ...status } = current
        return { nodeId, ...status, ...('assetId' in output && { assetId: output.assetId }) }
      }
      case 'waiting': case 'failed': case 'blocked': case 'stopped': return { nodeId, ...current }
    }
  })
  return { ...summary, graph, nodes }
}

function initialize(db: DatabaseSync): void {
  db.exec('PRAGMA synchronous = FULL')
  const { user_version: version } = z.object({ user_version: z.number() }).parse(db.prepare('PRAGMA user_version').get())
  if (version === SCHEMA_VERSION) return
  if (version !== 0) throw new Error('Unsupported canvas storage version')
  db.exec(`
    BEGIN;
    CREATE TABLE graphs (
      workspace TEXT NOT NULL, actor TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (workspace, actor)
    ) STRICT;
    CREATE TABLE runs (
      ordinal INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, workspace TEXT NOT NULL, actor TEXT NOT NULL,
      revision INTEGER NOT NULL, target TEXT, created_at INTEGER NOT NULL, state TEXT NOT NULL,
      snapshot TEXT NOT NULL, progress TEXT NOT NULL
    ) STRICT;
    CREATE INDEX runs_owner ON runs (workspace, actor, created_at DESC, id DESC);
    CREATE INDEX runs_active ON runs (ordinal) WHERE state IN ('running', 'stopping');
    PRAGMA user_version = ${SCHEMA_VERSION};
    COMMIT;
  `)
}

function openStore(directory: string): DatabaseSync {
  const path = join(directory, 'canvas.sqlite')
  try { closeSync(openSync(path, 'wx', 0o600)) } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
  }
  const db = new DatabaseSync(path)
  try {
    initialize(db)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

/** Owns Canvas storage and its single driver under the media service's executor lock. */
export class CanvasRuntime {
  private readonly db: DatabaseSync
  private readonly progress: ReturnType<typeof progressSchema>
  private timer: NodeJS.Timeout | undefined
  private cursor = 0
  private closed = false
  private failure: HarnessError | undefined

  constructor(directory: string, private readonly media: CanvasMedia, private readonly options: RuntimeOptions) {
    try { this.db = openStore(directory) } catch (cause) {
      throw new HarnessError('Cannot open Canvas storage', 'MEDIA_STORAGE_UNAVAILABLE', { cause })
    }
    this.progress = progressSchema(value => media.decodeSpec(value))
    this.wake(0)
  }

  /** Stop scheduling and close storage without cancelling existing media tasks. */
  close(): void {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    this.db.close()
  }

  private assertWorkspace(scope: MediaScope): void {
    if (this.closed) throw new HarnessError('Media Canvas is unavailable', 'MEDIA_NOT_FOUND')
    this.options.checkScope(scope)
  }

  private storage<T>(run: () => T): T {
    if (this.failure) throw this.failure
    try { return run() } catch (error) {
      if (error instanceof HarnessError) throw error
      throw this.quarantine(error)
    }
  }

  private quarantine(cause: unknown): HarnessError {
    if (this.failure) return this.failure
    this.failure = new HarnessError('Canvas execution paused. Restart the Host to check saved runs and media outcomes.', 'MEDIA_STORAGE_UNAVAILABLE', { cause })
    clearTimeout(this.timer)
    this.options.onFailure(this.failure)
    return this.failure
  }

  private readGraph(scope: MediaScope): CanvasGraph {
    const row = this.db.prepare('SELECT revision, body FROM graphs WHERE workspace = ? AND actor = ?').get(scope.workspaceId, scope.actorId)
    if (!row) return { revision: 0, nodes: [], edges: [] }
    const { revision, body } = z.object({ revision: z.int().positive(), body: z.string() }).parse(row)
    try { return parseCanvasGraph({ ...JSON.parse(body), revision }) } catch (cause) { throw this.quarantine(cause) }
  }

  /**
   * Read the Workspace's saved draft, or an empty draft at revision zero before the first save.
   * @param scope - authenticated Workspace owner.
   * @returns detached draft and current revision.
   */
  getGraph(scope: MediaScope): CanvasGraph {
    this.assertWorkspace(scope)
    return this.storage(() => this.readGraph(scope))
  }

  /**
   * Save a validated draft without changing existing run snapshots.
   * @param scope - authenticated Workspace owner.
   * @param expectedRevision - revision edited by the caller; zero before the first save.
   * @param graph - replacement nodes and connections.
   * @returns the committed draft and its new revision.
   * @throws {HarnessError} An out-of-date revision does not overwrite the saved draft.
   */
  saveGraph(scope: MediaScope, expectedRevision: number, graph: Pick<CanvasGraph, 'nodes' | 'edges'>): CanvasGraph {
    this.assertWorkspace(scope)
    return this.storage(() => {
      if (this.readGraph(scope).revision !== expectedRevision) throw new HarnessError('Reload the Canvas before saving changes', 'MEDIA_CONFLICT')
      const next = parseCanvasGraph({ revision: expectedRevision + 1, nodes: graph.nodes, edges: graph.edges })
      this.db.prepare(`INSERT INTO graphs (workspace, actor, revision, body) VALUES (?, ?, ?, ?)
        ON CONFLICT (workspace, actor) DO UPDATE SET revision = excluded.revision, body = excluded.body`)
        .run(scope.workspaceId, scope.actorId, next.revision, JSON.stringify({ nodes: next.nodes, edges: next.edges }))
      return next
    })
  }

  /**
   * Save a new run before scheduling its nodes. Replaying an accepted ID returns that run without rescheduling it.
   * @param scope - authenticated Workspace owner.
   * @param expectedRevision - saved revision the caller chose to run.
   * @param targetNodeId - run only this node and its ancestors; omit to run the full graph.
   * @param requestedId - stable ID for retransmission; omit to allocate a new run.
   * @returns the committed run snapshot and its current status.
   * @throws {HarnessError} An ID already accepted with a different owner, revision, or target conflicts.
   */
  startRun(scope: MediaScope, expectedRevision: number, targetNodeId?: CanvasNodeId, requestedId?: CanvasRunId): CanvasRun {
    this.assertWorkspace(scope)
    const run = this.storage(() => {
      if (requestedId !== undefined) {
        const existing = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(requestedId)
        if (existing) {
          const { workspaceId, actorId } = scope
          if (existing.workspace !== workspaceId || existing.actor !== actorId || existing.revision !== expectedRevision
            || existing.target !== (targetNodeId ?? null)) {
            throw new HarnessError('This Canvas run ID already belongs to a different request', 'MEDIA_CONFLICT')
          }
          return this.decodeRun(existing)
        }
      }
      const graph = this.readGraph(scope)
      if (graph.revision !== expectedRevision) throw new HarnessError('Reload the Canvas before running this revision', 'MEDIA_CONFLICT')
      const id = requestedId ?? brandString<CanvasRunId>(randomUUID())
      const { steps, revision } = planCanvas(graph, { runId: id, ...(targetNodeId !== undefined && { targetNodeId }) })
      const progress = steps.map((): Progress => ({ state: 'waiting' }))
      const state = steps.length ? 'running' : 'succeeded'
      const createdAt = Date.now()
      this.db.prepare(`INSERT INTO runs (id, workspace, actor, revision, target, created_at, state, snapshot, progress)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, scope.workspaceId, scope.actorId, revision, targetNodeId ?? null, createdAt, state, JSON.stringify({
          graph, steps: steps.map(({ node, inputs, operationId }) => ({ nodeId: node.id, inputs, operationId })),
        }), JSON.stringify(progress))
      return {
        id, revision, createdAt, ...(targetNodeId !== undefined && { targetNodeId }), state, graph, steps, progress,
      } satisfies StoredRun
    })
    if (run.state === 'running') this.wake(0)
    return viewRun(run)
  }

  private readRun(scope: MediaScope, id: CanvasRunId): StoredRun {
    const row = this.db.prepare('SELECT * FROM runs WHERE workspace = ? AND actor = ? AND id = ?')
      .get(scope.workspaceId, scope.actorId, id)
    if (!row) throw new HarnessError('Canvas run is unavailable', 'MEDIA_NOT_FOUND')
    return this.decodeRun(row)
  }

  private decodeRun(row: object): StoredRun {
    try { return decodeRun(row, this.progress) } catch (cause) { throw this.quarantine(cause) }
  }

  /**
   * Read a Workspace run without changing its execution.
   * @param scope - authenticated Workspace owner.
   * @param id - run identifier.
   * @returns the run and its last committed node outcomes.
   */
  getRun(scope: MediaScope, id: CanvasRunId): CanvasRun {
    this.assertWorkspace(scope)
    return this.storage(() => viewRun(this.readRun(scope, id)))
  }

  /**
   * List Workspace run summaries in stable newest-first order.
   * @param scope - authenticated Workspace owner.
   * @param before - preceding page's last summary cursor, or omit for the first page.
   * @returns up to 50 authorized summaries.
   */
  listRuns(scope: MediaScope, before?: CanvasRunCursor): CanvasRunSummary[] {
    this.assertWorkspace(scope)
    return this.storage(() => {
      const clause = before ? ' AND (created_at, id) < (?, ?)' : ''
      const query = this.db.prepare(`SELECT id, created_at, state, revision, target FROM runs
        WHERE workspace = ? AND actor = ?${clause} ORDER BY created_at DESC, id DESC LIMIT 50`)
      const rows = before
        ? query.all(scope.workspaceId, scope.actorId, before.createdAt, before.id)
        : query.all(scope.workspaceId, scope.actorId)
      return rows.map(row => summarize(summaryRow.parse(row)))
    })
  }

  /**
   * Durably inhibit new submissions and request cancellation of known active media tasks.
   * @param scope - authenticated Workspace owner.
   * @param id - run identifier.
   * @returns a stopping or already settled run; cancellation outcomes are recorded asynchronously.
   */
  stopRun(scope: MediaScope, id: CanvasRunId): CanvasRun {
    this.assertWorkspace(scope)
    const run = this.storage(() => {
      const run = this.readRun(scope, id)
      if (run.state !== 'running') return run
      this.commit(run, 'stopping')
      return { ...run, state: 'stopping' as const }
    })
    if (run.state === 'stopping') this.wake(0)
    return viewRun(run)
  }

  private commit(run: StoredRun, state = run.state): void {
    const change = this.db.prepare('UPDATE runs SET state = ?, progress = ? WHERE id = ?').run(state, JSON.stringify(run.progress), run.id)
    if (change.changes !== 1) throw new Error('Canvas run disappeared during its state update')
  }

  private wake(delay: number): void {
    if (this.closed || this.failure) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.drive() }, delay)
    this.timer.unref()
  }

  private drive(): void {
    try {
      const rows = this.db.prepare(`SELECT ordinal, id, workspace, actor FROM runs
        WHERE state IN ('running', 'stopping') AND ordinal > ? ORDER BY ordinal LIMIT ?`).all(this.cursor, RUN_BATCH)
      for (const row of rows) {
        const { ordinal, id, workspace: workspaceId, actor: actorId } = scopeRow.parse(row)
        this.cursor = ordinal
        const scope = { workspaceId, actorId }
        const run = this.readRun(scope, id)
        const canAccess = this.canAccess(scope)
        if (run.state === 'stopping' || !canAccess) this.driveStop(scope, run, canAccess)
        else this.advance(scope, run)
      }
      if (rows.length === RUN_BATCH) this.wake(0)
      else {
        this.cursor = 0
        if (this.db.prepare("SELECT 1 FROM runs WHERE state IN ('running', 'stopping') LIMIT 1").get()) this.wake(this.options.pollIntervalMs)
      }
    } catch (cause) {
      this.quarantine(cause)
    }
  }

  private canAccess(scope: MediaScope): boolean {
    try { this.options.checkScope(scope) } catch (error) {
      if (error instanceof HarnessError && error.code === 'MEDIA_NOT_FOUND') return false
      throw error
    }
    return true
  }

  private driveStop(scope: MediaScope, run: StoredRun, canAccess: boolean): void {
    if (run.state === 'running') this.commit(run, 'stopping')
    for (const [index, current] of run.progress.entries()) {
      switch (current.state) {
        case 'waiting': run.progress[index] = { state: 'stopped' }; break
        // The media API cannot look up a reservation by operation ID without creating it.
        case 'prepared': run.progress[index] = { state: 'stopped', cancellation: 'submission_unconfirmed' }; break
        case 'submitted': {
          let disposition: z.output<typeof cancellation> = 'unavailable'
          if (canAccess) {
            try { disposition = this.media.cancel(scope, current.taskId) } catch (error) {
              if (!(error instanceof HarnessError && error.code === 'MEDIA_NOT_FOUND')) throw error
            }
          }
          const mediaState = disposition === 'cancelled' ? 'cancelled' : disposition === 'pending' ? 'cancelling' : current.mediaState
          run.progress[index] = { ...current, state: 'stopped', mediaState, cancellation: disposition }
          break
        }
        case 'succeeded': case 'failed': case 'blocked': case 'stopped': break
      }
    }
    this.commit(run, 'stopped')
  }

  private advance(scope: MediaScope, run: StoredRun): void {
    const indices = new Map(run.steps.map((step, index) => [step.node.id, index]))
    const stateOf = (id: CanvasNodeId): Progress => {
      const index = indices.get(id)
      const state = index === undefined ? undefined : run.progress[index]
      if (!state) throw new Error('Canvas prerequisite progress is missing')
      return state
    }
    const input = (id: CanvasNodeId | undefined): Output => {
      if (id === undefined) throw new Error('Canvas input is missing from its run plan')
      const state = stateOf(id)
      if (state.state !== 'succeeded') throw new Error('Canvas prerequisite did not settle')
      return state.output
    }
    let changed = false
    for (const [index, step] of run.steps.entries()) {
      const previous = run.progress[index]
      if (!previous) throw new Error('Canvas node progress is missing')
      let current = previous
      if (current.state === 'waiting') {
        const dependencies = Object.values(step.inputs)
        const blockedBy = dependencies.find((id) => {
          const state = stateOf(id).state
          return state === 'failed' || state === 'blocked' || state === 'stopped'
        })
        if (blockedBy !== undefined) current = { state: 'blocked', blockedBy }
        else if (dependencies.every(id => stateOf(id).state === 'succeeded')) current = this.prepare(scope, step, input)
        if (current.state === 'prepared') {
          run.progress[index] = current
          this.commit(run)
        }
      }
      if (current.state === 'prepared') {
        current = this.submit(scope, step, current.spec)
        // Retry only with the committed spec and ID until the task link is durable.
        run.progress[index] = current
        this.commit(run)
      }
      if (current.state === 'submitted') current = this.observe(scope, step, current)
      run.progress[index] = current
      changed ||= current !== previous
    }
    const hasPending = run.progress.some(({ state }) => state === 'waiting' || state === 'prepared' || state === 'submitted')
    const hasFailure = run.progress.some(({ state }) => state === 'failed' || state === 'blocked')
    const state = hasPending ? 'running' : hasFailure ? 'failed' : 'succeeded'
    if (changed || state !== run.state) this.commit(run, state)
  }

  private prepare(scope: MediaScope, { node, inputs }: CanvasPlanStep, input: (id: CanvasNodeId | undefined) => Output): Progress {
    try {
      switch (node.kind) {
        case 'prompt': return { state: 'succeeded', output: { kind: 'text', text: node.text } }
        case 'image.asset': {
          const asset = this.media.openAsset(scope, node.assetId)
          if (!asset.mime.startsWith('image/')) throw new HarnessError('Choose an image asset for this Canvas input', 'MEDIA_ASSET_INVALID')
          return { state: 'succeeded', output: { kind: 'image', assetId: asset.id } }
        }
        case 'preview': {
          const media = input(inputs.media)
          if (media.kind === 'text') throw new Error('Canvas preview prerequisite did not produce media')
          return { state: 'succeeded', output: media }
        }
        case 'image.generate': case 'image.edit': case 'video.generate': case 'video.from_image': {
          const prompt = input(inputs.prompt)
          if (prompt.kind !== 'text') throw new Error('Canvas prompt prerequisite did not produce text')
          const image = inputs.image === undefined ? undefined : input(inputs.image)
          if (image && image.kind !== 'image') throw new Error('Canvas image prerequisite did not produce an image')
          const request: MediaRequest = {
            operation: node.kind, prompt: prompt.text,
            ...(image && { input: image.assetId }), ...(node.options !== undefined && { options: node.options }),
            ...(node.modelConfigId !== undefined && { modelConfigId: node.modelConfigId }),
          }
          return { state: 'prepared', spec: this.media.resolve(scope, request) }
        }
      }
    } catch (error) {
      if (!(error instanceof HarnessError) || !(
        error.code === 'MEDIA_BAD_REQUEST' || error.code === 'MEDIA_NOT_FOUND'
        || error.code === 'MEDIA_ASSET_INVALID' || error.code === 'MEDIA_UNAVAILABLE'
      )) throw error
      return { state: 'failed', failure: { name: error.name, code: error.code } }
    }
  }

  private submit(scope: MediaScope, step: CanvasPlanStep, spec: MediaSpec): Progress {
    if (!step.operationId) throw new Error('Paid Canvas node has no operation ID')
    try {
      const task = this.media.submit(scope, step.operationId, spec)
      return { state: 'submitted', taskId: task.id, mediaState: task.state }
    } catch (error) {
      if (!(error instanceof HarnessError) || !(
        error.code === 'MEDIA_CONFLICT' || error.code === 'MEDIA_BAD_REQUEST' || error.code === 'MEDIA_NOT_FOUND'
      )) throw error
      return { state: 'failed', failure: { name: error.name, code: error.code } }
    }
  }

  private observe(scope: MediaScope, step: CanvasPlanStep, current: Submitted): Progress {
    let task: MediaTask
    try { task = this.media.getTask(scope, current.taskId) } catch (error) {
      if (!(error instanceof HarnessError && error.code === 'MEDIA_NOT_FOUND')) throw error
      return { ...current, state: 'failed', failure: { name: error.name, code: error.code } }
    }
    if (step.node.kind !== task.operation) throw new Error('Canvas media task does not match the planned operation')
    const tracked = { taskId: task.id, mediaState: task.state }
    switch (task.state) {
      case 'succeeded': {
        const [asset] = task.assets
        const kind = task.operation.startsWith('image.') ? 'image' : 'video'
        if (!asset?.mime.startsWith(`${kind}/`)) throw new Error('Successful Canvas media task has no matching published output')
        return { state: 'succeeded', ...tracked, output: { kind, assetId: asset.id } }
      }
      case 'failed': case 'submission_unknown': case 'cancelled': {
        const { failure } = task
        const fallback = task.state === 'submission_unknown' ? 'MEDIA_SUBMISSION_UNKNOWN'
          : task.state === 'cancelled' ? 'CANVAS_MEDIA_CANCELLED' : 'MEDIA_PROVIDER_FAILED'
        return { state: 'failed', ...tracked, failure: { name: 'MediaError', code: failure?.code ?? fallback, action: failure?.action } }
      }
      case 'queued': case 'submitting': case 'remote_running': case 'fetching': case 'cancelling':
        return current.mediaState === task.state ? current : { state: 'submitted', ...tracked }
    }
  }
}
