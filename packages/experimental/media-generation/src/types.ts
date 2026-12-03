/** Media requests, durable task views, and the provider operations used by the Host. */
import type { Volatile } from '@deepseek-ai/cordis'
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Configuration synchronized to the browser. */
export interface MediaSharedConfig {
  /** Enable the optional durable Workspace canvas. */
  readonly enableCanvas: Volatile<boolean>
}

/** A generation operation independent of the provider protocol. */
export type MediaOperation = 'image.generate' | 'image.edit' | 'video.generate' | 'video.from_image'

/** A durable generation task. */
export type MediaTaskId = Branded<'MediaTaskId'>

/** An immutable, published media artifact. */
export type MediaAssetId = Branded<'MediaAssetId'>

/** Authority derived by a trusted consumer from the current principal and Workspace. */
export interface MediaScope {
  readonly workspaceId: string
  readonly actorId: string
}

/** Options after provider-independent parsing. */
export interface MediaOptions {
  readonly size?: string | undefined
  readonly format?: 'png' | 'jpeg' | 'webp' | undefined
  readonly seconds?: number | undefined
  readonly ratio?: string | undefined
  readonly resolution?: string | undefined
}

/** Inputs supplied to model selection and authorization. */
export interface MediaRequest {
  readonly operation: MediaOperation
  readonly modelConfigId?: string
  readonly prompt: string
  readonly options?: MediaOptions
  readonly input?: string
}

/** Frozen request admitted with one connection version. */
export interface MediaSpec {
  readonly operation: MediaOperation
  readonly model: string
  readonly connectionId: string
  readonly connectionVersion: string
  readonly prompt: string
  readonly options: MediaOptions
  readonly input?: string | undefined
}

/** Encoded output or source bytes and their media type. */
export interface MediaBytes {
  readonly bytes: Uint8Array
  readonly mime: string
}

/** Result of one provider submission. */
export type MediaResult =
  | { readonly kind: 'bytes'; readonly value: MediaBytes }
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'remote'; readonly id: string }

/** Channel-specific operations. Only submit creates a generation. */
export interface MediaProvider {
  /**
   * Send one generation request without automatic retries.
   * @param spec - resolved request.
   * @param input - source bytes when required by the operation.
   * @param signal - execution lifetime.
   * @returns the provider's result or retrievable reference.
   */
  submit(spec: MediaSpec, input: MediaBytes | undefined, signal: AbortSignal): Promise<MediaResult>
  /**
   * Get the current state of an existing generation.
   * @param id - provider task id.
   * @param signal - execution lifetime.
   * @returns normalized provider state.
   */
  query(id: string, signal: AbortSignal): Promise<'pending' | 'succeeded' | 'failed' | 'cancelled'>
  /**
   * Download the output of an existing provider task.
   * @param id - provider task id.
   * @param signal - execution lifetime.
   * @returns encoded media.
   */
  fetchRemote(id: string, signal: AbortSignal): Promise<MediaBytes>
  /**
   * Download an existing result from a validated provider origin.
   * @param url - provider-supplied URL.
   * @param signal - execution lifetime.
   * @returns encoded media.
   */
  fetchUrl(url: string, signal: AbortSignal): Promise<MediaBytes>
  /**
   * Ask the provider to cancel an existing task. Confirmation comes from query.
   * @param id - provider task id.
   * @param signal - execution lifetime.
   */
  cancel?(id: string, signal: AbortSignal): Promise<void>
}

/** Public artifact metadata returned after publication. */
export interface MediaAsset {
  readonly id: MediaAssetId
  readonly mime: string
  readonly size: number
}

/** State names shared by the ledger and task consumers. */
export type MediaTaskState = 'queued' | 'submitting' | 'submission_unknown' | 'remote_running' | 'fetching' | 'succeeded' | 'failed' | 'cancelling' | 'cancelled'

/** Structured task failure with the original stage and available recovery action. */
export interface MediaFailure {
  readonly code: string
  readonly stage: MediaTaskState
  readonly action: 'check_provider' | 'retry_fetch' | 'review_configuration' | 'none'
}

/** Authorized, detached task view. Provider credentials, IDs and URLs stay on the Host. */
export interface MediaTask {
  readonly id: MediaTaskId
  readonly operation: MediaOperation
  readonly state: MediaTaskState
  readonly assets: readonly MediaAsset[]
  readonly failure?: MediaFailure
  readonly updatedAt: number
}
