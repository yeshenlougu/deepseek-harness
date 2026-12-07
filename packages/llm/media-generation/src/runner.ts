/** Serial execution of paid requests and recoverable provider reads. */
import { MediaError } from './errors.ts'
import type { MediaLedger, StoredTask, TaskRecord } from './ledger.ts'
import type { MediaBytes, MediaProvider, MediaResult, MediaSpec } from './types.ts'

interface RunnerOptions {
  readonly intervalMs: number
  readonly timeoutMs: number
  readonly maxAttempts: number
  readonly maxBytes: number
  readonly provider: (spec: MediaSpec) => Promise<MediaProvider>
  readonly preflight: (task: StoredTask) => MediaBytes | undefined
  readonly onFailure: (error: MediaError) => void
}

function verified(value: MediaBytes, spec: MediaSpec, maxBytes: number): MediaBytes {
  const { bytes, mime } = value
  const ascii = (start: number, end: number): string => String.fromCharCode(...bytes.subarray(start, end))
  const image = mime === 'image/png' && bytes[0] === 137 && ascii(1, 8) === 'PNG\r\n\x1a\n'
    || mime === 'image/jpeg' && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    || mime === 'image/webp' && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP'
  const video = mime === 'video/mp4' && ascii(4, 8) === 'ftyp'
  if (bytes.length > maxBytes || !(spec.operation.startsWith('image.') ? image : video)) {
    throw new MediaError('MEDIA_ASSET_INVALID', 'The provider returned unsupported or oversized media')
  }
  return value
}

/** Owns the serial driver and stops it before the ledger closes. */
export class MediaRunner {
  private readonly lifetime = new AbortController()
  private timer: NodeJS.Timeout | undefined
  private running: Promise<void> | undefined
  private failure: MediaError | undefined

  constructor(private readonly ledger: MediaLedger, private readonly options: RunnerOptions) {}

  /** Reject new work after shutdown or an untrusted ledger outcome. */
  assertAvailable(): void {
    if (this.failure) throw this.failure
    this.lifetime.signal.throwIfAborted()
  }

  /**
   * Stop execution when durable state cannot be trusted.
   * @param cause - failed durable operation or unexpected execution error.
   * @returns the failure returned to callers until restart.
   */
  quarantine(cause: unknown): MediaError {
    if (!this.failure) {
      this.failure = new MediaError('MEDIA_STORAGE_UNAVAILABLE', 'Media execution stopped. Restart the Host to check the stored task outcomes.', { cause })
      this.lifetime.abort(this.failure)
      clearTimeout(this.timer)
      this.options.onFailure(this.failure)
    }
    return this.failure
  }

  /** Schedule a wakeup without overlapping another ledger step. */
  wake(): void {
    if (this.running || this.lifetime.signal.aborted) return
    clearTimeout(this.timer)
    this.timer = undefined
    this.running = this.drain().catch((error: unknown) => { this.quarantine(error) }).finally(() => {
      this.running = undefined
      if (this.lifetime.signal.aborted) return
      try {
        const [next] = this.ledger.pending(1)
        if (next) {
          this.timer = setTimeout(() => { this.wake() }, Math.max(0, next.record.nextAt - Date.now()))
          this.timer.unref()
        }
      } catch (error) {
        this.quarantine(error)
      }
    })
  }

  /** Cancel in-flight I/O and wait for accepted work to settle. */
  async stop(): Promise<void> {
    this.lifetime.abort()
    clearTimeout(this.timer)
    await this.running
  }

  private async drain(): Promise<void> {
    while (!this.lifetime.signal.aborted) {
      const [task] = this.ledger.pending(1)
      if (!task || task.record.nextAt > Date.now()) return
      await this.step(task)
    }
  }

  private step(task: StoredTask): Promise<void> | void {
    switch (task.record.state) {
      case 'queued': return this.submit(task)
      case 'submitting':
        if (!this.ledger.publish(task)) this.fail(task, 'MEDIA_SUBMISSION_UNKNOWN', 'check_provider', 'submission_unknown')
        return
      case 'fetching':
        if (!this.ledger.publish(task)) return this.readProvider(task)
        return
      case 'remote_running': case 'cancelling': return this.readProvider(task)
      case 'submission_unknown': case 'succeeded': case 'failed': case 'cancelled':
        throw new MediaError('MEDIA_STORAGE_UNAVAILABLE', 'The media queue returned a completed task')
    }
  }

