import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import remote from '@deepseek-ai/dsh-requirements-pipeline/remote'
import type { PipelineState } from '../types.ts'
import { registerPipelineConversation } from './conversation.tsx'
import { en, NS, zh } from './locale.ts'
import { PipelineIcon, PipelinePage } from './page.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface ResourceProtocolMap { 'requirements-pipeline': PipelineState }
}

/** Services needed before mounting the generated Remote. */
export const inject = ['remote']

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    signal.addEventListener('abort', () => { resolve() }, { once: true })
  })
}

function register(ctx: Context): void {
  const api = ctx.remote.requirementsPipeline
  const sessions = ctx.get('sessions') as ISessions
  const t = ctx.locale.bind(NS)
  const lifetime = new AbortController()
  const refreshers = new Set<() => void>()
  const refresh = () => { for (const restart of refreshers) restart() }
  ctx.effect(() => () => { lifetime.abort() }, 'requirements pipeline navigation')
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'requirements pipeline locale')
  ctx.effect(() => ctx.resources.register({
    protocol: 'requirements-pipeline',
    async *open(_address, { signal }) {
      while (!signal.aborted) {
        const restart = new AbortController()
        const refreshStream = () => { restart.abort() }
        const active = AbortSignal.any([signal, restart.signal])
        refreshers.add(refreshStream)
        try {
          for await (const value of api.followBoard(active)) {
            if (active.aborted) break
            yield { ok: true, value }
          }
        } catch (error) {
          if (!active.aborted) ctx.logger.warn('requirements-pipeline: snapshot stream ended', error)
        } finally {
          if (active.aborted) refreshers.delete(refreshStream)
        }
        if (active.aborted) continue
        try {
          yield { ok: false, error: new RemoteError('gateway/internal', 'Requirements pipeline updates stopped.', {}) }
          await waitForAbort(active)
        } finally {
          refreshers.delete(refreshStream)
        }
      }
    },
  }), 'requirements pipeline snapshot provider')
  const id = 'requirements-pipeline' as MainPanelId
  // Wait for the stock chat adapters without making the board depend on them.
  ctx.inject(['contextMenus', 'conversation', 'sidebarRight', 'sidebarRightTabs'], (scope) => {
    registerPipelineConversation(scope, () => { ctx.layout.selectPanel(id) })
  })
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: id, locale: NS,
    inject: () => ({ refresh, onExit: () => { ctx.layout.selectPanel(null) }, commands: {
      activity: api.activity, history: api.history, runDetail: api.runDetail,
      documentHistory: api.documentHistory, documentRevision: api.documentRevision, linkChangeRequest: api.linkChangeRequest,
      refreshEvidence: api.refreshEvidence,
      modelCatalog: api.modelCatalog, saveRole: api.saveRole,
      saveWorkflow: api.saveWorkflow, setDefaultWorkflow: api.setDefaultWorkflow, disableWorkflow: api.disableWorkflow,
      migrateWorkflow: api.migrateWorkflow, simulateWorkflow: api.simulateWorkflow, decideHuman: api.decideHuman,
      pauseAutomation: api.pauseAutomation, startRegistered: api.startRegistered,
      previewCreation: api.previewCreation, importRequirements: api.importRequirements,
      createMilestone: api.createMilestone, setRepositories: api.setRepositories,
      createWithAnalysis: api.createWithAnalysis, previewAnalysis: api.previewAnalysis, removeRequirement: api.removeRequirement,
      setDefaults: api.setDefaults, setConcurrency: api.setConcurrency, setWorkflowDiagram: api.setWorkflowDiagram,
      addSchedule: api.addSchedule, removeSchedule: api.removeSchedule,
      setStageAutomatic: api.setStageAutomatic,
      setPriority: api.setPriority, setAutoExcluded: api.setAutoExcluded,
      addCriterion: api.addCriterion, block: api.block, review: api.review,
      openDesignDiscussion: api.openDesignDiscussion, readDocument: api.readDocument, saveDocument: api.saveDocument,
      previewRollback: api.previewRollback, prepareRollbackGit: api.prepareRollbackGit, rollbackStage: api.rollbackStage,
      saveTemplate: api.saveTemplate, bindRole: api.bindRole, invoke: api.invoke,
      discover: api.discover, register: api.register, inspect: api.inspect, fetch: api.fetch, change: api.change,
      openSession: async (id: string) => {
        const sessionId = id as SessionId
        const grouped = await api.groupSession(sessionId)
        if (!grouped.ok) throw grouped.error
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
  const ui = ctx.inject(['remote:requirementsPipeline', 'locale', 'slots', 'resources', 'sessions', 'uiWorkspace', 'layout'], register)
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
