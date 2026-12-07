/** Validation of the versioned SQLite task payload at the durable read boundary. */
import { z } from 'zod'

/** The four admitted generation operations. */
export const operationSchema = z.enum(['image.generate', 'image.edit', 'video.generate', 'video.from_image'])

/** The normalized options shared by model resolution and durable requests. */
export const optionsSchema = z.strictObject({
  size: z.string().min(1).optional(),
  format: z.enum(['png', 'jpeg', 'webp']).optional(),
  seconds: z.number().int().positive().optional(),
  ratio: z.string().min(1).optional(),
  resolution: z.string().min(1).optional(),
})

/** Parsed payload of a version-one task record. */
export const recordSchema = z.object({
  spec: z.object({
    operation: operationSchema,
    model: z.string(),
    connectionId: z.string(),
    connectionVersion: z.string(),
    prompt: z.string(),
    options: optionsSchema,
    input: z.string().optional(),
  }),
  state: z.enum(['queued', 'submitting', 'submission_unknown', 'remote_running', 'fetching', 'succeeded', 'failed', 'cancelling', 'cancelled']),
  reference: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('remote'), id: z.string() }),
    z.object({ kind: z.literal('url'), url: z.string() }),
  ]).optional(),
  failure: z.object({
    code: z.string(),
    stage: z.enum(['queued', 'submitting', 'submission_unknown', 'remote_running', 'fetching', 'succeeded', 'failed', 'cancelling', 'cancelled']),
    action: z.enum(['check_provider', 'retry_fetch', 'review_configuration', 'none']),
  }).optional(),
  cancelRequest: z.enum(['queued', 'sent_or_unknown']).optional(),
  attempts: z.number().int().nonnegative(),
  nextAt: z.number().int().nonnegative(),
})

/** The strict frozen media request saved by durable consumers. */
export const storedSpecSchema = recordSchema.shape.spec.strict()
