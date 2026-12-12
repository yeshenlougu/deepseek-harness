/** Client registrations for media tool cards and model capabilities. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { MEDIA_NS, mediaDictionaries } from './MediaLocale.ts'
import { MediaModels, type MediaModelsInjected } from './MediaModels.tsx'
import { createMediaReads } from './MediaRead.ts'
import { MediaToolRow, mediaTools, type MediaToolInjected } from './MediaToolRow.tsx'
import { mediaRequests } from './MediaRequests.ts'

/** Client services required to register contributions. */
export const inject = ['locale', 'resources', 'slots']

/**
 * Bind media contributions to their owning slot lifetimes.
 * @param ctx - Client plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(MEDIA_NS, mediaDictionaries))
  const allowRecovery = location.protocol === 'https:' || location.protocol === 'http:' || location.protocol === 'dsh-app:'
  const reads = createMediaReads(mediaRequests)
  const t = ctx.locale.bind(MEDIA_NS)
  ctx.effect(() => ctx.resources.register(reads.task))
  ctx.effect(() => ctx.resources.register(reads.settings))
  const task: MediaToolInjected = { refresh: reads.refresh, recoverTask: mediaRequests.recoverTask, allowRecovery }
  const models: MediaModelsInjected = { refresh: reads.refresh, saveSettings: mediaRequests.saveSettings, allowEditing: allowRecovery }
  ctx.slots.inject('tool.call.toolview', function* () {
    for (const key of mediaTools) yield ctx.slots.register({ name: 'tool.call.toolview', key, locale: MEDIA_NS, inject: () => task }, MediaToolRow)
  })
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'media-generation', order: 20, locale: MEDIA_NS, label: () => t('models.title'), inject: () => models,
  }, MediaModels))
}
