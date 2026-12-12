/** Structured failures owned by the media generation capability. */
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Codes used by tools and clients to choose a recovery action. */
export type MediaErrorCode =
  | 'MEDIA_BAD_REQUEST'
  | 'MEDIA_NOT_FOUND'
  | 'MEDIA_CONFLICT'
  | 'MEDIA_UNAVAILABLE'
  | 'MEDIA_SETTINGS_INVALID'
  | 'MEDIA_SETTINGS_ORIGIN'
  | 'MEDIA_SETTINGS_KEY_REQUIRED'
  | 'MEDIA_SETTINGS_PROVIDER_CHANGED'
  | 'MEDIA_SETTINGS_READ_ONLY'
  | 'MEDIA_SETTINGS_CONNECTION_IN_USE'
  | 'MEDIA_SETTINGS_SAVE_FAILED'
  | 'MEDIA_STORAGE_BUSY'
  | 'MEDIA_STORAGE_UNAVAILABLE'
  | 'MEDIA_PROVIDER_REJECTED'
  | 'MEDIA_PROVIDER_FAILED'
  | 'MEDIA_SUBMISSION_UNKNOWN'
  | 'MEDIA_ASSET_INVALID'

/** Expected media generation failure with a stable code. */
export class MediaError extends HarnessError {
  declare readonly code: MediaErrorCode

  constructor(code: MediaErrorCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
  }
}
