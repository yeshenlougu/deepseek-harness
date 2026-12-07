/** Media field validation for version-one Canvas graphs, runs, and browser responses. */
import type { MediaFailure, MediaOperation, MediaOptions, MediaTaskState } from '@deepseek-ai/dsh-media-generation/types'
import { z } from 'zod'

/** Media operation types supported by Canvas graph nodes. */
export const canvasOperationSchema = z.enum(['image.generate', 'image.edit', 'video.generate', 'video.from_image'] as const satisfies readonly MediaOperation[])

/** Options stored in a Canvas node before model capability resolution. */
export const canvasOptionsSchema = z.strictObject({
  size: z.string().min(1).optional(),
  format: z.enum(['png', 'jpeg', 'webp']).optional(),
  seconds: z.number().int().positive().optional(),
  ratio: z.string().min(1).optional(),
  resolution: z.string().min(1).optional(),
}) satisfies z.ZodType<MediaOptions>

/** Media task states saved when Canvas observes an admitted task. */
export const canvasMediaState = z.enum([
  'queued', 'submitting', 'submission_unknown', 'remote_running', 'fetching', 'succeeded', 'failed', 'cancelling', 'cancelled',
] as const satisfies readonly MediaTaskState[])

/** Recovery actions recorded on failed Canvas nodes. */
export const canvasMediaAction = z.enum(['check_provider', 'retry_fetch', 'review_configuration', 'none'] as const satisfies readonly MediaFailure['action'][])
