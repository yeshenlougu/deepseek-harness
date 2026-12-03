/** Host service for configured media generation, durable execution, and authorized reads. */
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-workspace'
import { createBeeApiProvider } from './beeapi.ts'
import { CanvasRuntime } from './canvas-runtime.ts'
import { MediaError } from './errors.ts'
import { MediaLedger, type StoredTask } from './ledger.ts'
import { MediaRunner } from './runner.ts'
import { operationSchema, optionsSchema } from './schema.ts'
import type { MediaAsset, MediaBytes, MediaOperation, MediaOptions, MediaRequest, MediaScope, MediaSharedConfig, MediaSpec, MediaTask } from './types.ts'

export type * from './types.ts'
export { MediaError } from './errors.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Shared experimental media generation service. */
    mediaGeneration: MediaGeneration
  }
}

const operation = z.union(['image.generate', 'image.edit', 'video.generate', 'video.from_image'] as const)
const connectionSchema = z.object({
  id: z.string().min(1).required(),
  version: z.string().min(1).required(),
  baseUrl: z.string().required(),
  credential: z.string().required(),
  downloadOrigins: z.array(z.string()).default([]),
  remoteCancellation: z.boolean().default(false),
})
const modelSchema = z.object({
  id: z.string().min(1).required(),
  connectionId: z.string().min(1).required(),
  model: z.string().min(1).required(),
  operations: z.array(operation).min(1).required(),
  sizes: z.array(z.string()).default([]),
  formats: z.array(z.union(['png', 'jpeg', 'webp'] as const)).default([]),
  seconds: z.array(z.natural().min(1)).default([]),
  ratios: z.array(z.string()).default([]),
  resolutions: z.array(z.string()).default([]),
})

/** The profile-owned connection and model roster and execution limits. */
export interface Config extends MediaSharedConfig {
  /** Absolute directory for the private task and asset databases. */
  readonly directory: string
  /** Configured provider connections. Change version when replacing a provider account. */
  readonly connections: readonly ReturnType<typeof connectionSchema>[]
  /** Model capabilities confirmed for the configured connections. */
  readonly models: readonly ReturnType<typeof modelSchema>[]
  /** Default model config ID by operation; absent entries require explicit selection. */
  readonly defaults: Readonly<Record<string, string>>
  /** Maximum UTF-8 prompt bytes. */
  readonly maxPromptBytes: number
  /** Maximum bytes per output or input. */
  readonly maxAssetBytes: number
  /** Initial interval between provider reads, in milliseconds. */
  readonly pollIntervalMs: number
  /** Individual provider request deadline, in milliseconds. */
  readonly requestTimeoutMs: number
  /** Maximum provider reads in one stage. */
  readonly maxReadAttempts: number
}

type Connection = Config['connections'][number]
type Model = Config['models'][number]

