/** Mount the opt-in canvas in the ordinary layout and sidebar. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { IconLayersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { CanvasPage } from './CanvasPage.tsx'
import { CANVAS_NS, canvasDictionaries } from './locale.ts'
import { canvasRequests } from './requests.ts'
import { registerCanvasResources } from './resources.ts'

const panel = 'media-canvas' as MainPanelId

function CanvasIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <IconLayersOutlineRegular size={size} />
}

/**
 * Register navigation, resources, and the canvas page in the caller's Client lifetime.
 * @param ctx - Client context, called only when the experimental canvas is enabled.
 */
export function registerMediaCanvasClient(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(CANVAS_NS, canvasDictionaries), 'media canvas: locale')
  registerCanvasResources(ctx)
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: panel, locale: CANVAS_NS, inject: () => ({ requests: canvasRequests }),
  }, CanvasPage)), 'media canvas: main page')
  const t = ctx.locale.bind(CANVAS_NS)
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: panel, order: 21, locale: CANVAS_NS, label: () => t('title'),
  }, CanvasIcon)), 'media canvas: navigation')
}
