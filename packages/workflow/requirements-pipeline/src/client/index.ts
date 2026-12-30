import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import remote from '@deepseek-ai/dsh-requirements-pipeline/remote'
import { requirementsPreset } from '../types.ts'
import type { PipelineState } from '../types.ts'
import type { BoardTarget } from './view.ts'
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

async function* followBoard(ctx: Context, signal: AbortSignal): AsyncIterable<RemoteResult<PipelineState>> {
  const stream = ctx.remote.$stream<RemoteResult<PipelineState>>({
    name: 'Requirements pipeline',
    async *open(generation) {
      try {
        for await (const value of ctx.remote.requirementsPipeline.followBoard(generation)) yield { ok: true, value }
      } catch (cause) {
        // Keep the last snapshot read-only while the Gateway waits for a new connection.
        if (!generation.aborted && !remoteErrorOf(cause)) {
          yield { ok: false, error: new RemoteError('gateway/internal', 'Pipeline connection interrupted.', {}, { cause }) }
        }
        throw cause
      }
    },
    ended: () => new RemoteError('gateway/internal', 'Pipeline updates stopped.', {}),
  })
  const stop = () => { void stream.dispose() }
  signal.addEventListener('abort', stop, { once: true })
  try {
    for await (const frame of stream) {
      if (signal.aborted) break
      if (frame.value.ok) frame.accept()
      yield frame.value
    }
  } finally {
    signal.removeEventListener('abort', stop)
    await stream.dispose()
  }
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
          yield* followBoard(ctx, active)
        } catch (cause) {
          if (active.aborted) continue
          ctx.logger.warn('requirements-pipeline: snapshot stream ended', cause)
          const error = remoteErrorOf(cause) ?? new RemoteError('gateway/internal', 'Pipeline updates stopped.', {}, { cause })
          yield { ok: false, error }
          await waitForAbort(active)
        } finally {
          refreshers.delete(refreshStream)
        }
      }
    },
  }), 'requirements pipeline snapshot provider')
  const id = 'requirements-pipeline' as MainPanelId
  let boardTarget: BoardTarget | undefined
  const getBoardTarget = () => boardTarget
  const clearBoardTarget = (opened: BoardTarget | undefined) => { if (boardTarget === opened) boardTarget = undefined }
  const startIntake = () => { ctx.uiWorkspace.startSession(undefined, { clearPreviousDraft: false, agentPreset: requirementsPreset }) }
  const openSession = async (id: string) => {
    const sessionId = id as SessionId
    const grouped = await api.groupSession(sessionId)
    if (!grouped.ok) throw grouped.error
    if (sessions.list.getSnapshot().byId[sessionId] === undefined) await sessions.refresh()
    lifetime.signal.throwIfAborted()
    ctx.uiWorkspace.openSession(sessionId)
  }
  const openBoard = (target?: BoardTarget) => {
    boardTarget = target
    ctx.layout.selectPanel(id)
  }
  const requestDraft = async (id: SessionId, instruction: string): Promise<RemoteResult<{ accepted: true }>> => {
    const session = sessions.binding(id)?.session
    if (!session) return { ok: false, error: new RemoteError('requirementsPipeline/refused', 'Open the discussion before requesting a draft.', { reason: 'discussionUnavailable' }) }
    return session.prompt([{ type: 'text', text: instruction }], 'queue', lifetime.signal)
  }
  // Wait for the stock chat adapters without making the board depend on them.
  ctx.inject(['contextMenus', 'conversation', 'sidebarRight', 'sidebarRightTabs'], (scope) => {
    registerPipelineConversation(scope, openBoard, openSession, requestDraft)
  })
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: id, locale: NS,
    inject: () => ({ refresh, startIntake, getBoardTarget, clearBoardTarget, onExit: () => { ctx.layout.selectPanel(null) }, commands: {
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
      setDefaults: api.setDefaults, setConcurrency: api.setConcurrency,
      addSchedule: api.addSchedule, removeSchedule: api.removeSchedule,
      setStageAutomatic: api.setStageAutomatic,
      setPriority: api.setPriority, setAutoExcluded: api.setAutoExcluded,
      addCriterion: api.addCriterion, block: api.block, review: api.review,
      openDesignDiscussion: api.openDesignDiscussion, readDocument: api.readDocument, saveDocument: api.saveDocument,
      previewRollback: api.previewRollback, prepareRollbackGit: api.prepareRollbackGit, rollbackStage: api.rollbackStage,
      saveTemplate: api.saveTemplate, invoke: api.invoke,
      discover: api.discover, register: api.register, inspect: api.inspect, fetch: api.fetch, change: api.change,
      openSession,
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
