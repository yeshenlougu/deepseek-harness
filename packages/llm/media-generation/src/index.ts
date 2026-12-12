/** Host service for configured media generation, durable execution, and authorized reads. */
import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-settings'
import { credentialKey, credentialRef, normalizeApiKey, type CredentialKey, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import type { ProviderMediaConnection, ProviderMediaModel, ProviderModelCatalog } from './provider-catalog.ts'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-workspace'
import { createBeeApiProvider } from './beeapi.ts'
import { MediaError } from './errors.ts'
import { MediaLedger, type StoredTask } from './ledger.ts'
import { MediaRunner } from './runner.ts'
import { readMediaProviderChoices, requireMediaProviderRef } from './model-import.ts'
import { operationSchema, optionsSchema, storedSpecSchema } from './schema.ts'
import { mediaSettingsViewSchema, type MediaSettingsEdit, type MediaSettingsView } from './settings-schema.ts'
import type { MediaAsset, MediaBytes, MediaOperation, MediaOptions, MediaRequest, MediaScope, MediaSpec, MediaTask } from './types.ts'

export type * from './types.ts'
export { MediaError } from './errors.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Image and video generation service. */
    mediaGeneration: MediaGeneration
    /** Optional provider routing metadata from a compatible Host extension. */
    providerModelCatalog: ProviderModelCatalog
  }
}

