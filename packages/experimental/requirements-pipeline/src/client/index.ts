import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SessionId } from '@deepseek-ai/dsh-session'
import remote from '@deepseek-ai/dsh-requirements-pipeline/remote'
import type { PipelineState } from '../types.ts'
import { en, NS, zh } from './locale.ts'
import { PipelineIcon, PipelinePage } from './page.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface ResourceProtocolMap { 'requirements-pipeline': PipelineState }
}

/** Services needed before mounting the generated Remote. */
export const inject = ['remote']

function register(ctx: Context): void {
  const api = ctx.remote.requirementsPipeline
  const sessions = ctx.get('sessions') as ISessions
  const t = ctx.locale.bind(NS)
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() }, 'requirements pipeline navigation')
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'requirements pipeline locale')
  ctx.effect(() => ctx.resources.register({
    protocol: 'requirements-pipeline',
    async *open(_address, { signal }) {
      try {
        for await (const value of api.follow(signal)) yield { ok: true, value }
      } catch (error) {
        if (signal.aborted) return
        ctx.logger.warn('requirements-pipeline: snapshot stream ended', error)
        yield await api.snapshot()
      }
    },
  }), 'requirements pipeline snapshot provider')
  const id = 'requirements-pipeline'
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: id, locale: NS,
    inject: () => ({ commands: {
      createMilestone: api.createMilestone, setRepositories: api.setRepositories,
      setStageAutomatic: api.setStageAutomatic, setMilestoneAutomation: api.setMilestoneAutomation,
      setPriority: api.setPriority, setAutoExcluded: api.setAutoExcluded,
      addCriterion: api.addCriterion, block: api.block, confirm: api.confirm,
      sendBack: api.sendBack, saveTemplate: api.saveTemplate, bindRole: api.bindRole, invoke: api.invoke,
      discover: api.discover, register: api.register, inspect: api.inspect, fetch: api.fetch, change: api.change,
      openSession: async (id: string) => {
        const sessionId = id as SessionId
        if (sessions.list.getSnapshot().byId[sessionId] === undefined) await sessions.refresh()
        lifetime.signal.throwIfAborted()
        ctx.uiWorkspace.openSession(sessionId)
      },
    } }),
  }, PipelinePage))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id, order: 15, locale: NS, label: () => t('panel'),
  }, PipelineIcon))
}

/** Mount the Remote before the slots that use it.
 * @param ctx - Client plugin owner.
 * @returns Disposer for the UI and Remote.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const unmount = await ctx.remote.$mount(remote)
  const ui = ctx.inject(['remote.requirementsPipeline', 'locale', 'slots', 'resources', 'sessions', 'uiWorkspace'], register)
  try {
    await ui
  } catch (error) {
    try { await ui.dispose() } finally { await unmount() }
    throw error
  }
  return async () => {
    try { await ui.dispose() } finally { await unmount() }
  }
}
