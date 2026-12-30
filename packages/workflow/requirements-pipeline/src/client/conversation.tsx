/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Controls capture the current Session or document. */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { Button, MarkdownText, Modal, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { closedSession, isDiscussion, openDiscussion } from '../discussions.ts'
import { nodeFor, previewDecision, publishedWorkflow } from '../graph.ts'
import { SelectField, selectItem } from './select-field.tsx'
import { nodeTitle } from './workflow-editor.ts'
import type { PipelineState, Requirement, Run, Stage } from '../types.ts'
import { workflowDocumentLimit } from '../workflow-documents.ts'
import { NS } from './locale.ts'
import { IntakeActions } from './intake.tsx'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { usePipelineAction } from './view.ts'
import type { BoardTarget, T } from './view.ts'
import css from './conversation.module.css'

const profile = 'dsh-resource://requirements-pipeline/profile'
const previewKind = 'requirements-pipeline-document'
const previewPrefix = `dsh-resource://${previewKind}/session/`

type Api = Pick<Context['remote']['requirementsPipeline'], 'runDetail' | 'resumeDiscussion' | 'endDiscussion' | 'generateDiscussionDraft'
  | 'saveDiscussionDraft' | 'adoptDiscussionDrafts' | 'finalizeDiscussion' | 'readSessionArchive'>

function selectRun(state: PipelineState | undefined, sessionId: SessionId): Run | undefined {
  return state?.runs.findLast(run => run.sessionId === sessionId)
}

function previewLabel(t: T, stage: Stage | undefined): string {
  if (stage === 'design') return t('pipelinePreviewDesign')
  return t(stage === 'acceptance' ? 'pipelinePreviewAcceptance' : 'pipelinePreviewArchive')
}

function previewSession(address: string): SessionId | undefined {
  if (!address.startsWith(previewPrefix)) return undefined
  const id = address.slice(previewPrefix.length)
  return /^[\w-]{1,100}$/u.test(id) ? id as SessionId : undefined
}

function Progress({ sessionId, t, useResource }: PropsRuntime<'conversation.session.header.actions'> & PropsLocale<typeof NS>) {
  const state = useResource<'requirements-pipeline'>(profile).value
  const run = selectRun(state, sessionId)
  const item = state?.requirements.find(item => item.id === run?.item)
  if (!state || !item || !run) return null
  const graph = item.workflow && publishedWorkflow(state, item.workflow)?.definition
  const active = item.workflow?.nodes.filter(node => node.status === 'active') ?? []
  const current = active.flatMap(visit => graph?.nodes.find(node => node.id === visit.nodeId) ?? [])
  const labels = current.map(node => nodeTitle(node, t))
  const steps = labels.length ? labels.join(' · ') : t(item.stage)
  const summary = `${item.title} · ${t('pipelineSessionStage', { stage: t(run.stage) })} · ${steps}`
  return <Tooltip label={summary} portal side="bottom">
    <ol className={css.progress} aria-label={t('pipelineProgress')}><li aria-current="step">{t(item.stage)}</li></ol>
  </Tooltip>
}

type DialogRequest = {
  get: () => SessionId | undefined
  subscribe: (notify: () => void) => () => void
  set: (id: SessionId | undefined) => void
}

function SessionActions({ sessionId, t, useResource, api, onPreview, onBoard, ending }: PropsRuntime<'conversation.session.header.utilities'>
  & PropsLocale<typeof NS> & { api: Api; onPreview: (id: SessionId) => void; onBoard: () => void; ending: DialogRequest }) {
  const snapshot = useResource<'requirements-pipeline'>(profile)
  const run = selectRun(snapshot.value, sessionId)
  const open = run && openDiscussion(run)
  const ready = open && run.status === 'success'
  const end = useSyncExternalStore(ending.subscribe, ending.get) === sessionId
  const resumed = useRef<SessionId | undefined>(undefined)
  const { action, busy, failure } = usePipelineAction(t)
  useEffect(() => {
    if (!ready || resumed.current === sessionId) return
    resumed.current = sessionId
    action(() => api.resumeDiscussion(sessionId))
  }, [ready, sessionId, api, action])
  const removed = snapshot.value?.closedSessions?.includes(sessionId)
  if (!run && !removed) return null
  const hasDocument = Boolean(run?.documents?.length || run?.archiveTargets?.length)
  return <div className={css.controls}>
    {run && hasDocument && <Button size="sm" variant="outline" onClick={() => { onPreview(sessionId) }}>{previewLabel(t, run.stage)}</Button>}
    {ready && hasDocument && <Button size="sm" variant="primary" disabled={busy || snapshot.status === 'failed'} onClick={() => { onPreview(sessionId) }}>
      {t('pipelineReviewFinalize')}
    </Button>}
    {(removed || (run && closedSession(run))) && <Button size="sm" className={css.closed} onClick={onBoard}
      title={t('pipelineShowCard')}>{t('pipelineClosed')}</Button>}
    {failure && !end && <span className={css.error} role="alert">{failure}</span>}
    {end && ready && <Modal open title={t('pipelineEndTitle')} closeLabel={t('close')} description={t('pipelineEndDescription')}
      onClose={() => { if (!busy) ending.set(undefined) }}
      footer={<><Button variant="outline" disabled={busy} onClick={() => { ending.set(undefined) }}>{t('cancel')}</Button>
        <Button variant="primary" disabled={busy} onClick={() => { action(() => api.endDiscussion(sessionId), () => { ending.set(undefined) }) }}>{t('pipelineEnd')}</Button></>}>
      {failure && <p className={css.error} role="alert">{failure}</p>}
    </Modal>}
  </div>
}

function PreviewTab({ t, useTabInfo, useResource, api }: PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<typeof NS> & { api: Api }) {
  const { tab } = useTabInfo()
  const id = previewSession(tab.contentId)
  const snapshot = useResource<'requirements-pipeline'>(profile)
  const run = id && selectRun(snapshot.value, id)
  const item = snapshot.value?.requirements.find(entry => entry.id === run?.item)
  if (!run || !item || !id) return <p className={css.empty}>{t(snapshot.value ? 'missingRecord' : 'loading')}</p>
  const previous = snapshot.value?.runs.findLast(entry => entry.item === run.item && entry.stage === run.stage && entry.visit === run.visit
    && entry.id !== run.id && !openDiscussion(entry) && entry.drafts?.length)
  return <Preview state={snapshot.value} previous={previous} key={id} id={id} run={run} item={item} api={api} readOnly={snapshot.status === 'failed'} t={t} />
}

function Preview({ state, id, run, item, api, readOnly, t, previous }: {
  state: PipelineState | undefined
  id: SessionId
  run: Run
  item: Requirement
  api: Api
  readOnly: boolean
  t: T
  previous: Run | undefined
}) {
  const targets = run.archiveTargets ?? run.documents ?? []
  const [selected, setSelected] = useState('')
  const [previousBody, setPreviousBody] = useState<Run>()
  const previousId = previous?.id
  const target = targets.find(value => value.nodeId === selected) ?? targets[0]
  const nodeId = target?.nodeId
  const saved = run.drafts?.find(value => value.nodeId === nodeId)?.markdown ?? null
  const archived = run.documents?.some(value => value.nodeId === nodeId) === true
  const [body, setBody] = useState<{ nodeId: string; markdown: string | null }>()
  const [edit, setEdit] = useState<{ nodeId: string; expected: string | null; value: string }>()
  const [confirmation, setConfirmation] = useState<{ drafts: NonNullable<Run['drafts']>; criteria: Requirement['tasks'] }>()
  const [reason, setReason] = useState<string>()
  const { action, busy, failure } = usePipelineAction(t)
  const activeVisit = item.workflow?.nodes.some(node => node.visit === run.visit && node.status === 'active')
  const ready = openDiscussion(run) && run.status === 'success' && (activeVisit || (item.stage === run.stage && item.visit === run.visit))
  const allowed = ready && !readOnly && !item.block && !run.turnActive
  const visit = { ...item, stage: run.stage, visit: run.visit }
  const node = state && nodeFor(state, visit)
  const graph = state && item.workflow && publishedWorkflow(state, item.workflow)?.definition
  const returnRoute = graph?.routes.find(route => route.source === node?.id && route.port === 'return')
  const returning = graph?.nodes.find(value => value.id === returnRoute?.target)
  const next = graph && ready ? previewDecision(graph, visit, 'pass') : []
  const workspaceFree = node?.workspace === 'none'
  const canFinalize = allowed && (workspaceFree || (item.repo !== null && item.tasks.length > 0))
  const archivedBody = body?.nodeId === nodeId ? body?.markdown : undefined
  const markdown = archived ? archivedBody : saved
  useEffect(() => {
    if (!archived || !nodeId) return
    let active = true
    void api.readSessionArchive(id, nodeId).then((reply) => {
      if (active) setBody({ nodeId, markdown: reply.ok ? reply.value : null })
    }, () => { if (active) setBody({ nodeId, markdown: null }) })
    return () => { active = false }
  }, [api, archived, id, nodeId, run.revisions?.at(-1)?.id])
  const editing = allowed && edit?.nodeId === nodeId && edit !== undefined
  const allSaved = targets.length > 0 && targets.every(doc => run.drafts?.some(draft => draft.nodeId === doc.nodeId))
  const destination = next.map(value => nodeTitle(value, t)).join(' · ') || t('flowWait')
  const nextLabel = run.requiredEvidence?.length ? t('activityPending') : destination
  const returnLabel = returning && nodeTitle(returning, t)
  const labels = { code: { copyLabel: t('boardDocumentCopyCode'), copiedLabel: t('boardDocumentCopiedCode') }, footnotes: t('boardDocumentFootnotes') }
  const turnIssues = { changed: 'pipelineChanged', busy: 'repositoryBusy', interrupted: 'pipelineInterrupted' } as const
  const missing = archived ? 'boardDocumentMissing' : 'pipelineNoDraft'
  const emptyKey = markdown === undefined ? 'boardDocumentLoading' : missing
  let footer = t(allSaved ? 'pipelineFinalizeNext' : 'pipelineFinalizeIncomplete', { stage: nextLabel })
  if (!workspaceFree && !item.tasks.length) footer = t('needsCriterion')
  if (!workspaceFree && item.repo === null) footer = t('repositoryRequired')
  if (!target) return <p className={css.empty}>{t('boardDocumentMissing')}</p>
  return <section className={css.preview} aria-label={previewLabel(t, run.stage)}>
    <header className={css.previewHeader}>
      {targets.length === 1 ? <code>{target.fileName}</code> : <SelectField t={t} compact hideLabel label={t('boardDocumentTabs')}
        selectedId={target.nodeId} disabled={busy || editing} change={setSelected}
        items={targets.map(doc => selectItem(doc.nodeId, doc.fileName))} />}
      <span className={archived ? css.archived : css.draft}>{t(archived ? 'pipelineArchived' : 'pipelineDraft')}</span>
      {allowed && !editing && <Button size="sm" onClick={() => { setEdit({ nodeId: target.nodeId, expected: saved, value: saved ?? '' }) }}>{t('boardEditDocument')}</Button>}
    </header>
    {failure && !confirmation && <p className={css.error} role="alert">{failure}</p>}
    {run.turnIssue && <p className={css.error} role="alert">{t(turnIssues[run.turnIssue])}</p>}
    {editing && <div className={css.document}>
      <textarea aria-label={t('boardDocumentSource')} rows={10} maxLength={workflowDocumentLimit} value={edit.value}
        onChange={(event) => { setEdit({ ...edit, value: event.currentTarget.value }) }} />
      <div className={css.controls}><Button size="sm" variant="outline" disabled={busy} onClick={() => { setEdit(undefined) }}>{t('cancel')}</Button>
        <Button size="sm" variant="primary" disabled={busy || !edit.value.trim()} onClick={() => {
          action(() => api.saveDiscussionDraft(id, target.nodeId, edit.expected, edit.value), () => { setEdit(undefined) })
        }}>{t('pipelineSaveDraft')}</Button></div>
    </div>}
    {!editing && <div className={css.document}>
      {markdown ? <MarkdownText text={markdown} labels={labels} omitHtml />
        : <p>{t(emptyKey)}</p>}
      {allowed && !run.drafts?.length && previous && <details>
        <summary onClick={() => {
          if (previousId && previousBody?.id !== previousId) action(() => api.runDetail(previousId), setPreviousBody)
        }}>{t('pipelineDraftSource')}</summary>
        {previousBody?.drafts?.map(entry => <MarkdownText key={entry.nodeId} text={entry.markdown} labels={labels} omitHtml />)}
        <Button size="sm" variant="outline" disabled={busy || previousBody?.id !== previousId} onClick={() => { action(() => api.adoptDiscussionDrafts(id, previous.id)) }}>
          {t('pipelineAdopt')}
        </Button>
      </details>}
      {allowed && !saved && <Button size="sm" variant="outline" disabled={busy} onClick={() => { action(() => api.generateDiscussionDraft(id, target.nodeId)) }}>
        {t('pipelineMakeDraft')}
      </Button>}
    </div>}
    {ready && <footer className={css.previewFooter}>
      <span>{footer}</span>
      <Button variant="primary" size="sm" disabled={!canFinalize || busy || editing || !allSaved} onClick={() => { setConfirmation({ drafts: run.drafts ?? [], criteria: item.tasks }) }}>{t('pipelineFinalize')}</Button>
      {returning && <Button variant="outline" size="sm" disabled={!canFinalize || busy || editing || !allSaved}
        onClick={() => { setReason(''); setConfirmation({ drafts: run.drafts ?? [], criteria: item.tasks }) }}>{t('pipelineFinalizeReturn')}</Button>}
    </footer>}
    {confirmation && ready && <Modal open title={t('pipelineFinalizeTitle')} closeLabel={t('close')}
      description={t('pipelineFinalizeDescription', { stage: reason === undefined ? nextLabel : returnLabel ?? t('activityPending') })}
      onClose={() => { if (!busy) { setConfirmation(undefined); setReason(undefined) } }} footer={<>
        <Button variant="outline" disabled={busy} onClick={() => { setConfirmation(undefined); setReason(undefined) }}>{t('cancel')}</Button>
        <Button variant="primary" disabled={!canFinalize || !allSaved || busy || (reason !== undefined && !reason.trim())}
          onClick={() => {
            action(() => api.finalizeDiscussion(id, confirmation.drafts, reason ?? null, confirmation.criteria), () => {
              setConfirmation(undefined)
              setReason(undefined)
            })
          }}>
          {t(reason === undefined ? 'pipelineFinalize' : 'pipelineFinalizeReturn')}
        </Button>
      </>}>
      <p>{t('pipelineAttest')}</p>
      <ol>{confirmation.criteria.map((task, index) => <li key={index}>{task.title} · {task.criteria}</li>)}</ol>
      {reason !== undefined && <textarea aria-label={t('pipelineReturnReason')} placeholder={t('pipelineReturnReason')} rows={3} maxLength={4000}
        value={reason} onChange={(event) => { setReason(event.currentTarget.value) }} />}
      {failure && <p className={css.error} role="alert">{failure}</p>}
    </Modal>}
  </section>
}

/** Add workflow and intake controls to the native DSH conversation.
 * @param ctx - Client context carrying the conversation services.
 * @param onBoard - Open the board and, when supplied, focus a requirement.
 * @param openSession - Navigate to a Session already linked to the plugin.
 * @param requestDraft - Submit a draft request on the current discussion.
 */
export function registerPipelineConversation(
  ctx: Context, onBoard: (target?: BoardTarget) => void, openSession: (id: string) => Promise<void>,
  requestDraft: (id: SessionId, instruction: string) => Promise<RemoteResult<{ accepted: true }>>,
): void {
  const api = ctx.remote.requirementsPipeline
  const t = ctx.locale.bind(NS)
  const source = ctx.resources.source(profile)
  const blocked = new Map<SessionId, string>()
  const notify = new Set<() => void>()
  let requested: SessionId | undefined
  const ending: DialogRequest = {
    get: () => requested,
    subscribe(listener) { notify.add(listener); return () => { notify.delete(listener) } },
    set(id) { requested = id; for (const listener of notify) listener() },
  }
  const updateComposer = () => {
    const state = source.getSnapshot().value as PipelineState | undefined
    const next = new Map<SessionId, string>()
    for (const run of state?.runs ?? []) {
      if (!openDiscussion(run)) next.set(run.sessionId as SessionId, t(closedSession(run) ? 'pipelineClosed' : 'pipelineAutoInput'))
    }
    for (const id of state?.closedSessions ?? []) next.set(id as SessionId, t('pipelineClosed'))
    for (const item of state?.requirements ?? []) {
      if (item.intakeSessionId) next.set(item.intakeSessionId, t('intakeCreated'))
    }
    for (const [id, reason] of next) {
      if (blocked.get(id) !== reason) { ctx.conversation.blocks.set(id, { reason }); blocked.set(id, reason) }
    }
    for (const id of blocked.keys()) {
      if (!next.has(id) && state !== undefined) { ctx.conversation.blocks.set(id, undefined); blocked.delete(id) }
    }
  }
  ctx.effect(() => {
    const unsubscribe = source.subscribe(updateComposer)
    updateComposer()
    return () => { unsubscribe(); for (const id of blocked.keys()) ctx.conversation.blocks.set(id, undefined) }
  }, 'requirements-pipeline: Session input state')
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: previewKind, kind: previewKind, patterns: [`${previewPrefix}**`], canOpen: address => previewSession(address) !== undefined,
    title: (address) => {
      const id = previewSession(address)
      const run = id && selectRun(source.getSnapshot().value as PipelineState | undefined, id)
      return previewLabel(t, run?.stage)
    },
  }), 'requirements-pipeline: right sidebar preview')
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: previewKind, locale: NS, inject: () => ({ api }),
  }, PreviewTab))
  ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions', id: 'requirements-pipeline.progress', locale: NS, order: -4,
  }, Progress))
  ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities', id: 'requirements-pipeline.actions', locale: NS, order: -4,
    inject: () => ({ api, onBoard: () => { onBoard() }, ending, onPreview: (id: SessionId) => {
      ctx.sidebarRight.openResourceIn(id, `${previewPrefix}${id}`, { destination: 'sidebar' })
    } }),
  }, SessionActions))
  ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities', id: 'requirements-pipeline.intake', locale: NS, order: -3,
    inject: () => ({ api, onBoard, openSession, requestDraft, surface: 'header' as const }),
  }, IntakeActions))
  ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
    name: 'conversation.hero.options', id: 'requirements-pipeline.associate', locale: NS,
    inject: () => ({ api, onBoard, openSession, requestDraft, surface: 'hero' as const }),
  }, IntakeActions))
  ctx.effect(() => ctx.contextMenus.register({
    id: 'requirements-pipeline.end-discussion', target: 'sessionHeader', order: 160, observe: () => [source, ctx.locale],
    resolve: ({ sessionId }) => {
      const snapshot = source.getSnapshot()
      const run = selectRun(snapshot.value as PipelineState | undefined, sessionId)
      return run && isDiscussion(run) && openDiscussion(run) ? [{
        id: 'end-discussion', label: t('pipelineEnd'), disabled: run.status !== 'success' || snapshot.status === 'failed',
        run: () => { ending.set(sessionId) },
      }] : []
    },
  }), 'requirements-pipeline: end discussion menu')
}
