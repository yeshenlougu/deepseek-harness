/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** Workspace-scoped generation controls, current previews, and recovery from uncertain submissions. */
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { MediaRequest, MediaTaskId } from '@deepseek-ai/dsh-media-generation/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CanvasStatus, MediaPreview } from './CanvasDetails.tsx'
import { GenerationForm } from './GenerationForm.tsx'
import type { CANVAS_NS } from './locale.ts'
import type { canvasRequests, CanvasMediaTask } from './requests.ts'
import { canvasAddress } from './resources.ts'
import css from './Canvas.module.css'

/** The media kind produced by a generation form. */
export type GenerationMode = 'image' | 'video'

type Reservation = { id: string; mode: GenerationMode }
type Submission = { reservation: Reservation; state: 'pending' | 'unknown' | 'checking' | 'absent' | 'checkFailed' }
type SubmissionError = 'denied' | 'conflict' | 'invalid'
const submissionErrorKey = { denied: 'denied', conflict: 'submissionConflict', invalid: 'submissionRejected' } as const
type WorkbenchProps = PropsLocale<typeof CANVAS_NS> & Pick<PropsRuntime<'main'>, 'useResource'> & {
  workspaceId: WorkspaceId
  mode: GenerationMode
  visible: boolean
  scopeId: string
  requests: typeof canvasRequests
  protectGeneration: (workspaceId: WorkspaceId | undefined) => void
}
const modes: readonly GenerationMode[] = ['image', 'video']

function modeOf(operation: MediaRequest['operation']): GenerationMode {
  return operation === 'image.generate' || operation === 'image.edit' ? 'image' : 'video'
}

function active(task: CanvasMediaTask | undefined): boolean {
  return task?.state === 'queued' || task?.state === 'submitting' || task?.state === 'remote_running' ||
    task?.state === 'fetching' || task?.state === 'cancelling'
}

function loadReservation(key: string): Reservation | undefined {
  try {
    const raw = window.sessionStorage.getItem(key)
    const [id, mode] = raw?.split(':') ?? []
    if (id && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) && (mode === 'image' || mode === 'video')) {
      return { id, mode }
    }
    return undefined
  } catch (_storageUnavailable) {
    return undefined
  }
}

function saveReservation(key: string, reservation?: Reservation): void {
  try {
    if (reservation) window.sessionStorage.setItem(key, `${reservation.id}:${reservation.mode}`)
    else window.sessionStorage.removeItem(key)
  } catch (_storageUnavailable) {
    // The mounted workspace retains the reservation if browser storage is unavailable.
  }
}

/**
 * Keep both form drafts mounted while sharing one task history and one submission command.
 * @param props - workspace scope, active mode, resource hook, and authorized commands.
 * @returns both generation panels and any outstanding submission status.
 */
