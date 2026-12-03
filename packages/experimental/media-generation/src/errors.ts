/** Structured failures owned by the media generation capability. */
import { HarnessError } from '@deepseek-ai/dsh-error'

/** Codes used by tools and clients to choose a recovery action. */
export type MediaErrorCode =
  | 'MEDIA_BAD_REQUEST'
  | 'MEDIA_NOT_FOUND'
  | 'MEDIA_CONFLICT'
  | 'MEDIA_UNAVAILABLE'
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