  private signal(): AbortSignal {
    return AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(this.options.timeoutMs)])
  }

  private async submit(task: StoredTask): Promise<void> {
    const { spec } = task.record
    let provider: MediaProvider
    let input: MediaBytes | undefined
    try {
      provider = await this.options.provider(spec)
      this.lifetime.signal.throwIfAborted()
      input = this.options.preflight(task)
    } catch (error) {
      if (this.lifetime.signal.aborted) return
      if (!(error instanceof MediaError)) throw error
      this.fail(task, error.code, 'review_configuration')
      return
    }
    const record = { ...task.record, state: 'submitting' as const }
    if (!this.ledger.transition(task, record)) return
    const submitting = { ...task, record }
    let result: MediaResult
    try {
      result = await provider.submit(spec, input, this.signal())
    } catch (error) {
      if (this.lifetime.signal.aborted) return
      if (error instanceof MediaError && error.code === 'MEDIA_PROVIDER_REJECTED') this.fail(submitting, error.code, 'none')
      else this.fail(submitting, 'MEDIA_SUBMISSION_UNKNOWN', 'check_provider', 'submission_unknown')
      return
    }
    if (result.kind !== 'bytes') {
      this.ledger.transition(submitting, { ...record, state: result.kind === 'remote' ? 'remote_running' : 'fetching', reference: result })
      return
    }
    let value: MediaBytes
    try {
      value = verified(result.value, spec, this.options.maxBytes)
    } catch (error) {
      if (!(error instanceof MediaError)) throw error
      this.fail(submitting, error.code, 'none')
      return
    }
    this.stageAndPublish(submitting, value)
  }

  private stageAndPublish(task: StoredTask, value: MediaBytes): void {
    this.ledger.stage(task, value)
    if (!this.ledger.publish(task)) throw new MediaError('MEDIA_STORAGE_UNAVAILABLE', 'Staged asset cannot be published')
  }

  private async readProvider(task: StoredTask): Promise<void> {
    const { record } = task
    const { reference } = record
    if (!reference) throw new MediaError('MEDIA_STORAGE_UNAVAILABLE', 'Recoverable media task has no provider reference')
    let provider: MediaProvider
    try {
      provider = await this.options.provider(record.spec)
      this.lifetime.signal.throwIfAborted()
    } catch (error) {
      if (this.lifetime.signal.aborted) return
      if (!(error instanceof MediaError)) throw error
      this.fail(task, error.code, 'review_configuration')
      return
    }
    const signal = this.signal()
    if (record.state === 'fetching') {
      let value: MediaBytes
      try {
        value = verified(await (reference.kind === 'remote' ? provider.fetchRemote(reference.id, signal) : provider.fetchUrl(reference.url, signal)), record.spec, this.options.maxBytes)
      } catch (error) {
        if (this.lifetime.signal.aborted) return
        this.defer(task, 'retry_fetch', error)
        return
      }
      this.stageAndPublish(task, value)
      return
    }
    if (reference.kind !== 'remote') throw new MediaError('MEDIA_STORAGE_UNAVAILABLE', 'Polling requires a remote task identifier')
    if (record.state === 'cancelling' && record.cancelRequest === 'queued') {
      const sent = { ...record, cancelRequest: 'sent_or_unknown' as const }
      if (!this.ledger.transition(task, sent)) return
      try {
        await provider.cancel?.(reference.id, signal)
      } catch (error) {
        if (this.lifetime.signal.aborted) return
        this.defer({ ...task, record: sent }, 'check_provider', error)
      }
      return
    }
    let status: Awaited<ReturnType<MediaProvider['query']>>
    try {
      status = await provider.query(reference.id, signal)
    } catch (error) {
      if (this.lifetime.signal.aborted) return
      this.defer(task, 'check_provider', error)
      return
    }
    if (status === 'pending') this.defer(task, 'check_provider')
    if (status === 'succeeded') this.ledger.transition(task, { ...record, state: 'fetching', attempts: 0, nextAt: 0 })
    if (status === 'cancelled') this.ledger.transition(task, { ...record, state: 'cancelled' })
    if (status === 'failed') this.fail(task, 'MEDIA_PROVIDER_FAILED', 'none')
  }

  private defer(task: StoredTask, action: 'check_provider' | 'retry_fetch', error?: unknown): void {
    const attempts = task.record.attempts + 1
    const code = error instanceof MediaError ? error.code : 'MEDIA_PROVIDER_FAILED'
    if (attempts >= this.options.maxAttempts || code === 'MEDIA_ASSET_INVALID') {
      this.fail(task, code, code === 'MEDIA_ASSET_INVALID' ? 'none' : action)
    } else {
      const delay = this.options.intervalMs * Math.min(16, 2 ** (attempts - 1))
      this.ledger.transition(task, { ...task.record, attempts, nextAt: Date.now() + delay })
    }
  }

  private fail(task: StoredTask, code: string, action: NonNullable<TaskRecord['failure']>['action'], state: 'failed' | 'submission_unknown' = 'failed'): void {
    this.ledger.transition(task, { ...task.record, state, failure: { code, stage: task.record.state, action } })
  }
}