export function GenerationWorkbench({
  workspaceId, mode, visible, scopeId, useResource, requests, protectGeneration, t,
}: WorkbenchProps): ReactNode {
  const storageKey = `dsh:media-canvas:submission:${workspaceId}`
  const [submission, setSubmission] = useState<Submission | undefined>(() => {
    const reservation = loadReservation(storageKey)
    return reservation ? { reservation, state: 'unknown' } : undefined
  })
  const [error, setError] = useState<Partial<Record<GenerationMode, SubmissionError>>>({})
  const [receipts, setReceipts] = useState<Partial<Record<GenerationMode, CanvasMediaTask>>>({})
  const [selected, setSelected] = useState<Partial<Record<GenerationMode, MediaTaskId>>>({})
  const [acknowledged, acknowledge] = useState<Partial<Record<GenerationMode, MediaTaskId>>>({})
  const command = useRef<AbortController | undefined>(undefined)
  const catalog = useResource<'media-canvas-media-models'>(visible ? canvasAddress('media-models', workspaceId) : '')
  const history = useResource<'media-canvas-media-tasks'>(visible ? canvasAddress('media-tasks', workspaceId) : '')
  const denied = catalog.failure?.code === 'media-canvas/denied' || history.failure?.code === 'media-canvas/denied'
  const tasks = denied ? [] : [...(history.value ?? [])]
  for (const receipt of denied ? [] : Object.values(receipts)) {
    const index = tasks.findIndex(task => task.id === receipt.id)
    if (index === -1) tasks.unshift(receipt)
    else if ((tasks[index]?.updatedAt ?? 0) < receipt.updatedAt) tasks[index] = receipt
  }
  const modeTasks = tasks.filter(task => modeOf(task.operation) === mode)
  const current = modeTasks.find(task => task.id === selected[mode]) ?? modeTasks[0]
  const latest = modeTasks[0]
  const unconfirmed = latest?.state === 'submission_unknown' && latest.id !== acknowledged[mode] ? latest : undefined
  const accepting = !denied && !submission && !unconfirmed && catalog.status === 'live' && history.status === 'live'
    && !modeTasks.some(task => active(task))
  const sources = tasks.flatMap(task => task.assets.filter(asset => asset.mime.startsWith('image/')))
    .map((asset, index) => ({ id: asset.id, label: t('mediaSourceLabel', { number: index + 1 }) }))

  useEffect(() => () => { command.current?.abort() }, [])

  function clearSubmission(): void {
    saveReservation(storageKey)
    protectGeneration(undefined)
    setSubmission(undefined)
  }

  function accept(task: CanvasMediaTask): void {
    const kind = modeOf(task.operation)
    setReceipts(previous => ({ ...previous, [kind]: task }))
    setSelected(previous => ({ ...previous, [kind]: task.id }))
    clearSubmission()
  }

  async function perform(action: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (command.current) return
    const controller = new AbortController()
    command.current = controller
    try { await action(controller.signal) } finally { command.current = undefined }
  }

  function submit(request: MediaRequest): void {
    if (!accepting || command.current) return
    const reservation = { id: randomUUID(), mode: modeOf(request.operation) }
    saveReservation(storageKey, reservation)
    protectGeneration(workspaceId)
    setSubmission({ reservation, state: 'pending' })
    setError(previous => ({ ...previous, [reservation.mode]: undefined }))
    void perform(async (signal) => {
      const result = await requests.submitMedia(workspaceId, reservation.id, request, signal)
      if (signal.aborted) return
      if (result.kind === 'success') accept(result.value)
      else if (result.kind === 'unavailable') setSubmission({ reservation, state: 'unknown' })
      else {
        clearSubmission()
        setError(previous => ({ ...previous, [reservation.mode]: result.kind }))
      }
    })
  }

  function checkSubmission(): void {
    if (!submission || submission.state === 'pending' || command.current) return
    const { reservation } = submission
    setSubmission({ reservation, state: 'checking' })
    void perform(async (signal) => {
      const result = await requests.readMediaSubmission(workspaceId, reservation.id, signal)
      if (signal.aborted) return
      if (result.kind === 'success' && result.value) accept(result.value)
      else setSubmission({ reservation, state: result.kind === 'success' ? 'absent' : 'checkFailed' })
    })
  }

  const working = submission?.state === 'pending' || submission?.state === 'checking'
  return <>
    {modes.map(kind => <div key={kind} id={`${scopeId}-${kind}-panel`} role="tabpanel" aria-labelledby={`${scopeId}-${kind}-tab`}
      tabIndex={0} hidden={!visible || kind !== mode}>
      <div className={css.workbench}>
        <div className={css.generationInputs}>
          {denied && <p className={css.workbenchNotice} role="alert">{t('denied')}</p>}
          {!denied && catalog.status === 'failed' && <p className={css.workbenchNotice} role="alert">{t('modelsUnavailable')}</p>}
          <GenerationForm mode={kind} catalog={denied ? undefined : catalog.value} sources={sources} loading={catalog.status === 'loading'}
            submitting={submission?.reservation.mode === kind && submission.state === 'pending'}
            disabled={!accepting || kind !== mode} submit={submit} t={t} />
        </div>
        {visible && kind === mode && <>
          <section className={css.generationPreview} aria-labelledby={`${scopeId}-preview`}>
            <h2 className={css.heading} id={`${scopeId}-preview`}>{t('currentPreview')}</h2>
            {submission && <div className={css.workbenchNotice} role={working ? 'status' : 'alert'}>
              <span>{t(submission.state === 'pending' ? 'state.submitting' : submission.state === 'checking' ? 'checkingSubmission' :
                submission.state === 'absent' ? 'submissionNotFound' : submission.state === 'checkFailed' ? 'submissionCheckFailed' : 'submitUnknown')}</span>
              {!working && <div className={css.actions}>
                <Button size="sm" variant="outline" onClick={checkSubmission}>{t('checkSubmission')}</Button>
                {submission.state === 'absent' && <Button size="sm" onClick={clearSubmission}>{t('allowNewSubmission')}</Button>}
              </div>}
            </div>}
            {error[kind] && <p className={css.workbenchNotice} role="alert">{t(submissionErrorKey[error[kind]])}</p>}
            {unconfirmed && !submission && <div className={css.workbenchNotice} role="alert">
              <span>{t('billingUnknown')}</span>
              <div className={css.actions}>
                <Button size="sm" variant="outline" onClick={() => {
                  acknowledge(previous => ({ ...previous, [kind]: unconfirmed.id }))
                }}>{t('allowNewSubmission')}</Button>
              </div>
            </div>}
            <CurrentPreview task={current} mode={kind} workspaceId={workspaceId} showBillingWarning={current !== unconfirmed} t={t} />
          </section>
          <section className={css.generationHistory} aria-labelledby={`${scopeId}-recent`}>
            <h2 className={css.heading} id={`${scopeId}-recent`}>{t('recentResults')}</h2>
            {!denied && history.status === 'failed' && <p className={css.workbenchNotice} role="alert">{t('mediaHistoryUnavailable')}</p>}
            {history.status === 'loading' && <div role="status" aria-label={t('loading')}><StateDot state="ongoing" /></div>}
            {history.status === 'live' && modeTasks.length === 0 && <p className={css.muted}>{t('noMediaResults')}</p>}
            <ul className={css.generationResults}>
              {modeTasks.map(task => <li key={task.id}>
                <button className={css.historyRow} type="button" aria-pressed={task === current} onClick={() => {
                  setSelected(previous => ({ ...previous, [kind]: task.id }))
                }}>
                  <span>{t(`node.${task.operation}`)}<br /><time dateTime={new Date(task.updatedAt).toISOString()}>{new Date(task.updatedAt).toLocaleString()}</time></span>
                  <CanvasStatus state={task.state} t={t} />
                </button>
              </li>)}
            </ul>
          </section>
        </>}
      </div>
    </div>)}
  </>
}

