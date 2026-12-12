/** Read existing provider routes without exporting their credentials. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-settings'
import { credentialRef, isCredentialRefName, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import { z } from 'zod'
import { MediaError } from './errors.ts'
import type { MediaProviderChoice } from './settings-schema.ts'

const profileSchema = z.object({
  api: z.enum(['openai-responses', 'openai-completions']),
  apiKeyEnv: z.string(),
  baseURL: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  models: z.array(z.object({ id: z.string().min(1), name: z.string().optional() })).optional(),
})

type Source = {
  readonly id: string
  readonly name: string
  readonly baseUrl: string
  readonly ref: CredentialRef
  readonly models: NonNullable<z.infer<typeof profileSchema>['models']>
}

function apiOrigin(value: string | undefined): string | undefined {
  const url = value === undefined ? null : URL.parse(value)
  if (!url || url.username || url.password || url.search || url.hash || !['/', '/v1', '/v1/'].includes(url.pathname)) return undefined
  const loopback = url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)
  return url.protocol === 'https:' || loopback ? url.origin : undefined
}

function readSources(ctx: Context, providerId?: string): Source[] {
  const llm = ctx.get('llm')
  const settings = ctx.get('settings')
  if (!llm || !settings) return []
  const namespaces = settings.describe({ redactSecrets: true })
  return llm.listConfigurableProviders().flatMap((provider) => {
    if (provider.error !== undefined || (providerId !== undefined && provider.provider !== providerId)) return []
    let profile = namespaces.find(row => row.ns === provider.settingsNs)?.value
    for (const key of provider.settingsPath) {
      profile = typeof profile === 'object' && profile !== null && Object.hasOwn(profile, key) ? Reflect.get(profile, key) : undefined
    }
    const parsed = profileSchema.safeParse(profile)
    if (!parsed.success || !isCredentialRefName(parsed.data.apiKeyEnv) || Object.keys(parsed.data.headers ?? {}).length > 0) return []
    const baseUrl = apiOrigin(parsed.data.baseURL || provider.defaultBaseURL)
    if (!baseUrl) return []
    return [{
      id: provider.provider, name: provider.displayName, baseUrl,
      ref: credentialRef(parsed.data.apiKeyEnv), models: parsed.data.models ?? [],
    }]
  })
}

/**
 * Offer configured routes with valid bearer credentials and their configured model IDs.
 * @param ctx - Host that owns Models settings and credentials.
 * @returns Owner-visible choices with the route ID and endpoint, without credential references.
 */
export async function readMediaProviderChoices(ctx: Context): Promise<MediaProviderChoice[]> {
  const choices = await Promise.all(readSources(ctx).map(async ({ ref, ...source }) => {
    const credential = await ctx.credentials.describe(ref)
    if (!credential.configured) return undefined
    const models = new Map(source.models.map(model => [model.id, { id: model.id, name: model.name || model.id }]))
    if (models.size === 0) {
      const catalog = await ctx.get('llm')?.listModels(source.id).catch((error: unknown) => {
        ctx.logger('media-generation').debug('Could not list models for %s (%s)', source.id, error instanceof Error ? error.name : typeof error)
        return []
      })
      for (const model of catalog ?? []) models.set(model.id, { id: model.id, name: model.name })
    }
    return { ...source, models: [...models.values()] }
  }))
  return choices.flatMap(choice => choice !== undefined && choice.models.length > 0 ? [choice] : [])
}

/**
 * Resolve an explicit provider link against the active route and the origin the owner selected.
 * @param ctx - Host that owns Models settings.
 * @param providerId - Configured provider ID selected by the owner.
 * @param baseUrl - Exact expected media origin.
 * @returns Current provider credential reference. A missing or changed origin rejects the operation.
 */
export function requireMediaProviderRef(ctx: Context, providerId: string, baseUrl: string): CredentialRef {
  const route = readSources(ctx, providerId)[0]
  if (route?.baseUrl !== baseUrl) {
    throw new MediaError('MEDIA_SETTINGS_PROVIDER_CHANGED', 'Reload media settings and select the provider again')
  }
  return route.ref
}
