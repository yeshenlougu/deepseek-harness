/** Preset-specific controls in the native Session header. */
/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Actions bind the current Session, draft revision, or node. */
import { useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry/types'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { publishedWorkflow } from '../graph.ts'
import { requirementsPreset } from '../types.ts'
import type { PipelineState, Requirement, RequirementId, Run } from '../types.ts'
import { NewRequirement } from './board.tsx'
import { SelectField, selectItem } from './select-field.tsx'
import { nodeTitle } from './workflow-editor.ts'
import type { NS } from './locale.ts'
import { usePipelineAction } from './view.ts'
import type { BoardTarget, T } from './view.ts'
import css from './conversation.module.css'

type Api = Pick<Context['remote']['requirementsPipeline'], 'confirmIntake' | 'saveIntakeDraft' | 'previewAnalysis'>

type Props = Pick<PropsRuntime<'conversation.session.header.utilities'>, 'sessionId' | 'useSessions' | 'useResource'> & PropsLocale<typeof NS> & {
  surface: 'hero' | 'header'
  api: Api
  onBoard: (target: BoardTarget) => void
  openSession: (sessionId: string) => Promise<void>
  requestDraft: (sessionId: SessionId, instruction: string) => Promise<RemoteResult<{ accepted: true }>>
}

/** Offer draft review or an existing workflow from the requirements preset.
 * @param props - Current Session and the plugin's navigation and draft commands.
 * @returns Controls scoped to the intake Session, or null for other sessions.
 */
export function IntakeActions({ sessionId, useSessions, useResource, t, api, onBoard, openSession, requestDraft, surface }: Props) {
  const session = useSessions(state => state.byId[sessionId])
  const snapshot = useResource<'requirements-pipeline'>('dsh-resource://requirements-pipeline/profile')
  const state = snapshot.value
  const [association, setAssociation] = useState(false)
  const [revision, setRevision] = useState<number>()
  const [requestedRevision, setRequestedRevision] = useState<number>()
  const { action, busy, failure } = usePipelineAction(t)
  if (session?.projectionValues?.agentPreset !== requirementsPreset || !state ||
    state.runs.some(run => run.sessionId === sessionId) || state.closedSessions?.includes(sessionId)) return null
  if ((surface === 'hero') !== session.blank) return null
  const created = state.requirements.find(item => item.intakeSessionId === sessionId)
  if (created) return <Button size="sm" variant="outline" onClick={() => { onBoard({ id: created.id }) }}>{t('intakeShowRequirement')}</Button>
  const draft = state.intakeDrafts?.find(draft => draft.sessionId === sessionId)
  const readOnly = snapshot.status === 'failed'
  const disabled = readOnly || busy
  const draftRevision = draft?.revision ?? 0
  return <div className={css.controls}>
    <Button size="sm" variant="outline" disabled={disabled} onClick={() => { setAssociation(true) }}>{t('intakeAssociate')}</Button>
    {surface === 'header' && <>
      {draft && <Button size="sm" variant="primary" disabled={disabled} onClick={() => { setRevision(draft.revision) }}>{t('intakeOpenDraft')}</Button>}
      <Button size="sm" variant={draft ? 'outline' : 'primary'} disabled={disabled} onClick={() => {
        action(() => requestDraft(sessionId, t(draft ? 'intakeUpdatePrompt' : 'intakeDraftPrompt')), () => { setRequestedRevision(draftRevision) })
      }}>{t(draft ? 'intakeUpdate' : 'intakeGenerate')}</Button>
    </>}
    {failure && <span className={css.error} role="alert">{failure}</span>}
    {requestedRevision === draftRevision && !failure && <span role="status">{t('intakeDraftRequested')}</span>}
    {association && <AssociateRequirement state={state} t={t} readOnly={readOnly}
      onClose={() => { setAssociation(false) }} onBoard={onBoard} openSession={openSession} />}
    {draft && revision !== undefined && <NewRequirement key={revision} state={state} repositories={state.repositories}
      defaults={state.defaults} t={t} readOnly={readOnly || draft.revision !== revision} draft={draft}
      commands={{ previewAnalysis: api.previewAnalysis, createWithAnalysis: request => api.confirmIntake(sessionId, revision, request) }}
      onSave={fields => api.saveIntakeDraft(sessionId, revision, fields)}
      onClose={() => { setRevision(undefined) }} onCreated={(id) => { setRevision(undefined); onBoard({ id }) }} />}
  </div>
}

function visits(state: PipelineState, item: Requirement, runs: readonly Run[], t: T) {
  if (item.stage === 'done') {
    return [...new Map(runs.map(run => [run.visit, selectItem(run.visit, t(run.stage))])).values()].reverse()
  }
  const graph = item.workflow && publishedWorkflow(state, item.workflow)?.definition
  const active = item.workflow?.nodes.filter(node => node.status === 'active') ?? []
  if (!active.length) return [selectItem(item.visit, t(item.stage))]
  return active.map((visit) => {
    const node = graph?.nodes.find(node => node.id === visit.nodeId)
    return selectItem(visit.visit, node ? nodeTitle(node, t) : t(item.stage))
  })
}

function AssociateRequirement({ state, t, readOnly, onClose, onBoard, openSession }: {
  state: PipelineState
  t: T
  readOnly: boolean
  onClose: () => void
  onBoard: (target: BoardTarget) => void
  openSession: (sessionId: string) => Promise<void>
}) {
  const [id, setId] = useState<RequirementId>()
  const [visit, setVisit] = useState<number>()
  const { busy, failure, navigate } = usePipelineAction(t)
  const item = state.requirements.find(item => item.id === id)
  const runs = state.runs.filter(run => run.item === id)
  const choices = item ? visits(state, item, runs, t) : []
  const selected = choices.length === 1 ? choices[0]?.value : choices.find(choice => choice.value === visit)?.value
  const latest = runs.findLast(run => run.visit === selected)
  const review = latest?.reviewId !== undefined && latest.approval === 'pending'
  const ready = item && (selected !== undefined || (item.stage === 'done' && choices.length === 0))
  const close = () => { if (!busy) onClose() }
  const open = () => {
    if (!ready || readOnly) return
    if (!review && latest?.sessionId) {
      navigate(async () => { await openSession(latest.sessionId); onClose() })
    } else {
      onClose()
      onBoard({ id: item.id, visit: selected, review })
    }
  }
  return <Modal open title={t('intakeAssociate')} closeLabel={t('close')} onClose={close}
    footer={<>
      <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
      <Button variant="primary" disabled={!ready || readOnly || busy} onClick={open}>
        {t(review ? 'reviewResult' : latest?.sessionId ? 'openConversation' : 'openDetails')}
      </Button>
    </>}>
    <div className={css.intakeFields}>
      <SelectField t={t} label={t('intakeRequirement')} selectedId={id ?? ''} disabled={readOnly || busy}
        items={state.requirements.map(item => selectItem(item.id, item.title))}
        change={(id) => { setId(id); setVisit(undefined) }} />
      {choices.length > 0 && <SelectField t={t} label={t('intakeVisit')} selectedId={selected === undefined ? '' : String(selected)}
        disabled={readOnly || busy || choices.length === 1} items={choices} change={setVisit} />}
      {failure && <p className={css.error} role="alert">{failure}</p>}
    </div>
  </Modal>
}