const operation = z.union(['image.generate', 'image.edit', 'video.generate', 'video.from_image'] as const)
const connectionSchema = z.object({
  id: z.string().min(1).required(),
  version: z.string().min(1).required(),
  baseUrl: z.string().required(),
  credential: z.string().required().role('secret'),
  providerId: z.string().min(1),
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

type Connection = Pick<ReturnType<Volatile<ReturnType<typeof connectionSchema>>['get']>,
  'id' | 'version' | 'baseUrl' | 'credential' | 'downloadOrigins' | 'remoteCancellation'> & {
  /** Models provider whose configured endpoint and credential reference this connection reuses. */
    readonly providerId?: string | undefined
  }
type Model = Pick<ReturnType<Volatile<ReturnType<typeof modelSchema>>['get']>,
  'id' | 'connectionId' | 'model' | 'operations' | 'sizes' | 'formats' | 'seconds' | 'ratios' | 'resolutions'>
type ProjectedConnection = Omit<Connection, 'credential'> & { readonly credentialRef: CredentialRef }
type ActiveConnection = Connection | ProjectedConnection
type RuntimeModel = Model & { readonly name?: string; readonly projected?: ProjectedConnection }
type Roster = {
  /** Available media provider connections. */
  readonly connections: readonly Connection[]
  /** Models and capabilities declared for those connections. */
  readonly models: readonly Model[]
  /** Default model configuration ID for each operation. */
  readonly defaults: Readonly<Record<string, string>>
}

/** The profile-owned connection and model roster and execution limits. */
export interface Config {
  /** Absolute directory for the private task and asset databases. */
  readonly directory: string
  /** Configured provider connections. Change version when replacing a provider account. */
  readonly connections: Volatile<Roster['connections']>
  /** Model capabilities confirmed for the configured connections. */
  readonly models: Volatile<Roster['models']>
  /** Legacy default model ID by operation. An absent entry uses the first eligible provider row, if available. */
  readonly defaults: Volatile<Roster['defaults']>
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

function unique<T extends { id: string }>(entries: readonly T[]): Map<string, T> {
  const result = new Map<string, T>()
  for (const entry of entries) {
    if (result.has(entry.id)) throw new MediaError('MEDIA_SETTINGS_INVALID', `Duplicate media configuration ID: ${entry.id}`)
    result.set(entry.id, entry)
  }
  return result
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function connectionVersion(connection: ActiveConnection): string {
  if ('credentialRef' in connection) return connection.version
  if (connection.providerId === undefined) return digest([1, connection.version, connection.baseUrl, connection.credential])
  return digest([3, connection.version, connection.baseUrl, connection.providerId, connection.credential])
}

function projectedModelId(provider: string, model: string): string {
  const segment = (value: string) => value.replaceAll('%', '%25').replaceAll('/', '%2F').replaceAll('~', '%7E')
  return `pi-ai:${segment(provider)}/${segment(model)}`
}

function projectRoster(
  configured: ReturnType<typeof validateRoster>,
  rows: readonly ProviderMediaModel[] | undefined,
  routes: readonly ProviderMediaConnection[] | undefined,
) {
  const byProvider = new Map<string, ProjectedConnection>()
  const connections = new Map<string, ProjectedConnection>()
  for (const { provider, baseURL, credentialRef } of routes ?? []) {
    const id = `pi-ai-provider-${digest(provider)}`
    const connection: ProjectedConnection = {
      id, baseUrl: baseURL, credentialRef, version: digest([2, provider, baseURL, credentialRef]),
      downloadOrigins: [], remoteCancellation: false,
    }
    byProvider.set(provider, connection)
    connections.set(id, connection)
  }
  const models = new Map<string, RuntimeModel>(configured.models)
  const defaults = { ...configured.roster.defaults }
  for (const { provider, model, name, type } of rows ?? []) {
    const projected = byProvider.get(provider)
    if (projected === undefined) throw new MediaError('MEDIA_UNAVAILABLE', 'The provider catalog is missing a media connection')
    let id = projectedModelId(provider, model)
    while (models.has(id)) id += '~'
    const operations: MediaOperation[] = type === 'image' ? ['image.generate', 'image.edit'] : ['video.generate', 'video.from_image']
    models.set(id, {
      id, name, model, operations, projected, connectionId: projected.id,
      sizes: [], formats: [], seconds: [], ratios: [], resolutions: [],
    })
    for (const operation of operations) defaults[operation] ??= id
  }
  for (const model of configured.models.values()) {
    for (const operation of model.operations) defaults[operation] ??= model.id
  }
  return { configured, rows, routes, models, connections, defaults }
}

const credentialScope = 'media-generation'

function storedKey(credential: string): CredentialKey | undefined {
  const record = /^media-generation\/(key-[0-9a-f-]{36})$/.exec(credential)?.[1]
  if (record !== undefined) return credentialKey(credentialScope, record)
  try {
    credentialRef(credential)
  } catch (_invalidReference) {
    throw new MediaError('MEDIA_SETTINGS_INVALID', 'Use a media-owned credential record or an environment reference')
  }
  return undefined
}

function validateRoster(roster: Roster, maxBytes: number) {
  const models = unique(roster.models)
  const connections = unique(roster.connections)
  for (const model of models.values()) {
    if (!connections.has(model.connectionId)) throw new MediaError('MEDIA_SETTINGS_INVALID', 'Each media model needs a configured connection')
  }
  for (const [key, id] of Object.entries(roster.defaults)) {
    const parsed = operationSchema.safeParse(key)
    if (!parsed.success || !models.get(id)?.operations.includes(parsed.data)) {
      throw new MediaError('MEDIA_SETTINGS_INVALID', `Invalid media default: ${key}`)
    }
  }
  for (const connection of connections.values()) {
    storedKey(connection.credential)
    try {
      createBeeApiProvider({ ...connection, maxBytes, apiKey: () => { throw new MediaError('MEDIA_UNAVAILABLE', 'No credential loaded') } })
    } catch (cause) {
      throw new MediaError('MEDIA_SETTINGS_ORIGIN', 'Use an HTTPS origin without a path, query, credentials, or fragment', { cause })
    }
  }
  return { roster, models, connections }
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
    connections: z.array(connectionSchema).default([]).volatile(),
    models: z.array(modelSchema).default([]).volatile(),
    defaults: z.dict(z.string()).default({}).volatile(),
    maxPromptBytes: z.natural().min(1).default(16_384),
    maxAssetBytes: z.natural().min(1).max(134_217_728).default(33_554_432),
    pollIntervalMs: z.natural().min(1).max(60_000).default(2_000),
    requestTimeoutMs: z.natural().min(1).max(600_000).default(120_000),
    maxReadAttempts: z.natural().min(1).max(10_000).default(60),
  })

  private configured: ReturnType<typeof validateRoster>
  private projected: ReturnType<typeof projectRoster> | undefined
  private invalidConfig = false
  private editing = false
  private readonly changingConnections = new Map<string, string>()
  private readonly ledger: MediaLedger
  private readonly runner: MediaRunner

  /** Absolute directory for durable media records and dependent stores.
   * @returns the configured directory.
   */
  get storageDirectory(): string { return this.config.directory }

  constructor(private readonly ownerContext: Context, private readonly config: Config) {
    const ctx = ownerContext
    super(ctx, 'mediaGeneration')
    if (!isAbsolute(config.directory)) throw new MediaError('MEDIA_BAD_REQUEST', 'Media storage requires an absolute directory')
    this.configured = this.readRoster()
    this.ledger = new MediaLedger(config.directory)
    this.runner = new MediaRunner(this.ledger, {
      intervalMs: config.pollIntervalMs, maxBytes: config.maxAssetBytes,
      timeoutMs: config.requestTimeoutMs, maxAttempts: config.maxReadAttempts,
      provider: async (spec) => {
        const connection = this.requireConnection(spec)
        let key: string | undefined
        if ('credentialRef' in connection) {
          const raw = (await ctx.credentials.resolve(connection.credentialRef))?.value
          const checked = raw === undefined ? undefined : normalizeApiKey(raw)
          if (checked?.ok) key = checked.value
        } else {
          const ref = storedKey(connection.credential)
          const stored = ref === undefined ? undefined : await ctx.credentials.readRecord(ref)
          key = ref === undefined ? (await ctx.credentials.resolve(credentialRef(connection.credential)))?.value
            : stored?.kind === 'api-key' ? stored.key : undefined
        }
        this.requireConnection(spec)
        if (!key) throw new MediaError('MEDIA_UNAVAILABLE', 'Configure the media connection credential')
        return createBeeApiProvider({ ...connection, maxBytes: config.maxAssetBytes, apiKey: () => key })
      },
      preflight: task => this.input(task.scope, task.record.spec),
      onFailure: (error) => { ctx.logger('media-generation').error(error.message) },
    })
    ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
    ctx.on('loader/volatile-update', () => {
      try {
        this.configured = this.readRoster()
        this.invalidConfig = false
      } catch (error) {
        this.invalidConfig = true
        ctx.logger('media-generation').error(error)
      }
    })
    ctx.effect(() => async () => {
      try { await this.runner.stop() } finally { this.ledger.close() }
    })
    this.runner.wake()
  }

  private readRoster(): ReturnType<typeof validateRoster> {
    const { connections, models, defaults } = this.config
    return validateRoster({
      connections: connections.get(), models: models.get(), defaults: defaults.get(),
    }, this.config.maxAssetBytes)
  }

  private runtimeRoster(): ReturnType<typeof projectRoster> {
    const catalog = this.ownerContext.get('providerModelCatalog')
    const rows = catalog?.listMediaModels()
    const routes = catalog?.listMediaConnections()
    const projected = this.projected
    if (projected && projected.configured === this.configured && projected.rows === rows && projected.routes === routes) return projected
    this.projected = projectRoster(this.configured, rows, routes)
    return this.projected
  }

  private editor() {
    const entry = this.ownerContext.fiber.entry
    const editor = this.ownerContext.get('configEditor')
    return entry !== undefined && editor?.entries().includes(entry) ? { editor, entry } : undefined
  }

  /**
   * Project the profile roster for an authenticated settings caller.
   * @returns config values and credential presence without secret values or references.
   */
  async readSettings(): Promise<MediaSettingsView> {
    if (this.invalidConfig) throw new MediaError('MEDIA_SETTINGS_INVALID', 'Repair the media profile configuration')
    const { roster } = this.configured
    const { models, defaults } = roster
    const modelProviders = await readMediaProviderChoices(this.ownerContext)
    const connections = await Promise.all(roster.connections.map(async ({ credential, version: _version, ...connection }) => {
      const key = storedKey(credential)
      const info = key === undefined ? await this.ownerContext.credentials.describe(credentialRef(credential))
        : await this.ownerContext.credentials.describeRecord(key)
      return { ...connection, keyConfigured: info.configured }
    }))
    return mediaSettingsViewSchema.parse({
      models, defaults, connections, modelProviders, revision: digest(roster), writable: this.editor() !== undefined,
    })
  }

  /**
   * Commit a validated full roster to the active profile without restarting the media executor.
   * A removed or changed connection remains protected while any task can still use it.
   * @param edit - the caller's roster, observed revision, and optional write-only keys.
   * @returns fulfillment once the profile editor reconciles the new values.
   */
  async saveSettings(edit: MediaSettingsEdit): Promise<void> {
    const target = this.editor()
    if (!target) throw new MediaError('MEDIA_SETTINGS_READ_ONLY', 'This media profile has no configuration editor')
    if (this.editing) throw new MediaError('MEDIA_CONFLICT', 'A media configuration save is already in progress')
    const before = this.configured
    const assertRevision = (): void => {
      if (this.invalidConfig) throw new MediaError('MEDIA_SETTINGS_INVALID', 'Repair the media profile configuration')
      if (digest(this.configured.roster) !== edit.revision) throw new MediaError('MEDIA_CONFLICT', 'The media configuration has changed')
    }
    assertRevision()
    const records = new Map<CredentialKey, string>()
    const connections: Connection[] = edit.connections.map(({ apiKey, ...next }) => {
      const prior = before.connections.get(next.id)
      if (next.providerId !== undefined) {
        if (apiKey !== undefined) throw new MediaError('MEDIA_SETTINGS_INVALID', 'A linked connection uses the Models credential')
        const ref = requireMediaProviderRef(this.ownerContext, next.providerId, next.baseUrl)
        return { ...next, version: '1', credential: ref }
      }
      if (apiKey === undefined) {
        if (!prior || prior.providerId !== undefined || prior.baseUrl !== next.baseUrl) {
          throw new MediaError('MEDIA_SETTINGS_KEY_REQUIRED', 'Enter an API key for a new connection or provider origin')
        }
        return { ...prior, ...next }
      }
      const credential = credentialKey(credentialScope, `key-${randomUUID()}`)
      records.set(credential, apiKey)
      return { ...next, version: '1', credential }
    })
    const candidate = validateRoster({ connections, models: edit.models, defaults: edit.defaults }, this.config.maxAssetBytes)
    const changed = before.roster.connections.filter((connection) => {
      const next = candidate.connections.get(connection.id)
      return !next || digest(connection) !== digest(next)
    })
    this.editing = true
    const stored: CredentialKey[] = []
    const attempt = { patchStarted: false }
    try {
      for (const [key, value] of records) {
        await this.ownerContext.credentials.modifyRecord(key, () => Promise.resolve({ kind: 'api-key', key: value }))
        stored.push(key)
      }
      await target.editor.edit(target.entry, (current) => {
        assertRevision()
        this.withStorage(() => {
          for (const connection of changed) {
            if (this.ledger.hasRecoverableConnection(connection.id, connectionVersion(connection))) {
              throw new MediaError('MEDIA_SETTINGS_CONNECTION_IN_USE', 'Wait for pending tasks or finish their downloads before changing this connection')
            }
          }
        })
        for (const connection of changed) this.changingConnections.set(connection.id, connectionVersion(connection))
        attempt.patchStarted = true
        return { ...current, ...candidate.roster }
      })
    } catch (cause) {
      // After handing off the patch, an I/O failure can hide the edit's outcome. Keep referenced records recoverable.
      if (!attempt.patchStarted) {
        for (const key of stored) {
          await this.ownerContext.credentials.deleteRecord(key).catch(() => {
            this.ctx.logger('media-generation').warn('Could not remove an unused media credential record')
          })
        }
      }
      if (cause instanceof MediaError) throw cause
      throw new MediaError('MEDIA_SETTINGS_SAVE_FAILED', 'Reload the media settings to check whether the save applied', { cause })
    } finally {
      this.changingConnections.clear()
      this.editing = false
    }
  }

  /**
   * Check whether the validated roster can perform one of the requested operations.
   * @param operations - operations to match, or none to match any.
   * @returns whether the roster names an eligible model, without resolving a credential.
   */
  hasConfiguredOperation(...operations: MediaOperation[]): boolean {
    if (this.invalidConfig) return false
    return [...this.runtimeRoster().models.values()].some(model =>
      operations.length === 0 || operations.some(operation => model.operations.includes(operation)))
  }

  /** Decode a frozen media request from durable consumer storage.
   * @param value - persisted request payload.
   * @returns the validated request.
   */
  decodeSpec(value: unknown): MediaSpec { return storedSpecSchema.parse(value) }

  private assertValidRoster(): void {
    if (this.invalidConfig) throw new MediaError('MEDIA_UNAVAILABLE', 'Review the media configuration before generating')
  }

  private findConnection(spec: MediaSpec): ActiveConnection | undefined {
    // Profiles may already use any textual ID. The frozen version distinguishes the legacy and projected connections.
    const configured = this.configured.connections.get(spec.connectionId)
    if (configured && connectionVersion(configured) === spec.connectionVersion) return configured
    const projected = this.runtimeRoster().connections.get(spec.connectionId)
    if (projected?.version === spec.connectionVersion) return projected
    return undefined
  }

  private requireConnection(spec: MediaSpec): ActiveConnection {
    const connection = this.findConnection(spec)
    if (!connection) throw new MediaError('MEDIA_UNAVAILABLE', 'The original media connection has changed or is unavailable')
    if ('credential' in connection && connection.providerId !== undefined) {
      const ref = requireMediaProviderRef(this.ownerContext, connection.providerId, connection.baseUrl)
      if (ref !== connection.credential) {
        throw new MediaError('MEDIA_SETTINGS_PROVIDER_CHANGED', 'Reload media settings and select the provider again')
      }
    }
    return connection
  }

  /** Check an authenticated Workspace selection before accessing its objects.
   * @param scope - authenticated owner and requested Workspace.
   */
  checkScope(scope: MediaScope): void {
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
   * @returns model configuration entries, projected display names when supplied, and operation defaults.
   */
  listModels(scope: MediaScope, operation?: MediaOperation): {
    models: (Omit<Model, 'connectionId'> & { readonly name?: string })[]
    defaults: Record<string, string>
  } {
    this.checkScope(scope)
    this.assertValidRoster()
    const { models, defaults } = this.runtimeRoster()
    return {
      models: [...models.values()].filter(model => !operation || model.operations.includes(operation))
        .map(({ connectionId: _connectionId, projected: _projected, ...model }) => structuredClone(model)),
      defaults: { ...defaults },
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
    this.assertValidRoster()
    const { defaults, models } = this.runtimeRoster()
    const id = request.modelConfigId ?? defaults[request.operation]
    const model = id === undefined ? undefined : models.get(id)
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
    const connection = model.projected ?? this.configured.connections.get(model.connectionId)
    if (connection === undefined) throw new MediaError('MEDIA_UNAVAILABLE', 'The media connection is not configured')
    const spec = { operation: request.operation, model: model.model, connectionId: connection.id,
      connectionVersion: connectionVersion(connection), prompt: request.prompt, options: options.data,
      ...(request.input === undefined ? {} : { input: request.input }) }
    if (connection.providerId !== undefined) this.requireConnection(spec)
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
    this.assertValidRoster()
    if (this.changingConnections.get(spec.connectionId) === spec.connectionVersion) {
      throw new MediaError('MEDIA_CONFLICT', 'The media connection is being changed')
    }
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

  /** Read a submission receipt without reserving another task.
   * @param scope - authenticated Workspace owner.
   * @param operationId - client operation key used for the original submission.
   * @returns the authorized task, or undefined when no reservation currently exists.
   */
  findSubmission(scope: MediaScope, operationId: string): MediaTask | undefined {
    this.checkScope(scope)
    return this.withStorage(() => {
      const task = this.ledger.findSubmission(scope, operationId)
      return task === undefined ? undefined : this.ledger.view(task)
    })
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
   * Check whether this Workspace has any saved media tasks.
   * @param scope - authenticated Workspace owner.
   * @returns whether a saved task belongs to this scope.
   */
  hasTasks(scope: MediaScope): boolean {
    this.checkScope(scope)
    return this.withStorage(() => this.ledger.hasTasks(scope))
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
      if (record.state === 'remote_running' && this.findConnection(record.spec)?.remoteCancellation) {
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
