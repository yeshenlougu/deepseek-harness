/** JSON fields shared by the authenticated media settings editor and its Host route. */
import { z } from 'zod'
import { operationSchema, optionsSchema } from './schema.ts'

const identifier = z.string().min(1)
const connectionFields = {
  id: identifier,
  baseUrl: z.string(),
  providerId: identifier.optional(),
  downloadOrigins: z.array(z.string()),
  remoteCancellation: z.boolean(),
}
const model = z.strictObject({
  id: identifier,
  connectionId: identifier,
  model: identifier,
  operations: z.array(operationSchema).min(1),
  sizes: z.array(z.string()),
  formats: z.array(optionsSchema.shape.format.unwrap()),
  seconds: z.array(optionsSchema.shape.seconds.unwrap()),
  ratios: z.array(z.string()),
  resolutions: z.array(z.string()),
})
const roster = {
  models: z.array(model),
  defaults: z.partialRecord(operationSchema, identifier),
}
const revision = z.string().regex(/^[a-f0-9]{64}$/)

/** A full roster edit with at most one new key for each connection. */
export const mediaSettingsEditSchema = z.strictObject({
  ...roster,
  revision,
  connections: z.array(z.strictObject({
    ...connectionFields,
    apiKey: z.string().min(1).max(8_192).regex(/^[\x21-\x7e]+$/).optional(),
  })),
})

const providerChoice = z.strictObject({
  id: identifier,
  name: z.string(),
  baseUrl: z.string(),
  models: z.array(z.strictObject({ id: identifier, name: z.string() })),
})

/** Public routing metadata for the owner’s provider and model picker. */
export type MediaProviderChoice = z.infer<typeof providerChoice>

/** The projected roster exposes credential presence, never the reference or value. */
export const mediaSettingsViewSchema = z.strictObject({
  ...roster,
  revision,
  writable: z.boolean(),
  modelProviders: z.array(providerChoice).optional(),
  connections: z.array(z.strictObject({ ...connectionFields, keyConfigured: z.boolean() })),
})

/** Staged settings accepted at the Host route. */
export type MediaSettingsEdit = z.infer<typeof mediaSettingsEditSchema>
/** Profile-scoped settings with credential presence only. */
export type MediaSettingsView = z.infer<typeof mediaSettingsViewSchema>