function unique<T extends { id: string }>(entries: readonly T[]): Map<string, T> {
  const result = new Map<string, T>()
  for (const entry of entries) {
    if (result.has(entry.id)) throw new MediaError('MEDIA_BAD_REQUEST', `Duplicate media configuration ID: ${entry.id}`)
    result.set(entry.id, entry)
  }
  return result
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function connectionVersion(connection: Connection): string {
  return digest([1, connection.version, connection.baseUrl, connection.credential])
}

function allowed<T>(value: T | undefined, values: readonly T[]): boolean {
  return value === undefined || values.includes(value)
}

function optionsAllowed(operation: MediaOperation, options: MediaOptions, model: Model): boolean {
  return operation.startsWith('image.')
    ? options.seconds === undefined && options.ratio === undefined && options.resolution === undefined
      && allowed(options.size, model.sizes) && allowed(options.format, model.formats)
    : options.format === undefined && allowed(options.size, model.sizes) && allowed(options.seconds, model.seconds)
      && allowed(options.ratio, model.ratios) && allowed(options.resolution, model.resolutions)
}

/** Media execution and artifact authority for one Host composition. */
export default class MediaGeneration extends Service {
  static inject = ['credentials', 'workspaceRegistry']
  static Config = z.object({
    directory: z.string().required(),
    connections: z.array(connectionSchema).min(1).required(),
    models: z.array(modelSchema).min(1).required(),
    defaults: z.dict(z.string()).default({}),
    maxPromptBytes: z.natural().min(1).default(16_384),
    maxAssetBytes: z.natural().min(1).max(134_217_728).default(33_554_432),
    pollIntervalMs: z.natural().min(1).max(60_000).default(2_000),
    requestTimeoutMs: z.natural().min(1).max(600_000).default(120_000),
    maxReadAttempts: z.natural().min(1).max(10_000).default(60),
    enableCanvas: z.boolean().default(false).volatile(),
  })

  private readonly models: Map<string, Model>
  private readonly connections: Map<string, Connection>
  private readonly ledger: MediaLedger
  private readonly runner: MediaRunner
  private canvasRuntime: CanvasRuntime | undefined

  /** The optional Workspace canvas shares the media executor's lifetime. @returns the runtime while enabled. */
  get canvas(): CanvasRuntime | undefined { return this.canvasRuntime }

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'mediaGeneration')
    if (!isAbsolute(config.directory)) throw new MediaError('MEDIA_BAD_REQUEST', 'Media storage requires an absolute directory')
    this.models = unique(config.models)
    this.connections = unique(config.connections)
    for (const model of this.models.values()) this.connection(model.connectionId)
    for (const [key, id] of Object.entries(config.defaults)) {
      const parsed = operationSchema.safeParse(key)
      if (!parsed.success || !this.models.get(id)?.operations.includes(parsed.data)) {
        throw new MediaError('MEDIA_BAD_REQUEST', `Invalid media default: ${key}`)
      }
    }
    for (const connection of this.connections.values()) {
      credentialRef(connection.credential)
      createBeeApiProvider({ ...connection, maxBytes: config.maxAssetBytes, apiKey: () => { throw new MediaError('MEDIA_UNAVAILABLE', 'No credential loaded') } })
    }
    this.ledger = new MediaLedger(config.directory)
    this.runner = new MediaRunner(this.ledger, {
      intervalMs: config.pollIntervalMs, maxBytes: config.maxAssetBytes,
      timeoutMs: config.requestTimeoutMs, maxAttempts: config.maxReadAttempts,
      provider: async (spec) => {
        const connection = this.connection(spec.connectionId)
        if (connectionVersion(connection) !== spec.connectionVersion) throw new MediaError('MEDIA_UNAVAILABLE', 'The original media connection has changed')
        const key = await ctx.credentials.resolve(credentialRef(connection.credential))
        if (!key?.value) throw new MediaError('MEDIA_UNAVAILABLE', 'Configure the media connection credential')
        return createBeeApiProvider({ ...connection, maxBytes: config.maxAssetBytes, apiKey: () => key.value })
      },
      preflight: task => this.input(task.scope, task.record.spec),
      onFailure: (error) => { ctx.logger('media-generation').error(error.message) },
    })
    try {
      this.configureCanvas()
    } catch (error) {
      this.ledger.close()
      throw error
    }
    ctx.on('loader/volatile-update', () => {
      try { this.configureCanvas() } catch (error) { ctx.logger('media-generation').error(error) }
    })
    ctx.effect(() => async () => {
      try {
        this.canvasRuntime?.close()
      } finally {
        try { await this.runner.stop() } finally { this.ledger.close() }
      }
    })
    this.runner.wake()
  }

  private configureCanvas(): void {
    if (!this.config.enableCanvas.get()) {
      const previous = this.canvasRuntime
      this.canvasRuntime = undefined
      previous?.close()
      return
    }
    this.canvasRuntime ??= new CanvasRuntime(this.config.directory, this, {
      pollIntervalMs: this.config.pollIntervalMs,
      checkScope: (scope) => { this.checkScope(scope) },
      onFailure: (error) => { this.ctx.logger('media-generation').error(error.message) },
    })
  }

  private connection(id: string): Connection {
    const connection = this.connections.get(id)
    if (!connection) throw new MediaError('MEDIA_UNAVAILABLE', 'The media connection is not configured')
    return connection
  }

  private checkScope(scope: MediaScope): void {
    if (scope.actorId !== 'owner' || !this.ctx.workspaceRegistry.list().some(workspace => workspace.id === scope.workspaceId)) {
      throw new MediaError('MEDIA_NOT_FOUND', 'Media Workspace is unavailable')
    }
  }

  private withStorage<T>(run: () => T): T {
    this.runner.assertAvailable()
    try { return run() } catch (error) {
      if (error instanceof MediaError) throw error
      throw this.runner.quarantine(error)
    }
  }

  private input(scope: MediaScope, spec: MediaSpec, read = true): MediaBytes | undefined {
    this.checkScope(scope)
    if (spec.input === undefined) return undefined
    const asset = this.ledger.asset(scope, spec.input)
    if (!asset || !asset.mime.startsWith('image/') || asset.size > this.config.maxAssetBytes) {
      throw new MediaError('MEDIA_NOT_FOUND', 'Source image is unavailable')
    }
    return read ? { bytes: this.ledger.assetBytes(asset.id, 0, asset.size), mime: asset.mime } : undefined
  }

  /**
   * List configured model capabilities without credentials or connection URLs.
   * @param scope - authenticated Workspace owner.
   * @param operation - optional operation filter.
   * @returns admitted model configuration entries and operation defaults.
   */
  listModels(scope: MediaScope, operation?: MediaOperation): { models: Omit<Model, 'connectionId'>[]; defaults: Record<string, string> } {
    this.checkScope(scope)
    return {
      models: [...this.models.values()].filter(model => !operation || model.operations.includes(operation))
        .map(({ connectionId: _connectionId, ...model }) => structuredClone(model)),
      defaults: { ...this.config.defaults },
    }
  }

  /**
   * Resolve a request against configured model capabilities and asset access.
   * @param scope - authenticated Workspace owner.
   * @param request - generation request.
   * @returns the frozen provider request.
   */
  resolve(scope: MediaScope, request: MediaRequest): MediaSpec {
    this.checkScope(scope)
    const id = request.modelConfigId ?? this.config.defaults[request.operation]
    const model = id === undefined ? undefined : this.models.get(id)
    const options = optionsSchema.safeParse(request.options ?? {})
    if (!model?.operations.includes(request.operation) || !options.success || !optionsAllowed(request.operation, options.data, model)) {
      throw new MediaError('MEDIA_BAD_REQUEST', 'Choose a configured model and supported options for this operation')
    }
    if (!request.prompt.trim() || Buffer.byteLength(request.prompt) > this.config.maxPromptBytes) {
      throw new MediaError('MEDIA_BAD_REQUEST', 'Provide a prompt within the configured size limit')
    }
    if ((request.operation === 'image.edit' || request.operation === 'video.from_image') !== (request.input !== undefined)) {
      throw new MediaError('MEDIA_BAD_REQUEST', 'This operation requires a different source image selection')
    }
    const connection = this.connection(model.connectionId)
    const spec = { operation: request.operation, model: model.model, connectionId: connection.id,
      connectionVersion: connectionVersion(connection), prompt: request.prompt, options: options.data,
      ...(request.input === undefined ? {} : { input: request.input }) }
    this.withStorage(() => this.input(scope, spec, false))
    return spec
  }

  /**
   * Reserve the paid operation before its asynchronous execution.
   * @param scope - authenticated Workspace owner.
   * @param operationId - consumer-owned stable ID for one deliberate submission.
   * @param spec - frozen resolved request.
   * @returns the durable task; duplicates with the same specification return the same task.
   */
  submit(scope: MediaScope, operationId: string, spec: MediaSpec): MediaTask {
    this.checkScope(scope)
    if (!operationId || Buffer.byteLength(operationId) > 1024) throw new MediaError('MEDIA_BAD_REQUEST', 'Invalid media operation ID')
    const { size, format, seconds, ratio, resolution } = spec.options
    const fingerprint = digest([1, spec.operation, spec.model, spec.connectionId, spec.connectionVersion,
      spec.prompt, size, format, seconds, ratio, resolution, spec.input])
    const result = this.withStorage(() => this.ledger.view(this.ledger.enqueue(scope, operationId, fingerprint, { spec, state: 'queued', attempts: 0, nextAt: 0 })))
    this.runner.wake()
    return result
  }

  private task(scope: MediaScope, id: string): StoredTask {
    this.checkScope(scope)
    const task = this.ledger.get(scope, id)
    if (!task) throw new MediaError('MEDIA_NOT_FOUND', 'Media task is unavailable')
    return task
  }

  /**
   * Get an authorized task without acquiring or resubmitting it.
   * @param scope - authenticated Workspace owner.
   * @param id - task identifier.
   * @returns current task and published assets.
   */
  getTask(scope: MediaScope, id: string): MediaTask {
    return this.withStorage(() => this.ledger.view(this.task(scope, id)))
  }

  /**
   * List visible tasks in newest-first order.
   * @param scope - authenticated Workspace owner.
   * @param before - preceding page's last task key, if any.
   * @returns up to 50 authorized task views.
   */
  listTasks(scope: MediaScope, before?: { id: string; updatedAt: number }): MediaTask[] {
    this.checkScope(scope)
    return this.withStorage(() => this.ledger.list(scope, 50, before).map(task => this.ledger.view(task)))
  }

  /**
   * Cancel a queued task or record a supported remote cancellation request.
   * @param scope - authenticated Workspace owner.
   * @param id - task identifier.
   * @returns the cancellation disposition, which says nothing about refunds.
   */
  cancel(scope: MediaScope, id: string): 'cancelled' | 'pending' | 'unavailable' | 'settled' {
    const result = this.withStorage(() => {
      const task = this.task(scope, id)
      const { record } = task
      if (record.state === 'queued') {
        this.ledger.transition(task, { ...record, state: 'cancelled' })
        return 'cancelled'
      }
      if (record.state === 'cancelling') return 'pending'
      if (record.state === 'remote_running' && this.connections.get(record.spec.connectionId)?.remoteCancellation) {
        this.ledger.transition(task, { ...record, state: 'cancelling', cancelRequest: 'queued', nextAt: 0, attempts: 0 })
        return 'pending'
      }
      return record.state === 'succeeded' || record.state === 'failed' || record.state === 'cancelled' ? 'settled' : 'unavailable'
    })
    this.runner.wake()
    return result
  }

  /**
   * Retry a previously failed result download without creating a generation.
   * @param scope - authenticated Workspace owner.
   * @param id - task identifier.
   * @returns the updated task.
   */
  retryFetch(scope: MediaScope, id: string): MediaTask {
    const view = this.withStorage(() => {
      const task = this.task(scope, id)
      const { failure, ...record } = task.record
      if (record.state === 'fetching') return this.ledger.view(task)
      if (record.state !== 'failed' || failure?.action !== 'retry_fetch' || !record.reference) {
        throw new MediaError('MEDIA_CONFLICT', 'This task has no downloadable result to retry')
      }
      this.ledger.transition(task, { ...record, state: 'fetching', attempts: 0, nextAt: 0 })
      return this.ledger.view(this.task(scope, id))
    })
    this.runner.wake()
    return view
  }

  /**
   * Authorize an immutable published asset and open bounded segment reads.
   * @param scope - authenticated Workspace owner.
   * @param id - asset identifier.
   * @returns metadata and a reader for a validated byte segment.
   */
  openAsset(scope: MediaScope, id: string): MediaAsset & { read(offset: number, length: number): Uint8Array } {
    this.checkScope(scope)
    const asset = this.withStorage(() => this.ledger.asset(scope, id))
    if (!asset) throw new MediaError('MEDIA_NOT_FOUND', 'Media asset is unavailable')
    return {
      ...asset,
      read: (offset, length) => {
        if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > asset.size) {
          throw new MediaError('MEDIA_BAD_REQUEST', 'Invalid media byte segment')
        }
        this.checkScope(scope)
        return this.withStorage(() => this.ledger.assetBytes(asset.id, offset, length))
      },
    }
  }
}
