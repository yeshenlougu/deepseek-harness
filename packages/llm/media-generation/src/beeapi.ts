/** BeeAPI's OpenAI-compatible image and asynchronous video HTTP adapter. */
import { Buffer } from 'node:buffer'
import { MediaError } from './errors.ts'
import type { MediaBytes, MediaProvider, MediaResult, MediaSpec } from './types.ts'

/** Host-only connection settings for the BeeAPI HTTP adapter. */
export interface BeeApiConfig {
  /** API site origin without `/v1`; cleartext HTTP is limited to loopback IPs. */
  readonly baseUrl: string
  /** Resolve the active secret before each authenticated request. */
  readonly apiKey: () => string | Promise<string>
  /** Maximum bytes per input or output, before any base64 encoding. */
  readonly maxBytes: number
  /** Exact HTTPS origins allowed for credential-free result downloads. */
  readonly downloadOrigins: readonly string[]
  /** Enable DELETE only for a channel known to support remote cancellation. */
  readonly remoteCancellation: boolean
  /** Override the Host's HTTP transport. */
  readonly fetch?: typeof fetch
}

const METADATA_BYTES = 64 * 1024
const imageExtensions = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpeg'], ['image/webp', 'webp'],
])

const rejectedStatuses = new Set([400, 401, 403, 404, 405, 413, 415, 422])

function origin(value: string, loopback: boolean): URL {
  const url = URL.parse(value)
  if (!url || url.href !== `${url.origin}/` || (url.protocol !== 'https:' && !(
    loopback && url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === '[::1]')
  ))) {
    throw new MediaError('MEDIA_BAD_REQUEST', 'Configure a BeeAPI HTTPS origin without a path, query, credentials, or fragment')
  }
  return url
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function taskId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(value)) {
    throw new MediaError('MEDIA_PROVIDER_FAILED', 'BeeAPI returned an invalid video task identifier')
  }
  return value
}

async function discard(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined)
}

async function readBody(response: Response, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await discard(response)
    throw new MediaError('MEDIA_PROVIDER_FAILED', 'BeeAPI response exceeds its byte limit')
  }
  if (!response.body) throw new MediaError('MEDIA_PROVIDER_FAILED', 'BeeAPI response is missing its body')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) return Buffer.concat(chunks, size)
      size += value.byteLength
      if (size > maxBytes) throw new MediaError('MEDIA_PROVIDER_FAILED', 'BeeAPI response exceeds its byte limit')
      if (value.byteLength) chunks.push(value)
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    if (signal.aborted) signal.throwIfAborted()
    if (error instanceof MediaError) throw error
    throw new MediaError('MEDIA_PROVIDER_FAILED', 'Could not read the BeeAPI response', { cause: error })
  } finally {
    reader.releaseLock()
  }
}

async function json(response: Response, maxBytes: number, signal: AbortSignal): Promise<Record<string, unknown>> {
  const bytes = await readBody(response, maxBytes, signal)
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch (error) {
    throw new MediaError('MEDIA_PROVIDER_FAILED', 'BeeAPI returned invalid JSON', { cause: error })
  }
  const result = object(value)
  if (!result) throw new MediaError('MEDIA_PROVIDER_FAILED', 'BeeAPI did not return a JSON object')
  return result
}

function decodeImage(encoded: string, format: string, maxBytes: number): MediaResult {
  const padding = encoded.endsWith('==') ? 2 : Number(encoded.endsWith('='))
  if (encoded.length === 0 || encoded.length % 4 !== 0 || encoded.length / 4 * 3 - padding > maxBytes) {
    throw new MediaError('MEDIA_PROVIDER_FAILED', 'BeeAPI returned invalid or oversized base64 image data')
  }
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.toString('base64') !== encoded) {
    throw new MediaError('MEDIA_PROVIDER_FAILED', 'BeeAPI returned invalid base64 image data')
  }
  return { kind: 'bytes', value: { bytes, mime: `image/${format}` } }
}

function requiredImage(input: MediaBytes | undefined, maxBytes: number): MediaBytes {
  if (!input || !imageExtensions.has(input.mime) || input.bytes.byteLength === 0 || input.bytes.byteLength > maxBytes) {
    throw new MediaError('MEDIA_PROVIDER_REJECTED', 'BeeAPI requires a supported input image within the size limit')
  }
  return input
}

function submitRequest(spec: MediaSpec, input: MediaBytes | undefined, maxBytes: number): { path: string; body: BodyInit } {
  const { model, prompt, options, operation } = spec
  const { size, format, ratio, resolution, seconds } = options
  let fields: Record<string, string | number | undefined>
  switch (operation) {
    case 'image.generate': case 'image.edit':
      fields = { model, prompt, n: 1, size, output_format: format, aspect_ratio: ratio, resolution }
      break
    case 'video.generate': case 'video.from_image':
      fields = { model, prompt, seconds, size, ratio, resolution }
      break
  }
  const metadata = JSON.stringify(fields)
  if (Buffer.byteLength(metadata) > METADATA_BYTES) {
    throw new MediaError('MEDIA_PROVIDER_REJECTED', 'BeeAPI request metadata exceeds its byte limit')
  }
  switch (operation) {
    case 'image.generate': return { path: '/v1/images/generations', body: metadata }
    case 'image.edit': {
      const image = requiredImage(input, maxBytes)
      const form = new FormData()
      for (const [name, value] of Object.entries(fields)) {
        if (value !== undefined) form.set(name, String(value))
      }
      form.set('image', new Blob([Uint8Array.from(image.bytes)], { type: image.mime }), `source.${imageExtensions.get(image.mime)}`)
      return { path: '/v1/images/edits', body: form }
    }
    case 'video.generate': return { path: '/v1/videos', body: metadata }
    case 'video.from_image': {
      const image = requiredImage(input, maxBytes)
      const input_reference = { image_url: `data:${image.mime};base64,${Buffer.from(image.bytes).toString('base64')}` }
      return { path: '/v1/videos', body: JSON.stringify({ ...fields, input_reference }) }
    }
  }
}

