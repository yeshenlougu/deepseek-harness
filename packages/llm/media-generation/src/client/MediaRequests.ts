/** Same-origin media reads and explicit recovery of existing tasks. */
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { z } from 'zod'
import { mediaSettingsViewSchema, type MediaSettingsEdit } from '../settings-schema.ts'
import { recordSchema } from '../schema.ts'

const assetSchema = z.object({ id: z.uuid(), mime: z.string(), size: z.number().int().positive() })
const taskFields = {
  state: recordSchema.shape.state,
  assets: z.array(assetSchema),
  failure: recordSchema.shape.failure,
}

/** Logged tool result; no argument or provider fields are accepted as task coordinates. */
export const mediaReceiptSchema = z.strictObject({ taskId: z.uuid(), ...taskFields })
const taskSchema = z.object({ id: z.uuid(), ...taskFields })
const cancelSchema = z.object({ disposition: z.enum(['cancelled', 'pending', 'unavailable', 'settled']) })

/** Parsed task receipt used for offline presentation. */
export type MediaReceipt = z.infer<typeof mediaReceiptSchema>
/** Parsed task response; only the browser's required public fields survive parsing. */
export type MediaTaskView = z.infer<typeof taskSchema>
/** A safe failure class for HTTP reads or recovery. */
export type MediaRequestFailure = 'denied' | 'unavailable'
type MediaResponse<T> = { readonly kind: 'success'; readonly value: T } | { readonly kind: MediaRequestFailure }
type CancelDisposition = z.infer<typeof cancelSchema>['disposition']

function mediaURL(route: string, workspaceId: WorkspaceId, coordinates: Record<string, string> = {}): string {
  return `api/media.${route}?${new URLSearchParams({ workspaceId, ...coordinates })}`
}

/**
 * Address only the DSH asset route; never dereference provider URLs in the browser.
 * @param workspaceId - workspace supplied by Client scope.
 * @param assetId - published asset returned by the authorized task read.
 * @param download - request attachment disposition instead of inline playback.
 * @returns a same-origin path.
 */
export function mediaAssetURL(workspaceId: WorkspaceId, assetId: string, download = false): string {
  return mediaURL('asset', workspaceId, { assetId, ...(download ? { download: '1' } : {}) })
}

async function request<T>(url: string, schema: z.ZodType<T>, signal: AbortSignal, write = false): Promise<MediaResponse<T>> {
  try {
    const response = await fetch(url, {
      signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      ...(write ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' } : {}),
    })
    if ([401, 403, 404].includes(response.status)) return { kind: 'denied' }
    if (!response.ok) return { kind: 'unavailable' }
    const json: unknown = await response.json()
    const parsed = schema.safeParse(json)
    return parsed.success ? { kind: 'success', value: parsed.data } : { kind: 'unavailable' }
  } catch {
    return { kind: 'unavailable' }
  }
}

async function readTask(workspaceId: WorkspaceId, taskId: string, signal: AbortSignal): Promise<MediaResponse<MediaTaskView>> {
  const result = await request(mediaURL('task', workspaceId, { taskId }), taskSchema, signal)
  if (result.kind === 'success' && result.value.id !== taskId) return { kind: 'unavailable' }
  return result
}

const settingsURL = 'api/media.settings'

function readSettings(signal: AbortSignal) {
  return request(settingsURL, mediaSettingsViewSchema, signal)
}

const saveFailure = z.object({ error: z.enum([
  'MEDIA_BAD_REQUEST', 'MEDIA_SETTINGS_INVALID', 'MEDIA_SETTINGS_ORIGIN', 'MEDIA_SETTINGS_KEY_REQUIRED',
  'MEDIA_SETTINGS_PROVIDER_CHANGED', 'MEDIA_SETTINGS_CONNECTION_IN_USE', 'MEDIA_SETTINGS_READ_ONLY', 'MEDIA_CONFLICT',
]) })
const savedSchema = z.object({ saved: z.literal(true) })

async function saveSettings(edit: MediaSettingsEdit) {
  try {
    const response = await fetch(settingsURL, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(edit),
    })
    const payload: unknown = await response.json()
    if (response.ok && savedSchema.safeParse(payload).success) return { kind: 'success' } as const
    const failure = saveFailure.safeParse(payload)
    if (failure.success) return { kind: 'invalid', code: failure.data.error } as const
  } catch (_requestFailed) {
    return { kind: 'unconfirmed' } as const
  }
  return { kind: 'unconfirmed' } as const
}

/** Recovery addresses the current task only; this client has no submission callback. */
export type MediaRecovery = 'cancel' | 'retryFetch'

async function recoverTask(
  action: MediaRecovery, workspaceId: WorkspaceId, taskId: string, signal: AbortSignal,
): Promise<MediaResponse<CancelDisposition | MediaTaskView>> {
  if (action === 'retryFetch') {
    const result = await request(mediaURL(action, workspaceId, { taskId }), taskSchema, signal, true)
    if (result.kind === 'success' && result.value.id !== taskId) return { kind: 'unavailable' }
    return result
  }
  const result = await request(mediaURL(action, workspaceId, { taskId }), cancelSchema, signal, true)
  return result.kind === 'success' ? { kind: 'success', value: result.value.disposition } : result
}

/** Narrow transport injected into Chat and Models views. */
export const mediaRequests = { readTask, readSettings, recoverTask, saveSettings }
