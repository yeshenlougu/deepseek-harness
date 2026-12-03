/** Client registrations for media tool cards and model capabilities. */
import type { Context, Fiber } from '@deepseek-ai/cordis'
import type { SyncedConfig } from '@deepseek-ai/dsh-client-config/types'
import type { MediaSharedConfig } from '../types.ts'
import { registerMediaCanvasClient } from './canvas/register.tsx'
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
 * @param config - Host-synced Canvas enablement.
 */
export function apply(ctx: Context, config: SyncedConfig<MediaSharedConfig>): void {
  ctx.effect(() => ctx.locale.register(MEDIA_NS, mediaDictionaries))
  // The Desktop document carrier strips Origin; the Host requires it on writes.
  const allowRecovery = location.protocol === 'https:' || location.protocol === 'http:'
  const reads = createMediaReads(mediaRequests)
  ctx.effect(() => ctx.resources.register(reads.task))
  ctx.effect(() => ctx.resources.register(reads.models))
  const task: MediaToolInjected = { refresh: reads.refresh, recoverTask: mediaRequests.recoverTask, allowRecovery }
  const models: MediaModelsInjected = { refresh: reads.refresh }
  ctx.slots.inject('tool.call.toolview', function* () {
    for (const key of mediaTools) yield ctx.slots.register({ name: 'tool.call.toolview', key, locale: MEDIA_NS, inject: () => task }, MediaToolRow)
  })
  ctx.slots.inject('settings.models.footer', () => ctx.slots.register({
    name: 'settings.models.footer', id: 'media-generation', locale: MEDIA_NS, inject: () => models,
  }, MediaModels))
  const enableCanvas = config.enableCanvas
  ctx.effect(() => {
    let mounted: Fiber | undefined
    let disposed = false
    let queue = Promise.resolve()
    const reconcile = (): void => {
      queue = queue.then(async () => {
        if (disposed) return
        if (enableCanvas.get() === true) {
          if (!mounted) await (mounted = ctx.plugin(registerMediaCanvasClient))
        } else if (mounted) {
          const previous = mounted
          mounted = undefined
          await previous.dispose()
        }
      }).catch((error: unknown) => { ctx.logger('media-generation').error(error) })
    }
    const unsubscribe = enableCanvas.subscribe(reconcile)
    reconcile()
    return async () => { disposed = true; unsubscribe(); await queue; await mounted?.dispose() }
  })
}