/**
 * Create an adapter that never retries or follows redirects. Only
 * `MEDIA_PROVIDER_REJECTED` guarantees that a submission was not accepted.
 * @param config - API origin, credential resolver, media limits, and enabled channel capabilities.
 * @returns a provider bound to the configured connection.
 */
export function createBeeApiProvider(config: BeeApiConfig): MediaProvider {
  const base = origin(config.baseUrl, true)
  const allowed = new Set(config.downloadOrigins.map(value => origin(value, false).origin))
  const maxBytes = config.maxBytes
  const imageResponseBytes = Math.ceil(maxBytes / 3) * 4 + METADATA_BYTES
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || !Number.isSafeInteger(imageResponseBytes)) {
    throw new MediaError('MEDIA_BAD_REQUEST', 'Configure a positive integer BeeAPI byte limit')
  }
  const fetcher = config.fetch ?? fetch

  function downloadUrl(value: string): URL {
    const url = URL.parse(value)
    if (!url || url.protocol !== 'https:' || !allowed.has(url.origin) || url.username || url.password || url.hash) {
      throw new MediaError('MEDIA_PROVIDER_FAILED', 'BeeAPI result URL does not match an allowed HTTPS download origin')
    }
    return url
  }

  async function request(url: URL, signal: AbortSignal, method: 'GET' | 'POST' | 'DELETE', api: boolean, body?: BodyInit): Promise<Response> {
    signal.throwIfAborted()
    const headers = new Headers()
    if (api) {
      try {
        const key = await config.apiKey()
        if (!/^[!-~]+$/.test(key)) throw new Error('Invalid bearer credential')
        headers.set('Authorization', `Bearer ${key}`)
      } catch (error) {
        if (signal.aborted) signal.throwIfAborted()
        throw new MediaError(method === 'POST' ? 'MEDIA_PROVIDER_REJECTED' : 'MEDIA_PROVIDER_FAILED', 'Could not resolve the BeeAPI credential', { cause: error })
      }
    }
    if (typeof body === 'string') headers.set('Content-Type', 'application/json')
    let response: Response
    signal.throwIfAborted()
    try {
      response = await fetcher(url, { method, headers, body: body ?? null, redirect: 'error', signal })
    } catch (error) {
      if (signal.aborted) signal.throwIfAborted()
      throw new MediaError('MEDIA_PROVIDER_FAILED', 'Could not complete the BeeAPI HTTP request', { cause: error })
    }
    if (signal.aborted || response.redirected || !response.ok) {
      await discard(response)
      signal.throwIfAborted()
      const rejected = method === 'POST' && !response.redirected && rejectedStatuses.has(response.status)
      throw new MediaError(rejected ? 'MEDIA_PROVIDER_REJECTED' : 'MEDIA_PROVIDER_FAILED', `BeeAPI HTTP request failed (status ${response.status})`)
    }
    return response
  }

  async function media(response: Response, signal: AbortSignal, video: boolean): Promise<MediaBytes> {
    const mime = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
    if (response.status !== 200 || !mime || !(video ? mime === 'video/mp4' : imageExtensions.has(mime))) {
      await discard(response)
      throw new MediaError('MEDIA_PROVIDER_FAILED', 'BeeAPI returned an incomplete or unsupported media response')
    }
    const bytes = await readBody(response, maxBytes, signal)
    if (!bytes.length) throw new MediaError('MEDIA_PROVIDER_FAILED', 'BeeAPI returned an empty media response')
    return { bytes, mime }
  }

  return {
    async submit(spec, input, signal) {
      const { path, body } = submitRequest(spec, input, maxBytes)
      const response = await request(new URL(path, base), signal, 'POST', true, body)
      if (spec.operation === 'video.generate' || spec.operation === 'video.from_image') {
        const result = await json(response, METADATA_BYTES, signal)
        return { kind: 'remote', id: taskId(result.id) }
      }
      const result = await json(response, imageResponseBytes, signal)
      const image = Array.isArray(result.data) && result.data.length === 1 ? object(result.data[0]) : undefined
      if (typeof image?.b64_json === 'string') return decodeImage(image.b64_json, spec.options.format ?? 'png', maxBytes)
      if (typeof image?.url === 'string') return { kind: 'url', url: downloadUrl(image.url).href }
      throw new MediaError('MEDIA_PROVIDER_FAILED', 'BeeAPI did not return a single image result')
    },
    async query(id, signal) {
      const response = await request(new URL(`/v1/videos/${taskId(id)}`, base), signal, 'GET', true)
      const { status } = await json(response, METADATA_BYTES, signal)
      switch (status) {
        case 'queued': case 'in_progress': return 'pending'
        case 'completed': return 'succeeded'
        case 'failed': return 'failed'
        case 'cancelled': case 'canceled': return 'cancelled'
        default: throw new MediaError('MEDIA_PROVIDER_FAILED', 'BeeAPI returned an unrecognized video task status')
      }
    },
    async fetchRemote(id, signal) {
      const response = await request(new URL(`/v1/videos/${taskId(id)}/content`, base), signal, 'GET', true)
      return media(response, signal, true)
    },
    async fetchUrl(url, signal) {
      return media(await request(downloadUrl(url), signal, 'GET', false), signal, false)
    },
    ...(config.remoteCancellation && {
      async cancel(id: string, signal: AbortSignal) {
        await discard(await request(new URL(`/v1/videos/${taskId(id)}`, base), signal, 'DELETE', true))
      },
    }),
  }
}