function CurrentPreview({ task, mode, workspaceId, showBillingWarning, t }: PropsLocale<typeof CANVAS_NS> & {
  task: CanvasMediaTask | undefined
  mode: GenerationMode
  workspaceId: WorkspaceId
  showBillingWarning: boolean
}): ReactNode {
  if (!task) return <div className={css.previewStage}><p>{t(mode === 'image' ? 'previewEmpty' : 'videoPreviewEmpty')}</p></div>
  const assets = task.assets.filter(asset => asset.mime.startsWith(`${mode}/`))
  return <>
    <div className={css.runStatus} role="status"><CanvasStatus state={task.state} t={t} /></div>
    {(task.state === 'submission_unknown' || task.failure?.action === 'check_provider')
      ? showBillingWarning && <p className={css.workbenchNotice} role="alert">{t('billingUnknown')}</p>
      : task.state === 'failed' && <p className={css.workbenchNotice} role="alert">{t('mediaGenerationFailed')}</p>}
    <div className={css.previewStage}>
      {assets.map(asset => <MediaPreview key={asset.id} assetId={asset.id} kind={mode} workspaceId={workspaceId}
        label={t('mediaPreviewLabel', { type: t(`type.${mode}`), operation: t(`node.${task.operation}`) })} t={t} />)}
      {assets.length === 0 && task.state === 'succeeded' && <p>{t('mediaOutputUnavailable')}</p>}
    </div>
  </>
}
