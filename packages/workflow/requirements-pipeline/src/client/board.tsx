/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** Board, focused creation form, and stage actions for one selected requirement. */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Button, Checkbox, IconAlarmClockOutlineRegular, IconCheckCircleOutlineRegular, IconDownloadOutlineRegular,
  IconCloseOutlineRegular, IconEllipsisOutlineRegular, IconEyeOffOutlineRegular, IconFlatListOutlineRegular, IconInfoOutlineRegular,
  IconLayersOutlineRegular, IconNewChatOutlineRegular, IconPlayOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular,
  IconSearchOutlineRegular, IconTrashOutlineRegular, IconWarningTriangleOutlineRegular, Input, MarkdownText, Menu, MenuItemButton, Modal,
  ReferenceIconRegular, SegmentedControl, SegmentedTabs, Switch, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { closedSession, discussionStage, holdsCheckout, isDiscussion, openDiscussion } from '../discussions.ts'
import { canEditRepositories, defaultPipelineDefaults, rollbackDestination } from '../milestones.ts'
import type {
  AnalysisWorkspacePreview, AutomaticMilestone, CreateWithAnalysisRequest, CreationPreview, CreationRow,
  DesignMode, InitialAnalysis, IntakeDraft, IntakeFields, PipelineState,
  Priority, Repository, RepositoryId, Requirement, RequirementId, Run, Stage, StageTransition, Trigger,
} from '../types.ts'
import { archivedDocuments } from '../workflow-documents.ts'
import { nodeRole } from '../role-bindings.ts'
import { automaticEnabled, configurableStage, offersDesign, standardDelivery } from '../workflow-policy.ts'
import { SelectField, selectItem } from './select-field.tsx'
import { BoardSchedule } from './board-schedule.tsx'
import { Activity, FullHistory } from './activity.tsx'
import { ChangeRequestLink } from './delivery.tsx'
import { DocumentEditor } from './document-editor.tsx'
import { nodeFor } from '../graph.ts'
import { useWorkflowSelection, WorkflowPicker } from './workflows.tsx'
import { WorkflowProgress } from './workflow-progress.tsx'
import { ReviewDialog } from './review-dialog.tsx'
import { RollbackDialog } from './rollback-dialog.tsx'
import type { Key } from './locale.ts'
import { field, openDesignSession, stages, submit, triggers, usePipelineAction } from './view.ts'
import type { BoardTarget, Commands, T } from './view.ts'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import css from './page.module.css'
import boardCss from './board.module.css'

const priorities = ['low', 'normal', 'high', 'urgent'] as const satisfies readonly Priority[]

function priorityOf(item: Requirement): Priority {
  return item.priority ?? 'normal'
}

function stageAutomatic(state: PipelineState, stage: AutomaticMilestone): boolean {
  return state.stageAutomation?.includes(stage) === true && !state.drainedStages?.includes(stage)
}

function failedRun(run: Run | undefined): Run | undefined {
  return run && (run.status === 'failed' || run.status === 'blocked' || run.status === 'interrupted') ? run : undefined
}

interface Progress {
  statusKey: Key
  hint: Key | undefined
  tone: 'running' | 'warning' | 'error' | 'complete' | 'neutral'
  latest: Run | undefined
  canRun: boolean
  canConfirm: boolean
  choices: readonly Trigger[]
  discussion: { existing: boolean; disabled: boolean } | undefined
}

const analysisProgress = {
  queued: { statusKey: 'boardAnalysisQueued', tone: 'neutral', hint: undefined },
  preparing: { statusKey: 'boardAnalysisPreparing', tone: 'running', hint: undefined },
  running: { statusKey: 'boardAnalysisRunning', tone: 'running', hint: undefined },
  success: { statusKey: 'boardAnalysisSuccess', tone: 'complete', hint: undefined },
  failed: { statusKey: 'runFailed', tone: 'error', hint: undefined },
  blocked: { statusKey: 'blocked', tone: 'error', hint: undefined },
  interrupted: { statusKey: 'interrupted', tone: 'error', hint: undefined },
} as const satisfies Record<InitialAnalysis['status'], Pick<Progress, 'statusKey' | 'tone' | 'hint'>>

function analysisPending(analysis: InitialAnalysis | undefined): boolean {
  return analysis?.status === 'queued' || analysis?.status === 'preparing' || analysis?.status === 'running'
}

const waitLabels = {
  paused: 'boardWaitPaused', board: 'boardWaitBoard', drained: 'boardWaitDrained', capacity: 'boardWaitCapacity',
  node: 'boardWaitNode', manual: 'boardWaitManual', checkout: 'waitRepository', excluded: 'excludedAutomatic',
} as const

function describeProgress(item: Requirement, state: PipelineState, runs: readonly Run[], busyRepositories: ReadonlySet<Repository['id']>): Progress {
  const latest = runs.findLast(run => run.visit === item.visit)
  const active = runs.some(run => holdsCheckout(run))
  const existingDiscussion = runs.some(run => run.visit === item.visit && run.stage === item.stage && openDiscussion(run))
  const occupied = item.repo !== null && (busyRepositories.has(item.repo)
    || ((item.stage === 'analysis' || item.stage === 'design') && item.relatedRepos?.some(repo => busyRepositories.has(repo))))
  const node = nodeFor(state, item)
  const human = node?.kind === 'human'
  const role = nodeRole(state, node)
  const analysis = item.stage === 'analysis' ? item.analysis : undefined
  const analysisOwnsStage = analysis !== undefined && (analysisPending(analysis) || latest?.initialAnalysis === true)
  const manualInitial = (item.stage === 'analysis' && item.manualResume === true && analysis === undefined)
    || (analysis?.status === 'queued' && analysis.retryOf === undefined && !automaticEnabled(state, item))
  const regularRun = !analysisOwnsStage && !human && role !== undefined
    && (node?.workspace === 'none' || (item.repo !== null && item.tasks.length > 0))
  const canRun = !active && !existingDiscussion && !occupied && !item.block && (manualInitial || regularRun)
  const terminal = role?.calls.finalize ? 'finalize' : 'run'
  const canConfirm = item.stage !== 'done' && role !== undefined && !active && !existingDiscussion && !item.block
    && latest?.status === 'success' && (latest.trigger === terminal || !!latest.reviewId)
  const choices = role === undefined ? [] : triggers
    .filter(trigger => role.calls[trigger] !== undefined && trigger !== 'chat')
  const discussion = !human && discussionStage(item.stage) && (role?.calls.chat !== undefined || existingDiscussion)
    ? { existing: existingDiscussion, disabled: !existingDiscussion && (!!item.block || active || occupied || canConfirm) } : undefined
  const condition = { latest, canRun, canConfirm, choices, discussion }
  if (human) return { ...condition, statusKey: 'awaitingReview', tone: 'warning', hint: 'flowHuman' }
  if (manualInitial) {
    if (item.block) return { ...condition, statusKey: 'blocked', tone: 'warning', hint: 'unblockHint' }
    if (occupied) return { ...condition, statusKey: 'repositoryBusy', tone: 'warning', hint: 'waitRepository' }
    return { ...condition, statusKey: 'ready', tone: 'neutral', hint: 'runHint' }
  }
  if (analysisOwnsStage && analysis.status !== 'success') return { ...condition, ...analysisProgress[analysis.status],
    ...(latest?.outcome === 'archiveMissing' ? { hint: 'boardArchiveRunMissing' as const } : {}) }
  if (role === undefined) return { ...condition, statusKey: 'done', tone: 'complete', hint: undefined }
  if (active) return { ...condition, statusKey: 'running', tone: 'running', hint: 'runningHint' }
  if (item.block) return { ...condition, statusKey: 'blocked', tone: 'warning', hint: 'unblockHint' }
  if (canConfirm) return { ...condition, statusKey: 'awaitingReview', tone: 'warning', hint: item.stage === 'audit' ? 'auditReviewHint' : 'confirmHint' }
  if (latest?.status === 'failed' || latest?.status === 'interrupted' || latest?.status === 'blocked') {
    const retryHint = occupied ? 'waitRepository' : 'retryHint'
    const hint = latest.outcome === 'archiveMissing' ? 'boardArchiveRunMissing' : retryHint
    return { ...condition, statusKey: latest.status === 'failed' ? 'runFailed' : latest.status, tone: 'error', hint }
  }
  if (item.stage === 'done') return { ...condition, statusKey: 'done', tone: 'complete', hint: undefined }
  if (discussion && (item.repo === null || !item.tasks.length)) {
    return { ...condition, statusKey: 'ready', tone: 'neutral', hint: 'boardDesignFinalizePrerequisites' }
  }
  if (node?.workspace === 'none') return { ...condition, statusKey: 'ready', tone: 'neutral', hint: 'runHint' }
  if (item.repo === null) return { ...condition, statusKey: 'notReady', tone: 'neutral', hint: 'repositoryRequired' }
  if (!item.tasks.length) return { ...condition, statusKey: 'notReady', tone: 'neutral', hint: 'needsCriterion' }
  if (occupied) return { ...condition, statusKey: 'repositoryBusy', tone: 'warning', hint: 'waitRepository' }
  if (!latest && automaticEnabled(state, item)) return { ...condition, statusKey: 'ready', tone: 'neutral', hint: 'autoRunHint' }
  if (role.calls.finalize) return { ...condition, statusKey: 'ready', tone: 'neutral', hint: latest ? 'finalizeHint' : 'discussionHint' }
  return { ...condition, statusKey: 'ready', tone: 'neutral', hint: 'runHint' }
}

interface RepositorySelection {
  primary: RepositoryId | null
  related: RepositoryId[]
}

function RepositoryFields({ repositories, selection, onChange, analysis, disabled, t }: {
  repositories: readonly Repository[]
  selection: RepositorySelection
  onChange: (selection: RepositorySelection) => void
  analysis?: boolean
  disabled: boolean
  t: T
}) {
  const id = useId()
  const { primary, related } = selection
  const selected = repositories.filter(repo => repo.id === primary || related.includes(repo.id))
  const toggle = (repo: RepositoryId, checked: boolean) => {
    if (checked) {
      onChange(primary === null ? { primary: repo, related: [] } : { primary, related: [...related, repo] })
    } else if (repo === primary) {
      onChange({ primary: related[0] ?? null, related: related.slice(1) })
    } else {
      onChange({ primary, related: related.filter(entry => entry !== repo) })
    }
  }
  return <fieldset className={css.repositoryFields} aria-describedby={`${id}-help`}>
    <legend>{t('associatedRepositories')}</legend>
    <p id={`${id}-help`} className={css.meta}>{t(analysis ? 'boardAnalysisRepositoryHelp' : 'repositoryFieldHelp')}</p>
    {!repositories.length ? <p className={css.meta}>{t('noRepositories')}</p> : <div className={css.repositoryOptions}>
      {repositories.map(repo => <Checkbox key={repo.id} className={css.formChoice} label={repo.path}
        checked={repo.id === primary || related.includes(repo.id)} onChange={(checked) => { toggle(repo.id, checked) }} />)}
    </div>}
    {selected.length > 1 && <SelectField t={t} disabled={disabled} label={t('repository')} selectedId={primary ?? undefined} placeholder={t('select')}
      items={selected.map(repo => selectItem(repo.id, repo.path))}
      change={(next) => { onChange({ primary: next, related: selected.filter(repo => repo.id !== next).map(repo => repo.id) }) }} />}
  </fieldset>
}

const workspaceKinds = {
  default: 'boardWorkspaceDefault', repository: 'boardWorkspaceRepository',
  'common-parent': 'boardWorkspaceCommonParent', symlink: 'boardWorkspaceSymlink',
} as const satisfies Record<AnalysisWorkspacePreview['kind'], Key>

type WorkspaceReply = Awaited<ReturnType<Commands['previewAnalysis']>>

function useWorkspacePreview(preview: Commands['previewAnalysis'], selection: RepositorySelection, enabled: boolean, directoryName?: string, editing?: RequirementId) {
  const [attempt, setAttempt] = useState(0)
  const request = useMemo(() => enabled ? { selection, directoryName, editing } : undefined,
    [selection, directoryName, enabled, attempt, editing])
  const [settled, setSettled] = useState<{ request: typeof request; reply?: WorkspaceReply }>()
  useEffect(() => {
    if (request === undefined) return
    const controller = new AbortController()
    const { signal } = controller
    const { primary, related } = request.selection
    void preview(primary, related, request.directoryName, request.editing, signal).then(
      (reply) => { if (!signal.aborted) setSettled({ request, reply }) },
      () => { if (!signal.aborted) setSettled({ request }) },
    )
    return () => { controller.abort() }
  }, [preview, request])
  const current = request !== undefined && settled?.request === request ? settled : undefined
  const reply = current?.reply
  let error: Key | undefined
  if (current && !reply?.ok) {
    const invalid = reply?.error.code === 'requirementsPipeline/refused' && reply.error.details.reason === 'invalid'
    error = invalid ? 'boardWorkspaceInvalid' : 'boardWorkspaceFailed'
  }
  return {
    value: reply?.ok ? reply.value : undefined,
    loading: request !== undefined && current === undefined,
    error,
    retry: () => { setAttempt(current => current + 1) },
  } as const
}

function useAnalysisWorkspace(
  commands: Pick<Commands, 'previewAnalysis'>, selection: RepositorySelection, enabled: boolean, directoryName: string, editing?: RequirementId,
) {
  const base = useWorkspacePreview(commands.previewAnalysis, selection, enabled, undefined, editing)
  const needsName = base.value?.kind === 'symlink'
  const named = useWorkspacePreview(commands.previewAnalysis, selection, needsName && directoryName !== '', directoryName, editing)
  return { base, named, needsName, ready: !enabled || (needsName && directoryName !== '' ? !!named.value?.path : base.value !== undefined) }
}

function WorkspaceTarget({ workspace, t }: { workspace: AnalysisWorkspacePreview; t: T }) {
  return <>
    <p>{t(workspaceKinds[workspace.kind])}</p>
    {workspace.path !== null && <p className={css.meta}><bdi>{workspace.path}</bdi></p>}
    {workspace.kind === 'symlink' && <ul className={css.relatedRepositories} aria-label={t('boardWorkspaceLinks')}>
      {workspace.links.map(({ name, target }) => <li key={name}>{t('boardWorkspaceLink', { name, target })}</li>)}
    </ul>}
  </>
}

function AnalysisWorkspaceFields({ workspace, directoryName, setDirectoryName, t }: {
  workspace: ReturnType<typeof useAnalysisWorkspace>
  directoryName: string
  setDirectoryName: (name: string) => void
  t: T
}) {
  const id = useId()
  const { base, named, needsName } = workspace
  const pending = base.loading || named.loading
  const error = named.error ?? base.error
  const target = named.value ?? base.value
  return <section className={boardCss.formRow} aria-labelledby={`${id}-title`}>
    <span id={`${id}-title`}>{t('boardWorkspace')}</span>
    <div className={boardCss.workspaceFields}>
      {target && <WorkspaceTarget workspace={target} t={t} />}
      {needsName && base.value?.kind === 'symlink' && <>
        {target?.path === null && <p className={css.meta}>{t('boardWorkspaceRoot', { path: base.value.analysisRoot })}</p>}
        <label>{t('boardWorkspaceDirectory')}<Input value={directoryName} maxLength={80}
          aria-invalid={named.error !== undefined} aria-describedby={named.error ? `${id}-error` : undefined}
          onChange={(event) => { setDirectoryName(event.currentTarget.value) }} /></label>
      </>}
      {pending && <p className={css.meta} role="status">{t('boardWorkspaceChecking')}</p>}
      {error && <div className={boardCss.controls}>
        <p id={`${id}-error`} className={css.notice} role="alert">{t(error)}</p>
        <Button size="sm" variant="outline" onClick={named.error ? named.retry : base.retry}>{t('boardWorkspaceRetry')}</Button>
      </div>}
    </div>
  </section>
}

function DesignChoice({ mode, change, state, t, disabled }: {
  mode: DesignMode
  change: (value: DesignMode) => void
  state: PipelineState
  t: T
  disabled: boolean
}) {
  const id = useId()
  const options = [
    { value: 'interactive', label: t('boardDesignChat') },
    { value: 'automatic', label: t('boardDesignAuto') },
  ] as const
  return <div className={boardCss.designChoice}>
    <span>{t('boardDesignMode')}</span>
    <SegmentedControl id={id} label={t('boardDesignMode')} options={options} value={mode} onChange={change} disabled={disabled} />
    {options.map(({ value }) => <div key={value} id={id + '-' + value + '-panel'} hidden={mode !== value}
      role="tabpanel" aria-labelledby={id + '-' + value}>
      <p className={css.meta}>{t(value === 'interactive' ? 'boardDesignChatHelp' : 'boardDesignAutoHelp')}</p>
      {value === 'automatic' && !stageAutomatic(state, 'design') && <p className={css.meta}>{t('boardDesignOff')}</p>}
    </div>)}
  </div>
}

/** Edit and confirm a new requirement, optionally from a discussion draft.
 * @param props - Creation commands, owner settings and optional draft.
 * @returns A modal with the selected workflow, checkouts and acceptance criteria.
 */
export function NewRequirement({ state, repositories, defaults, commands, t, readOnly, onClose, onCreated, draft, onSave }: {
  repositories: readonly Repository[]
  state: PipelineState
  defaults: PipelineState['defaults']
  commands: Pick<Commands, 'previewAnalysis' | 'createWithAnalysis'>
  t: T
  readOnly: boolean
  onClose: () => void
  onCreated: (id: RequirementId) => void
  draft?: IntakeDraft | undefined
  onSave?: ((fields: IntakeFields) => Promise<RemoteResult<void>>) | undefined
}) {
  const formId = useId()
  const form = useRef<HTMLFormElement>(null)
  const sequence = useRef(draft?.tasks.length ?? 0)
  const [selection, setSelection] = useState<RepositorySelection>({ primary: null, related: [] })
  const [tasks, setTasks] = useState<number[]>(() => draft?.tasks.map((_task, index) => index + 1) ?? [])
  const [registered, setRegistered] = useState(draft !== undefined)
  const [priority, setPriority] = useState<Priority>('normal')
  const [workflow, setWorkflow] = useWorkflowSelection(state)
  const [designMode, setDesignMode] = useState<DesignMode>('interactive')
  const design = offersDesign(state, workflow)
  const requiresRelated = workflow?.template === 'multi-repo' && workflow.version === 1 && !selection.related.length
  const standard = standardDelivery(workflow)
  const flow = { ...defaults ?? defaultPipelineDefaults, analysis: standard && (defaults ?? defaultPipelineDefaults).analysis }
  const [directoryName, setDirectoryName] = useState('')
  const workspace = useAnalysisWorkspace(commands, selection, flow.analysis && !readOnly, directoryName)
  const description = useRef<HTMLTextAreaElement>(null)
  const markdown = useRef<HTMLInputElement>(null)
  const [markdownBusy, setMarkdownBusy] = useState(false)
  const [markdownError, setMarkdownError] = useState<Key>()
  const { action, busy, failure } = usePipelineAction(t)
  const fieldsOf = (data: FormData): IntakeFields => ({
    title: field(data, 'title'), description: field(data, 'description'),
    tasks: tasks.map(id => ({ title: field(data, 'title-' + id), criteria: field(data, 'criteria-' + id) })),
  })
  const close = () => {
    if (busy) return
    if (readOnly || !onSave || !form.current) { onClose(); return }
    const fields = fieldsOf(new FormData(form.current))
    if (draft && fields.title === draft.title && fields.description === draft.description &&
      JSON.stringify(fields.tasks) === JSON.stringify(draft.tasks)) { onClose(); return }
    action(() => onSave(fields), onClose)
  }
  const appendMarkdown = async (file: File) => {
    setMarkdownError(undefined)
    if (file.size > 64_000) { setMarkdownError('boardMarkdownTooLong'); return }
    setMarkdownBusy(true)
    try {
      const text = await file.text()
      const field = description.current
      if (!field) return
      const next = field.value ? `${field.value}\n\n${text}` : text
      if (next.length > field.maxLength) setMarkdownError('boardMarkdownTooLong')
      else field.value = next
    } catch (_readFailed) {
      setMarkdownError('boardMarkdownFailed')
    } finally {
      setMarkdownBusy(false)
    }
  }
  return <Modal open onClose={close} title={t(draft ? 'intakeConfirmDraft' : 'create')} closeLabel={t('close')} className={boardCss.detailDialog ?? ''}
    contentClassName={css.createContent ?? ''} footer={<>
      <Button variant="outline" disabled={busy} onClick={close}>{t(draft ? 'intakeKeepDiscussing' : 'cancel')}</Button>
      <Button variant="primary" type="submit" form={formId} disabled={busy || markdownBusy || readOnly || !workflow || requiresRelated || !workspace.ready}>{t(busy ? 'creating' : 'createSubmit')}</Button>
    </>}>
    <form ref={form} className={css.createForm} id={formId} onSubmit={(event) => { submit(event, (data) => {
      if (readOnly || markdownBusy || !workflow || requiresRelated || !workspace.ready) return
      action(() => commands.createWithAnalysis({
        ...fieldsOf(data), repo: selection.primary, relatedRepos: selection.related, priority,
        workflow, ...(design ? { designMode } : {}), ...(draft || registered ? { registerOnly: registered } : {}),
        ...(flow.analysis && workspace.needsName && directoryName !== '' ? { directoryName } : {}),
      }), onCreated)
    }) }}>
      <fieldset className={css.formFields} disabled={busy || readOnly}>
        <WorkflowPicker state={state} t={t} selected={workflow} change={setWorkflow} disabled={busy || readOnly} />
        {design && <DesignChoice mode={designMode} change={setDesignMode} state={state} t={t} disabled={busy || readOnly} />}
        <Checkbox className={css.formChoice} label={t('boardRegisterOnly')} checked={registered} onChange={setRegistered} />
        <label className={boardCss.formRow}>{t('title')}<Input name="title" defaultValue={draft?.title} maxLength={200} required /></label>
        <div className={boardCss.formRow}>
          <label htmlFor={`${formId}-description`}>{t('description')}</label>
          <div className={boardCss.editor}>
            <textarea id={`${formId}-description`} ref={description} name="description" defaultValue={draft?.description} rows={8} maxLength={16_000} />
            <div className={boardCss.controls}>
              <input ref={markdown} type="file" accept=".md,.markdown,text/markdown" hidden onChange={(event) => {
                const file = event.currentTarget.files?.[0]
                event.currentTarget.value = ''
                if (file) void appendMarkdown(file)
              }} />
              <Button size="sm" variant="outline" disabled={markdownBusy} onClick={() => { markdown.current?.click() }}>{t('boardMarkdownImport')}</Button>
              <Button size="sm" variant="outline" disabled title={t('boardImagesUnavailable')}>{t('boardImageAttachment')}</Button>
            </div>
            {markdownError && <p className={css.notice} role="alert">{t(markdownError)}</p>}
          </div>
        </div>
        <SelectField t={t} disabled={busy || readOnly} label={t('priority')} className={boardCss.formRow} selectedId={priority}
          items={priorities.map(value => selectItem(value, t(value)))} change={setPriority} />
        <RepositoryFields repositories={repositories} selection={selection} onChange={setSelection}
          analysis={flow.analysis} disabled={busy || readOnly} t={t} />
        {requiresRelated && <p className={css.notice}>{t('relatedRequired')}</p>}
        {flow.analysis && <AnalysisWorkspaceFields workspace={workspace} directoryName={directoryName}
          setDirectoryName={setDirectoryName} t={t} />}
        <section className={css.creationCriteria}>
          <div className={css.sectionHeading}><h3>{t('initialCriteria')}</h3>
            <Button size="sm" variant="outline" disabled={tasks.length >= 50} onClick={() => {
              const id = ++sequence.current
              setTasks(current => [...current, id])
            }}>{t('add')}</Button>
          </div>
          {tasks.map((id, index) => <fieldset className={css.criterionDraft} key={id}>
            <legend>{t('criterionNumber', { number: index + 1 })}</legend>
            <label>{t('subtask')}<Input name={`title-${id}`} defaultValue={draft?.tasks[id - 1]?.title} maxLength={200} required /></label>
            <label>{t('criterion')}<textarea name={`criteria-${id}`} defaultValue={draft?.tasks[id - 1]?.criteria} rows={2} maxLength={2_000} required /></label>
            <Button size="sm" onClick={() =>{  setTasks(current => current.filter(entry => entry !== id)) }}>{t('removeSubtask')}</Button>
          </fieldset>)}
        </section>
      </fieldset>
      {(readOnly || failure) && <p className={css.notice} role="alert">{readOnly ? t('snapshotFailed') : failure}</p>}
    </form>
  </Modal>
}

function EditRepositories({ item, repositories, commands, t, locked, readOnly, onClose }: {
  item: Requirement
  repositories: readonly Repository[]
  commands: Commands
  t: T
  locked: boolean
  readOnly: boolean
  onClose: () => void
}) {
  const formId = useId()
  const [selection, setSelection] = useState<RepositorySelection>(() => ({ primary: item.repo, related: item.relatedRepos ?? [] }))
  const [directoryName, setDirectoryName] = useState(item.analysis?.directoryName ?? '')
  const { action, busy, failure } = usePipelineAction(t)
  const close = () => { if (!busy) onClose() }
  const disabled = readOnly || locked
  const refusal = locked ? t('repositoriesLocked') : failure
  const changingPlan = item.analysis?.status === 'queued' && !locked
  const workspace = useAnalysisWorkspace(commands, selection, changingPlan && !disabled, directoryName, item.id)
  const changed = selection.primary !== item.repo || selection.related.length !== (item.relatedRepos?.length ?? 0)
    || selection.related.some(repo => !item.relatedRepos?.includes(repo))
    || (changingPlan && workspace.needsName && directoryName !== item.analysis?.directoryName)
  return <Modal open onClose={close} title={t('editRepositories')} closeLabel={t('close')} className={css.createDialog ?? ''}
    contentClassName={css.createContent ?? ''} footer={<>
      <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
      <Button variant="primary" type="submit" form={formId} disabled={busy || disabled || !changed || !workspace.ready}>
        {t(busy ? 'savingRepositories' : 'saveRepositories')}
      </Button>
    </>}>
    <form className={css.createForm} id={formId} onSubmit={(event) => {
      event.preventDefault()
      if (!disabled && changed && workspace.ready) action(() => commands.setRepositories(
        item.id, selection.primary, selection.related, changingPlan && workspace.needsName ? directoryName || undefined : undefined,
      ), onClose)
    }}>
      {item.repo === null && item.stage === 'design' && <p className={css.meta}>{t('pipelineBind')}</p>}
      <fieldset className={css.formFields} disabled={busy || disabled}>
        <RepositoryFields repositories={repositories} selection={selection} onChange={setSelection}
          analysis={changingPlan} disabled={busy || disabled} t={t} />
        {changingPlan && <AnalysisWorkspaceFields workspace={workspace} directoryName={directoryName}
          setDirectoryName={setDirectoryName} t={t} />}
      </fieldset>
      {(readOnly || locked || failure) && <p className={css.notice} role="alert">
        {readOnly ? t('snapshotFailed') : refusal}
      </p>}
    </form>
  </Modal>
}

function DeleteRequirement({ title, active, readOnly, t, onCancel, remove, onDeleted }: {
  title: string
  active: boolean
  readOnly: boolean
  t: T
  onCancel: () => void
  remove: () => ReturnType<Commands['removeRequirement']>
  onDeleted: () => void
}) {
  const { action, busy, failure } = usePipelineAction(t, { running: 'boardDeleteRunning' })
  const close = () => { if (!busy) onCancel() }
  const reason = active ? t('boardDeleteRunning') : undefined
  const blocked = readOnly ? t('snapshotFailed') : reason
  const currentNotice = busy ? undefined : blocked
  const notice = failure ? t('boardDeleteFailure', { error: failure }) : currentNotice
  return <Modal open tone="warning" title={t('boardDeleteTitle')} closeLabel={t('close')} onClose={close}
    description={t('boardDeleteDescription', { title })} className={boardCss.deleteDialog ?? ''}
    contentClassName={boardCss.deleteContent ?? ''} footer={<>
      <Button variant="outline" disabled={busy} data-modal-autofocus onClick={close}>{t('cancel')}</Button>
      <Button variant="primary" disabled={busy || blocked !== undefined} onClick={() => { action(remove, onDeleted) }}>
        {t(busy ? 'boardDeleting' : 'boardDelete')}
      </Button>
    </>}>
    {notice && <p className={css.notice} role="alert">{notice}</p>}
  </Modal>
}

function AnalysisInfo({ analysis, t }: { analysis: InitialAnalysis; t: T }) {
  const state = analysisProgress[analysis.status]
  return <section className={css.detailSection}>
    <h3>{t('boardAnalysisDetail')}</h3>
    <p className={css.status} data-tone={state.tone} role="status">{t(state.statusKey)}</p>
    <div className={boardCss.workspaceFields}><WorkspaceTarget workspace={analysis.workspace} t={t} /></div>
    {analysis.failure && <p className={css.notice} role="alert">
      {t(analysis.failure === 'workspace' ? 'boardAnalysisWorkspaceFailure' : 'boardAnalysisExecutionFailure')}
    </p>}
    {analysis.failure === 'workspace' && analysis.error && <p className={css.meta}>{analysis.error}</p>}
  </section>
}

type CardOperation = 'block' | Trigger

function isTriggerOperation(operation: CardOperation): operation is Trigger {
  return operation === 'run' || operation === 'chat' || operation === 'finalize'
}

function RequirementOperation({ item, operation, disabled, commands, t, onClose }: {
  item: Requirement
  operation: CardOperation
  disabled: boolean
  commands: Commands
  t: T
  onClose: () => void
}) {
  const [input, setInput] = useState('')
  const { action, busy, failure } = usePipelineAction(t)
  const needsReason = operation === 'block'
  const close = () => { if (!busy) onClose() }
  const save = () => { action(() => {
    switch (operation) {
      case 'block': return commands.block(item.id, input)
      default: return commands.invoke(item.id, operation, input, null, item.visit)
    }
  }, onClose) }
  return <Modal open onClose={close} title={t(operation)} description={item.title} closeLabel={t('close')}
    className={boardCss.reasonDialog ?? ''} contentClassName={boardCss.reasonContent ?? ''} footer={<>
      <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
      <Button variant="primary" disabled={disabled || busy || (needsReason && !input.trim())} onClick={save}>
        {t(operation)}
      </Button>
    </>}>
    <label className={boardCss.operationField}>{t(needsReason ? 'reason' : 'input')}
      <textarea data-modal-autofocus rows={4} maxLength={operation === 'block' ? 1_000 : 16_000}
        value={input} disabled={disabled || busy} onChange={(event) => { setInput(event.currentTarget.value) }} />
    </label>
    {disabled && <p className={css.notice} role="alert">{t('requestBlocked')}</p>}
    {failure && <p className={css.notice} role="alert">{failure}</p>}
  </Modal>
}

function TransitionHistory({ item, runs, t }: { item: Requirement; runs: readonly Run[]; t: T }) {
  const recorded = item.transitions ?? [{ stage: item.stage, visit: item.visit }]
  const firstRecorded = recorded[0]
  const transitions: StageTransition[] = []
  for (const run of runs) {
    if (firstRecorded !== undefined && run.visit >= firstRecorded.visit) break
    if (transitions.at(-1)?.stage !== run.stage) transitions.push({ stage: run.stage, visit: run.visit })
  }
  if (firstRecorded !== undefined && transitions.at(-1)?.stage === firstRecorded.stage) transitions.pop()
  transitions.push(...recorded)
  const title = useId()
  return <section className={css.detailSection} aria-labelledby={title}>
    <h3 id={title}>{t('boardTransitionHistory')}</h3>
    <ol className={boardCss.transitionList}>
      {transitions.map(({ stage, visit, actor, rollback, reason }) => <li key={visit} className={boardCss.transitionEntry}>
        <span className={boardCss.transitionStage}>{t(stage)}</span>
        {actor === 'owner' && <span>{t(rollback ? 'boardRollbackRecord' : 'boardTransitionOwner')}</span>}
        {actor && actor !== 'owner' && <span>{t('boardTransitionAutomatic', { stage: t(actor) })}</span>}
        {reason && <span>{reason}</span>}
      </li>)}
    </ol>
  </section>
}

function RequirementDetail({
  state, item, progress, runs, repositories, repositoryPaths, commands, t, readOnly, onClose,
  remove, onDeleted, initialDocument, initialVisit, initialReviewVisit,
}: {
  state: PipelineState
  item: Requirement
  progress: Progress
  runs: readonly Run[]
  repositories: readonly Repository[]
  repositoryPaths: ReadonlyMap<RepositoryId, string>
  commands: Commands
  t: T
  readOnly: boolean
  onClose: () => void
  initialDocument?: string | undefined
  initialVisit?: number | undefined
  initialReviewVisit?: number | undefined
  remove: () => ReturnType<Commands['removeRequirement']>
  onDeleted: () => void
}) {
  const [editingRepositories, setEditingRepositories] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const analysis = item.analysis
  const repositoriesLocked = !canEditRepositories(item, runs)
    || runs.some(run => holdsCheckout(run))
  const primaryPath = item.repo === null ? undefined : repositoryPaths.get(item.repo)
  const relatedPaths = (item.relatedRepos ?? []).flatMap((repo) => {
    const path = repositoryPaths.get(repo)
    return path === undefined ? [] : [{ repo, path }]
  })
  const { action, busy, failure } = usePipelineAction(t)
  const deleteBlocked = item.analysis?.status === 'preparing' || item.analysis?.status === 'running'
    || runs.some(run => holdsCheckout(run) || openDiscussion(run))
  const actionDisabled = busy || deleteBlocked || readOnly
  const close = () => { if (!confirmingDelete) onClose() }
  const documentId = useId()
  const [selectedDocument, setSelectedDocument] = useState(initialDocument ?? '')
  const intakeSessionId = item.intakeSessionId
  const documents = useMemo(() => archivedDocuments(item, runs), [item, runs])
  const original = { value: '', id: `${documentId}-original`, panelId: `${documentId}-original-panel`, label: t('boardOriginalRequirement') }
  const documentTabs = documents.map(document => ({
    value: document.nodeId, id: `${documentId}-node-${document.nodeId}`, panelId: `${documentId}-panel-${document.nodeId}`,
    label: document.name || t(document.stage),
  }))
  const activeTab = documentTabs.find(tab => tab.value === selectedDocument)
  const markdownLabels = useMemo(() => ({
    code: { copyLabel: t('boardDocumentCopyCode'), copiedLabel: t('boardDocumentCopiedCode') }, footnotes: t('boardDocumentFootnotes'),
  }), [t])
  const deleteLabel = t('boardDelete')
  return <Modal open headless onClose={close} title={item.title} className={boardCss.documentDialog ?? ''}>
    <header className={boardCss.detailTitleBar}>
      <h2 className={boardCss.detailTitle}>{item.title}</h2>
      <div className={boardCss.detailTitleActions}>
        <Tooltip label={deleteBlocked ? t('boardDeleteRunning') : deleteLabel} side="bottom" align="end"
          delayMs={500} focusDelayMs={500} disabled={confirmingDelete} portal>
          <Button size="sm" className={boardCss.iconButton} aria-label={deleteLabel} aria-haspopup="dialog"
            disabled={actionDisabled} onClick={() => { setConfirmingDelete(true) }}>
            <IconTrashOutlineRegular size={14} />
          </Button>
        </Tooltip>
        <Button size="sm" className={boardCss.iconButton} aria-label={t('close')} onClick={close}>
          <IconCloseOutlineRegular size={14} />
        </Button>
      </div>
    </header>
    <div className={boardCss.detailBody}>
      <div className={css.detailIdentity}>
        <div className={css.statusLine}>
          <span>{t(item.stage)}</span>
          {item.flow?.designMode && <span>{t(item.flow.designMode === 'automatic' ? 'boardDesignAuto' : 'boardDesignChat')}</span>}
          {item.stage !== 'done' && <span className={css.status} data-tone={progress.tone}>{t(progress.statusKey)}</span>}
        </div>
        <div className={css.cardMeta}>
          <span className={css.meta}>{t('priorityValue', { priority: t(priorityOf(item)) })}</span>
          {item.autoExcluded && <span className={css.exclusion}>{t('excludedAutomatic')}</span>}
        </div>
      </div>
      {failure && <p className={css.notice} role="alert">{failure}</p>}
      <SegmentedTabs items={[original, ...documentTabs]} value={activeTab?.value ?? original.value}
        label={t('boardDocumentTabs')} className={boardCss.documentTabs} size="sm" onChange={setSelectedDocument} />
      <section className={css.detailSection} role="tabpanel" id={original.panelId} aria-labelledby={original.id}
        tabIndex={0} hidden={activeTab !== undefined}>
        <h3>{t('requirementsAndCriteria')}</h3>
        {item.description && <div className={boardCss.documentMarkdown}>
          <MarkdownText text={item.description} labels={markdownLabels} omitHtml />
        </div>}
        {item.tasks.length === 0 ? <p className={css.meta}>{t('noCriteria')}</p> : <ol className={css.criteriaList}>
          {item.tasks.map((task, index) => <li key={`${item.id}:${index}`}>
            <strong>{task.title}</strong><p className={css.description}>{task.criteria}</p>
          </li>)}
        </ol>}
        {analysis && analysis.status !== 'success' && <AnalysisInfo analysis={analysis} t={t} />}
        {item.stage !== 'done' && <details className={css.addCriteria}>
          <summary>{t('add')}</summary>
          <form onSubmit={(event) =>{  submit(event, (data, reset) =>{  action(() => commands.addCriterion(item.id, field(data, 'title'), field(data, 'criteria')), reset) }) }}>
            <fieldset className={css.stageFields}
              disabled={busy || readOnly || runs.some(holdsCheckout) || item.workflow?.groups.some(group => !group.closed)}>
              <label>{t('subtask')}<Input name="title" maxLength={200} required /></label>
              <label>{t('criterion')}<textarea name="criteria" rows={2} maxLength={2_000} required /></label>
              <Button variant="outline" type="submit">{t('saveSubtask')}</Button>
            </fieldset>
          </form>
        </details>}
        <section className={css.detailSection}>
          <div className={css.sectionHeading}>
            <h3>{t('associatedRepositories')}</h3>
            {!repositoriesLocked && <Button variant="outline" size="sm" disabled={readOnly || busy}
              onClick={() => { setEditingRepositories(true) }}>{t('editRepositories')}</Button>}
          </div>
          {primaryPath === undefined ? <p className={css.meta}>{t('noAssociatedRepositories')}</p>
            : <p className={css.meta}>{t('repository')}: <bdi>{primaryPath}</bdi></p>}
          {item.repo && primaryPath && item.stage !== 'done' && <ChangeRequestLink item={item} repo={item.repo} path={primaryPath}
            commands={commands} disabled={actionDisabled} t={t} />}
          {item.stage !== 'done' && relatedPaths.map(({ repo, path }) => <ChangeRequestLink key={repo} item={item} repo={repo}
            path={path} commands={commands} disabled={actionDisabled} t={t} />)}
          {!!relatedPaths.length && <ul aria-label={t('relatedRepositories')} className={css.relatedRepositories}>
            {relatedPaths.map(({ repo, path }) => <li key={repo}><bdi>{path}</bdi></li>)}
          </ul>}
        </section>
      </section>
      {documents.map(document => <section key={`${document.nodeId}:${document.runId}`} role="tabpanel" tabIndex={0}
        id={`${documentId}-panel-${document.nodeId}`} aria-labelledby={`${documentId}-node-${document.nodeId}`}
        hidden={activeTab?.value !== document.nodeId} className={boardCss.documentPanel}>
        <DocumentEditor document={document} active={activeTab?.value === document.nodeId} item={item.id} commands={commands}
          readOnly={readOnly} labels={markdownLabels} t={t} />
      </section>)}
      {intakeSessionId && <Button size="sm" variant="outline" disabled={busy} onClick={() => {
        action(async () => {
          await commands.openSession(intakeSessionId)
          return { ok: true, value: undefined }
        })
      }}>{t('intakeReadDiscussion')}</Button>}
      {item.workflow && <WorkflowProgress item={item} state={state} commands={commands} t={t} readOnly={readOnly}
        initialVisit={initialVisit} initialReviewVisit={initialReviewVisit} />}
      {item.workflow && <Activity id={item.id} t={t} commands={commands} />}
      <TransitionHistory item={item} runs={runs} t={t} />
    </div>
    <footer className={boardCss.detailFooter}>
      <Button variant="outline" onClick={close}>{t('backToBoard')}</Button>
    </footer>
    {editingRepositories && <EditRepositories item={item} repositories={repositories} commands={commands} t={t}
      locked={repositoriesLocked} readOnly={readOnly} onClose={() => { setEditingRepositories(false) }} />}
    {confirmingDelete && <DeleteRequirement title={item.title} active={deleteBlocked} readOnly={readOnly} t={t}
      remove={remove} onCancel={() => { setConfirmingDelete(false) }} onDeleted={onDeleted} />}
  </Modal>
}

function StageAutomaticSwitch({ stage, enabled, allowed, commands, readOnly, t }: {
  stage: AutomaticMilestone
  enabled: boolean
  allowed: boolean
  commands: Commands
  readOnly: boolean
  t: T
}) {
  const hint = useId()
  const { action, busy, failure } = usePipelineAction(t)
  return <div className={css.stageAutomatic}>
    <div className={css.stageAutomaticRow}>
      <span className={css.meta}>{t('automaticLabel')}</span>
      <Switch checked={allowed && enabled} disabled={readOnly || busy || !allowed} label={t('stageAutomatic', { stage: t(stage) })}
        describedBy={(!allowed || (stage === 'audit' && enabled)) ? hint : undefined}
        onChange={(next) => { action(() => commands.setStageAutomatic(stage, next)) }} />
    </div>
    {!allowed && <p id={hint} className={css.meta}>{t('boardNodeAutomationOff')}</p>}
    {allowed && stage === 'audit' && enabled && <p id={hint} className={css.meta}>{t('autoAuditHint')}</p>}
    {failure && <p className={css.notice} role="alert">{failure}</p>}
  </div>
}

function RequirementCard({ item, progress, runs, commands, readOnly, multi, selected, t, onOpen, onToggle, date }: {
  item: Requirement
  progress: Progress
  runs: readonly Run[]
  commands: Commands
  readOnly: boolean
  multi: boolean
  selected: boolean
  t: T
  onOpen: (trigger: HTMLButtonElement, document?: string) => void
  onToggle: () => void
  date: Intl.DateTimeFormat
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const card = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<'button' | { x: number; y: number }>()
  const [reviewing, setReviewing] = useState<Run>()
  const [operation, setOperation] = useState<{ kind: CardOperation; visit: number }>()
  const [showHistory, setShowHistory] = useState(false)
  const [rollbackVisit, setRollbackVisit] = useState<number>()
  const { action, navigate, busy, failure } = usePipelineAction(t)
  const retry = failedRun(progress.latest)
  const canAttempt = progress.canRun || (retry?.initialAnalysis && !analysisPending(item.analysis))
  const lastRun = runs.at(-1)
  const analysisArchive = menu === undefined ? undefined : archivedDocuments(item, runs).find(document => document.stage === 'analysis')
  const history = runs.filter(run => run.stage === item.stage && closedSession(run)).reverse()
  const currentHistory = history.filter(run => run.visit === item.visit)
  const earlierHistory = history.filter(run => run.visit < item.visit)
  const active = progress.tone === 'running'
  const disabled = busy || readOnly
  const stageDisabled = disabled || active
  const priority = priorityOf(item)
  const mode = progress.discussion && item.stage === 'design' ? item.flow?.designMode : undefined
  const waiting = item.waiting === 'manual' && mode === 'interactive' && !item.registered && !item.manualResume
    ? undefined : item.waiting
  const hint = waiting && Object.hasOwn(waitLabels, waiting) ? waitLabels[waiting as keyof typeof waitLabels] : progress.hint
  const label = t('cardActions', { title: item.title })
  const discussion = multi ? undefined : progress.discussion
  const acceptance = discussion?.existing ? 'pipelineOpenAcceptance' : 'pipelineNewAcceptance'
  const design = discussion?.existing ? 'boardOpenDiscussion' : 'boardStartDiscussion'
  const discussionLabel = t(item.stage === 'acceptance' ? acceptance : design)
  const historyRows = (entries: readonly Run[]) => <ul className={boardCss.sessionHistory}>{entries.map((run) => {
    const time = run.ended ?? run.started
    const status = run.status === 'failed' ? 'runFailed' : run.status
    return <li key={run.id}>
      <span>{t('pipelineHistoryLabel', { kind: t(isDiscussion(run) ? 'pipelineHistoryDiscussion' : 'pipelineHistoryExecution'),
        status: t(status), date: date.format(time) })}</span>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => {
        navigate(async () => { await commands.openSession(run.sessionId); setShowHistory(false) })
      }}>{t('pipelineHistoryOpen')}</Button>
    </li>
  })}</ul>
  const select = (command: () => void) => {
    setMenu(undefined)
    command()
  }
  const menuFocus = () => menu === 'button' ? trigger.current : card.current
  const openOperation = (kind: CardOperation) => {
    select(() => { setOperation({ kind, visit: item.visit }) })
  }
  const canChangeStage = item.stage !== 'done' && !item.block
  return <li className={boardCss.requirementCard} data-excluded={!!item.autoExcluded}
    data-selected={multi && selected}>
    <button ref={card} className={boardCss.item} type="button" aria-pressed={multi ? selected : undefined}
      aria-label={multi ? t('boardSelectItem', { title: item.title }) : item.title} aria-haspopup={multi ? undefined : 'dialog'}
      onClick={(event) => { if (multi) onToggle(); else onOpen(event.currentTarget) }}
      onContextMenu={(event) => {
        if (multi) return
        event.preventDefault()
        event.currentTarget.focus({ preventScroll: true })
        setMenu(event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : 'button')
      }}>
      <span className={boardCss.itemHeading}>
        <span className={boardCss.itemTitle}>{item.title}</span><span className={boardCss.tag}>{t(item.stage)}</span>
      </span>
      <span className={boardCss.cardMeta}>
        <span className={css.status} data-tone={progress.tone}>{t(progress.statusKey)}</span>
        {mode && <span className={boardCss.tag}>{t(mode === 'automatic' ? 'boardDesignAuto' : 'boardDesignChat')}</span>}
        {item.branches && <span className={boardCss.tag}>{t('activityBranches', { count: item.branches.length })}</span>}
        {progress.latest?.stageResult?.verdict === 'fail' && <span className={boardCss.tag} data-tone="warn">{t('activityFailure')}</span>}
        {item.autoExcluded && <span className={boardCss.tag} data-tone="warn">{t('boardExcluded')}</span>}
        {!!item.feedback && <span className={boardCss.tag} data-tone="warn">{t('boardReworked')}</span>}
      </span>
      <span className={boardCss.cardMeta}>
        <span data-priority={priority}>{t('priorityValue', { priority: t(priority) })}</span>
        {lastRun && <time dateTime={new Date(lastRun.started).toISOString()}>{t('boardLastRunAt', { date: date.format(lastRun.started) })}</time>}
      </span>
      <span className={boardCss.itemSummary}>{item.description || t('boardNoDescription')}</span>
      {hint && <span className={boardCss.cardHint}>{t(hint)}</span>}
      {progress.latest?.outcome === 'modelUnavailable' && <span className={css.notice}>{t('pipelineModelUnavailable')}</span>}
    </button>
    {failure && <p className={css.cardFailure} role="alert">{failure}</p>}
    <div className={boardCss.cardActions}>
      {discussion && <Tooltip label={discussionLabel} side="bottom" delayMs={500} focusDelayMs={500} portal>
        <Button size="sm" className={boardCss.iconButton} aria-label={discussionLabel} disabled={disabled || discussion.disabled}
          onClick={() => { action(() => openDesignSession(commands, item.id, item.visit)) }}>
          {discussion.existing ? <ReferenceIconRegular kind="session" size={16} /> : <IconNewChatOutlineRegular size={16} />}
        </Button>
      </Tooltip>}
      <Menu open={menu !== undefined} onClose={() => { setMenu(undefined) }} align={menu === 'button' ? 'end' : 'start'}
        anchorPoint={typeof menu === 'object' ? menu : undefined} returnFocus={menuFocus} portal autoFocus
        anchor={<Tooltip label={label} side="bottom" delayMs={500} focusDelayMs={500} disabled={menu !== undefined} portal>
          <Button ref={trigger} size="sm" className={boardCss.iconButton} aria-label={label} aria-haspopup="menu"
            aria-expanded={menu !== undefined} onClick={() => { setMenu(value => value === 'button' ? undefined : 'button') }}
            onKeyDown={(event) => {
              if (!menu && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                event.preventDefault()
                setMenu('button')
              }
            }}><IconEllipsisOutlineRegular size={16} /></Button>
        </Tooltip>}>
        <MenuItemButton onSelect={() => { select(() => { const opener = menuFocus(); if (opener) onOpen(opener) }) }}>{t('openDetails')}</MenuItemButton>
        {analysisArchive && <MenuItemButton onSelect={() => { select(() => {
          const opener = menuFocus()
          if (opener) onOpen(opener, analysisArchive.nodeId)
        }) }}>{t('boardAnalysisArchive')}</MenuItemButton>}
        {item.registered && <MenuItemButton disabled={disabled} onSelect={() => {
          select(() => { action(() => commands.startRegistered(item.id)) })
        }}>{t('boardStartRegistered')}</MenuItemButton>}
        {rollbackDestination(item) && <MenuItemButton disabled={disabled} onSelect={() => {
          select(() => { setRollbackVisit(item.visit) })
        }}>{t('boardRollback')}</MenuItemButton>}
        {history.length > 0 && <MenuItemButton onSelect={() => { select(() => { setShowHistory(true) }) }}>
          {t('pipelineHistory')}
        </MenuItemButton>}
        {retry && !isDiscussion(retry) && (canChangeStage || item.stage === 'done')
          && canAttempt
          && <MenuItemButton disabled={stageDisabled} onSelect={() => {
            select(() => { action(() => commands.invoke(item.id, retry.trigger, '', retry.id, item.visit)) })
          }}>{t(retry.initialAnalysis ? 'boardAnalysisRetry' : 'retry')}</MenuItemButton>}
        {progress.canConfirm && <MenuItemButton disabled={stageDisabled} onSelect={() => {
          select(() => { setReviewing(progress.latest) })
        }}>{t(item.stage === 'audit' ? 'reviewAuditResult' : 'reviewResult')}</MenuItemButton>}
        {canAttempt && !progress.canConfirm && progress.choices.map(choice =>
          <MenuItemButton key={choice} disabled={stageDisabled} onSelect={() => { openOperation(choice) }}>
            {t(retry ? 'newAttempt' : choice)}
          </MenuItemButton>)}
        {canChangeStage && <MenuItemButton separatorBefore disabled={stageDisabled} onSelect={() => { openOperation('block') }}>
          {t('block')}
        </MenuItemButton>}
        {item.stage !== 'done' && item.block && <MenuItemButton separatorBefore disabled={stageDisabled}
          onSelect={() => { select(() => { action(() => commands.block(item.id, null)) }) }}>{t('unblock')}</MenuItemButton>}
        {item.stage !== 'done' && <MenuItemButton disabled={disabled} separatorBefore onSelect={() => {
          select(() => { action(() => commands.setAutoExcluded(item.id, !item.autoExcluded)) })
        }}>{t(item.autoExcluded ? 'includeAutomatic' : 'excludeAutomatic')}</MenuItemButton>}
        {item.stage !== 'done' && priorities.filter(value => value !== priority).map(value =>
          <MenuItemButton key={value} disabled={disabled} onSelect={() => {
            select(() => { action(() => commands.setPriority(item.id, value)) })
          }}>{t('setPriority', { priority: t(value) })}</MenuItemButton>)}
        {(['boardWithdraw', 'boardHide'] as const).map((key, index) => <MenuItemButton key={key}
          disabled separatorBefore={index === 0} disabledReason={t('boardUnsupported')} onSelect={() => {}}>{t(key)}</MenuItemButton>)}
      </Menu>
    </div>
    {rollbackVisit !== undefined && <RollbackDialog item={item} visit={rollbackVisit} commands={commands} t={t}
      onClose={() => { setRollbackVisit(undefined) }} />}
    {showHistory && <Modal open title={t('pipelineHistory')} closeLabel={t('close')} onClose={() => { setShowHistory(false) }}>
      {failure && <p className={css.notice} role="alert">{failure}</p>}
      <details><summary>{t('activityRun')}</summary>
        <FullHistory id={item.id} t={t} commands={commands} revision={item.visit} />
      </details>
      {currentHistory.length ? historyRows(currentHistory) : <p>{t('noRuns')}</p>}
      {earlierHistory.length > 0 && <details><summary>{t('pipelineHistoryEarlier')}</summary>{historyRows(earlierHistory)}</details>}
    </Modal>}
    {reviewing && <ReviewDialog item={item} run={reviewing} runs={runs} commands={commands} t={t}
      disabled={stageDisabled || !progress.canConfirm || progress.latest?.reviewId !== reviewing.reviewId}
      onClose={() => { setReviewing(undefined) }} />}
    {operation && <RequirementOperation item={item} operation={operation.kind}
      disabled={stageDisabled || item.visit !== operation.visit
        || (isTriggerOperation(operation.kind) ? !canAttempt : !canChangeStage)}
      commands={commands} t={t} onClose={() => { setOperation(undefined) }} />}
  </li>
}

const laneLimits = ['30', '10', 'all'] as const
const statusLabels = {
  all: 'activityAll', review: 'activityPending', active: 'running', blocked: 'blocked',
  failed: 'runFailed', manual: 'boardWaitManual', checkout: 'repositoryBusy',
} as const satisfies Record<string, Key>
const automationOrder = stages
const monitorOrder = [...automationOrder].reverse()

function Automation({ state, commands, readOnly, t, onOpen, onSchedule }: {
  state: PipelineState
  commands: Commands
  readOnly: boolean
  t: T
  onOpen: (id: RequirementId, trigger: HTMLButtonElement) => void
  onSchedule: () => void
}) {
  const [selected, setSelected] = useState<readonly AutomaticMilestone[]>(['analysis', 'development', 'audit'])
  const { action, busy, failure } = usePipelineAction(t)
  const [lastStage, setLastStage] = useState<Stage>()
  const toolbarHeading = useRef<HTMLHeadingElement>(null)
  const availability = automationOrder.filter(stage => configurableStage(state, stage) && !stageAutomatic(state, stage))
  const enable = availability.filter(stage => selected.includes(stage))
  const configured = automationOrder.filter(stage => state.stageAutomation?.includes(stage))
  const allSelected = availability.length > 0 && enable.length === availability.length
  const monitored = monitorOrder.flatMap((stage) => {
    const active = state.runs.filter(run => run.stage === stage && holdsCheckout(run))
    const allowed = configurableStage(state, stage)
    const enabled = allowed && stageAutomatic(state, stage)
    const draining = active.length > 0 && state.drainedStages?.includes(stage)
    const mode = enabled ? 'boardAutomationEnabled' : 'boardAutomationDisabled'
    const message = t(draining ? 'boardAutomationDraining' : mode)
    return active.length || enabled ? [{ stage, active, allowed, enabled, message }] : []
  })
  const configure = (targets: readonly AutomaticMilestone[], enabled: boolean) => {
    action(async () => {
      for (const stage of targets) {
        setLastStage(stage)
        const result = await commands.setStageAutomatic(stage, enabled)
        if (!result.ok) return result
      }
      return { ok: true, value: undefined }
    })
  }
  return <>
    <section className={boardCss.toolbar} aria-label={t('boardAutomation')}>
      <div className={boardCss.controls}>
        <h2 ref={toolbarHeading} tabIndex={-1}>{t('boardAutomation')}</h2>
        <div className={boardCss.controls} role="group" aria-label={t('boardAutomationStages')}>
          {availability.map(stage => <button key={stage} type="button" className={boardCss.phasePill} data-phase={stage}
            aria-pressed={selected.includes(stage)} disabled={busy || readOnly} onClick={() => {
              setSelected(current => current.includes(stage) ? current.filter(entry => entry !== stage) : [...current, stage])
            }}><span className={boardCss.dot} aria-hidden="true" />{t(stage)}</button>)}
        </div>
      </div>
      <div className={boardCss.controls}>
        <Button size="sm" variant="outline" disabled={readOnly || busy} aria-pressed={!!state.paused}
          onClick={() => { action(() => commands.pauseAutomation(!state.paused)) }}>{t(state.paused ? 'boardResume' : 'boardPause')}</Button>
        <Button size="sm" variant="outline" disabled={!configured.length || readOnly || busy} title={t('boardAutomationHint')}
          onClick={() => {
            toolbarHeading.current?.focus()
            configure(configured, false)
          }}>{t('boardDisableAllAutomation')}</Button>
        <Button size="sm" variant="outline" aria-haspopup="dialog" onClick={onSchedule}
          icon={<IconAlarmClockOutlineRegular size={14} />}>{t('boardSchedule')}</Button>
        <Button size="sm" variant="outline" disabled={!availability.length || readOnly || busy} aria-pressed={allSelected}
          onClick={() => { setSelected(allSelected ? [] : availability) }}>{t('boardSelectAll')}</Button>
        <Button variant="primary" size="sm" disabled={!enable.length || readOnly || busy} icon={<IconPlayOutlineRegular size={14} />}
          onClick={() => { configure(enable, true) }}>{t('boardEnableCount', { count: enable.length })}</Button>
      </div>
      {failure && <p className={boardCss.notice} role="alert">{lastStage === undefined ? failure
        : t('boardPartialFailure', { title: t(lastStage), error: failure })}</p>}
    </section>
    {!!monitored.length && <section className={boardCss.monitor} aria-label={t('boardAutomation')}>
      <h2>{t('boardAutomation')}</h2>
      <div className={boardCss.monitorCards}>
        {monitored.map(({ stage, active, allowed, enabled, message }) => <article key={stage}
          className={boardCss.monitorCard} data-phase={stage}>
          <header className={boardCss.monitorHeading}>
            <h3><span className={boardCss.dot} aria-hidden="true" />{t(stage)}</h3>
            <Switch checked={enabled} disabled={!allowed || busy || readOnly}
              label={t('boardStageAutomation', { stage: t(stage) })}
              title={t(!allowed ? 'boardNodeAutomationOff' : 'boardAutomationHint')}
              onChange={(next) => {
                if (!next && !active.length) toolbarHeading.current?.focus()
                configure([stage], next)
              }} />
          </header>
          <p>{message} · {t('boardActiveRuns', { count: active.length })}</p>
          {active.length ? active.map((run) => {
            const item = state.requirements.find(entry => entry.id === run.item)
            if (!item) return null
            return <div key={run.id} className={boardCss.liveRun}><span>{item.title}</span><Button variant="outline" size="sm"
              onClick={(event) => { onOpen(item.id, event.currentTarget) }}>{t('openDetails')}</Button></div>
          }) : <p>{t('boardNoActiveRuns')}</p>}
        </article>)}
      </div>
    </section>}
  </>
}

const importLimit = 30

function ImportRequirements({ state, commands, t, readOnly, onClose, onImported }: {
  state: PipelineState
  commands: Commands
  t: T
  readOnly: boolean
  onClose: () => void
  onImported: () => void
}) {
  const formId = useId()
  const [invalid, setInvalid] = useState(false)
  const [workflow, setWorkflow] = useWorkflowSelection(state)
  const [designMode, setDesignMode] = useState<DesignMode>('interactive')
  const design = offersDesign(state, workflow)
  const [selection, setSelection] = useState<RepositorySelection>({ primary: null, related: [] })
  const requiresRelated = workflow?.template === 'multi-repo' && workflow.version === 1 && !selection.related.length
  const [titles, setTitles] = useState('')
  const [start, setStart] = useState(false)
  const [preview, setPreview] = useState<{ requests: CreateWithAnalysisRequest[]; result: CreationPreview }>()
  const [created, setCreated] = useState<CreationRow[]>()
  const { action, busy, failure, clearFailure } = usePipelineAction(t)
  const close = () => { if (!busy) (created ? onImported : onClose)() }
  const rows = created ?? preview?.result.rows ?? []
  const statuses = { ready: 'boardImportReady', created: 'boardImportCreated', invalid: 'boardImportInvalid',
    workspace: 'boardWorkspaceFailed', duplicate: 'boardImportDuplicate' } as const
  return <Modal open onClose={close} title={t('boardImport')} closeLabel={t('close')} className={css.createDialog ?? ''}
    contentClassName={css.createContent ?? ''} footer={<>
      <Button variant="outline" disabled={busy} onClick={close}>{t(created ? 'close' : 'cancel')}</Button>
      {!created && preview && <Button variant="outline" disabled={busy} onClick={() => {
        setPreview(undefined)
        clearFailure()
      }}>{t('boardEditImport')}</Button>}
      {!created && <Button variant="primary" type="submit" form={formId}
        disabled={busy || readOnly || !workflow || requiresRelated || (!!preview && !rows.some(row => row.status === 'ready'))}>
        {t(preview ? 'boardImportSubmit' : 'boardImportPreview')}
      </Button>}
    </>}>
    <form id={formId} className={css.createForm} onSubmit={(event) => {
      event.preventDefault()
      if (readOnly || created || !workflow) return
      if (preview) {
        action(() => commands.importRequirements(preview.requests, preview.result.revision), setCreated)
        return
      }
      const values = titles.split(/\r?\n/u).map(title => title.trim()).filter(Boolean)
      const valid = values.length >= 1 && values.length <= importLimit
      setInvalid(!valid)
      if (!valid) return
      const requests: CreateWithAnalysisRequest[] = values.map(title => ({
        title, description: '', repo: selection.primary, relatedRepos: selection.related, tasks: [], priority: 'normal',
        registerOnly: !start, workflow, ...(design ? { designMode } : {}),
      }))
      action(() => commands.previewCreation(requests), (result) => { setPreview({ requests, result }) })
    }}>
      {!preview && <fieldset className={css.formFields} disabled={busy || readOnly}>
        <WorkflowPicker state={state} t={t} selected={workflow} change={setWorkflow} disabled={busy || readOnly} />
        {design && <DesignChoice mode={designMode} change={setDesignMode} state={state} t={t} disabled={busy || readOnly} />}
        <label>{t('boardImportTitles')}<textarea name="titles" value={titles} onChange={(event) => { setTitles(event.currentTarget.value) }}
          maxLength={importLimit * 201} required rows={6} /></label>
        <RepositoryFields repositories={state.repositories} selection={selection} onChange={setSelection}
          analysis={false} disabled={busy || readOnly} t={t} />
        {requiresRelated && <p className={css.notice}>{t('relatedRequired')}</p>}
        <Checkbox className={css.formChoice} label={t('boardImportSchedule')} checked={start} onChange={setStart} />
      </fieldset>}
      {preview && !created && !workflow && <p className={css.notice} role="alert">{t('flowChooseAgain')}</p>}
      <p className={css.meta}>{t('boardImportHelp')}</p>
      {preview && <ol>{rows.map(row => <li key={row.index}>
        <strong>{row.title}</strong> · {t(statuses[row.status])}{row.stage && ` · ${t(row.stage)}`}
      </li>)}</ol>}
      {invalid && <p className={css.notice} role="alert">{t('boardImportValidate', { limit: importLimit })}</p>}
      {failure && <p className={css.notice} role="alert">{failure}</p>}
    </form>
  </Modal>
}

/** Render the board without replacing its controls when a requirement opens in a dialog.
 * @param props - committed workflow data, commands, and optional snapshot refresh.
 * @returns interactive requirement board and dialogs.
 */
export function Board({ state, t, commands, readOnly, onRefresh, refreshing, initialTarget, startIntake }: {
  state: PipelineState
  t: T
  commands: Commands
  readOnly: boolean
  onRefresh?: () => void
  refreshing?: boolean
  initialTarget?: BoardTarget | undefined
  startIntake?: (() => void) | undefined
}) {
  const [detail, setDetail] = useState<{
    id: RequirementId
    document?: string | undefined
    visit?: number | undefined
    reviewVisit?: number | undefined
    deletionSnapshot?: { item: Requirement; runs: readonly Run[] }
  } | undefined>(() => initialTarget && {
    id: initialTarget.id, visit: initialTarget.visit, reviewVisit: initialTarget.review ? initialTarget.visit : undefined,
  })
  const [dialog, setDialog] = useState<'create' | 'import'>()
  const [schedule, setSchedule] = useState<Stage | 'all'>()
  const [query, setQuery] = useState('')
  const [stageFilter, setStageFilter] = useState<Stage | 'all'>('all')
  const [limit, setLimit] = useState<typeof laneLimits[number]>('30')
  const [sort, setSort] = useState<'execution' | 'latest'>('execution')
  const [view, setView] = useState<'grid' | 'list'>('grid')
  const [onlyFailed, setOnlyFailed] = useState(false)
  const [statusFilter, setStatusFilter] = useState('all')
  const [multi, setMulti] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<RequirementId>>(() => new Set())
  const [batchItem, setBatchItem] = useState<string>()
  const { action, busy, failure, clearFailure } = usePipelineAction(t)
  const search = useRef<HTMLInputElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const restore = useRef(false)
  const liveSelection = state.requirements.find(entry => entry.id === detail?.id)
  const selection = liveSelection ?? detail?.deletionSnapshot?.item
  const date = useMemo(() => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }), [])

  useLayoutEffect(() => {
    if (detail !== undefined || !restore.current) return
    restore.current = false
    const focused = opener.current
    if (focused?.isConnected && focused.getClientRects().length > 0) focused.focus({ preventScroll: true })
    else search.current?.focus({ preventScroll: true })
    opener.current = null
  }, [detail])

  const repositories = useMemo(() => new Map(state.repositories.map(repo => [repo.id, repo.path])), [state.repositories])
  const { busyRepositories, runsByRequirement } = useMemo(() => {
    const busy = new Set<RepositoryId>()
    const byItem = new Map<RequirementId, Run[]>()
    for (const run of state.runs) {
      if (holdsCheckout(run)) {
        if (run.repositories) for (const repo of run.repositories) busy.add(repo)
        else if (run.repo !== null) busy.add(run.repo)
      }
      const runs = byItem.get(run.item)
      if (runs) runs.push(run)
      else byItem.set(run.item, [run])
    }
    return { busyRepositories: busy, runsByRequirement: byItem }
  }, [state.runs])
  const index = useMemo(() => new TextSearchIndex(state.requirements, item => ({
    fuzzy: [item.title],
    substring: [
      item.description,
      item.id,
      item.repo === null ? undefined : repositories.get(item.repo),
      ...(item.relatedRepos ?? []).map(repo => repositories.get(repo)),
    ],
  })), [state.requirements, repositories])
  const matches = useMemo(() => index.search(query).filter((item) => {
    const statuses = item.branches?.map(branch => branch.waiting) ?? [item.waiting]
    if (statusFilter !== 'all' && !statuses.some(status => status === statusFilter)) return false
    if (!onlyFailed) return true
    const latest = runsByRequirement.get(item.id)?.findLast(run => run.visit === item.visit)
    return statuses.includes('failed') || latest?.stageResult?.verdict === 'fail' || !!failedRun(latest)
  }), [index, onlyFailed, query, runsByRequirement, statusFilter])
  const rank = (a: Requirement, b: Requirement) => sort === 'latest' ? (
    (runsByRequirement.get(b.id)?.at(-1)?.started ?? 0) - (runsByRequirement.get(a.id)?.at(-1)?.started ?? 0)
  ) : priorities.indexOf(priorityOf(b)) - priorities.indexOf(priorityOf(a))
  const shownStages = stageFilter === 'all' ? stages : [stageFilter]
  const filtered = query.trim() !== '' || stageFilter !== 'all' || onlyFailed || statusFilter !== 'all'
  const lanes = stages.map(stage => ({ stage, items: matches.filter(item => item.stage === stage).sort(rank) }))
  const emptyFilters = filtered && !matches.some(item => stageFilter === 'all' || item.stage === stageFilter)
  const selectedRuns = liveSelection ? (runsByRequirement.get(liveSelection.id) ?? []) : (detail?.deletionSnapshot?.runs ?? [])
  const selectedItems = state.requirements.filter(item => selected.has(item.id))
  const enableFor = (excluded: boolean) => selectedItems.filter(item => item.stage !== 'done' && !!item.autoExcluded !== excluded)
  const batch = (excluded: boolean) => {
    const targets = enableFor(excluded)
    action(async () => {
      for (const item of targets) {
        setBatchItem(item.title)
        const result = await commands.setAutoExcluded(item.id, excluded)
        if (!result.ok) return result
        setSelected(current => new Set([...current].filter(id => id !== item.id)))
      }
      return { ok: true, value: undefined }
    }, () => { setSelected(new Set()) })
  }
  const openDetail = (id: RequirementId, trigger: HTMLButtonElement, document?: string) => {
    opener.current = trigger
    setDetail({ id, document })
  }
  const dismissDetail = () => { restore.current = true; setDetail(undefined) }
  const clearFilters = () => { setQuery(''); setOnlyFailed(false); setStageFilter('all'); setStatusFilter('all') }
  return <div className={boardCss.workspace}>
    <section className={boardCss.toolbar} aria-label={t('boardTools')}>
      <div className={boardCss.controls}>
        <SelectField t={t} compact hideLabel label={t('activityFilter')} selectedId={statusFilter}
          items={Object.entries(statusLabels).map(([value, key]) => selectItem(value, t(key)))} change={setStatusFilter} />
        <SelectField t={t} compact hideLabel label={t('boardLimit')} selectedId={limit}
          items={laneLimits.map(value => selectItem(value, value === 'all' ? t('boardLimitAll') : t('boardPerLane', { count: value })))}
          change={setLimit} />
        <Input ref={search} className={boardCss.search ?? ''} type="search" aria-label={t('search')} placeholder={t('boardSearchPlaceholder')}
          value={query} onChange={(event) => { setQuery(event.currentTarget.value) }} icon={<IconSearchOutlineRegular size={14} />} />
        <SelectField t={t} compact hideLabel label={t('boardSort')} selectedId={sort}
          items={[selectItem('execution', t('boardExecutionOrder')), selectItem('latest', t('boardLastInvocation'))]} change={setSort} />
        <Button variant="outline" size="sm" disabled={!onRefresh || refreshing} onClick={onRefresh}
          icon={<IconRefreshOutlineRegular size={14} />}>{t('boardRefresh')}</Button>
        {startIntake && <Button variant="outline" size="sm" disabled={readOnly} onClick={startIntake}>{t('intakeStart')}</Button>}
        <Button variant="primary" size="sm" disabled={readOnly} onClick={() => { setDialog('create') }}
          icon={<IconPlusOutlineRegular size={14} />}>{t('create')}</Button>
        <Button variant="outline" size="sm" disabled={readOnly} onClick={() => { setDialog('import') }}
          icon={<IconDownloadOutlineRegular size={14} />}>{t('boardImport')}</Button>
      </div>
      <div className={boardCss.controls} role="group" aria-label={t('boardViews')}>
        <Button variant="outline" size="sm" className={boardCss.toggle} aria-pressed={multi} disabled={busy} onClick={() => {
          setMulti(!multi); setSelected(new Set()); clearFailure()
        }} icon={<IconCheckCircleOutlineRegular size={14} />}>{t('boardMulti')}</Button>
        <Button variant="outline" size="sm" className={boardCss.toggle} aria-pressed={view === 'grid'} onClick={() => { setView('grid') }}
          icon={<IconLayersOutlineRegular size={14} />}>{t('boardGrid')}</Button>
        <Button variant="outline" size="sm" className={boardCss.toggle} aria-pressed={view === 'list'} onClick={() => { setView('list') }}
          icon={<IconFlatListOutlineRegular size={14} />}>{t('boardList')}</Button>
        <Button variant="outline" size="sm" className={boardCss.toggle} aria-pressed={onlyFailed} onClick={() => {
          setOnlyFailed(!onlyFailed); setStageFilter('all')
        }} icon={<IconWarningTriangleOutlineRegular size={14} />}>{t('boardFailed')}</Button>
        <Button variant="outline" size="sm" disabled title={t('boardUnsupported')}
          icon={<IconEyeOffOutlineRegular size={14} />}>{t('boardHidden')}</Button>
      </div>
    </section>
    <nav className={boardCss.phaseFilters} aria-label={t('stageFilter')}>
      {[{ stage: 'all' as const, items: matches }, ...lanes].map(({ stage, items }) => <button key={stage} type="button"
        className={boardCss.phasePill} data-phase={stage} aria-pressed={stage === stageFilter} onClick={() => { setStageFilter(stage) }}>
        <span className={boardCss.dot} aria-hidden="true" />{t(stage === 'all' ? 'boardAll' : stage)} <span className={boardCss.phaseCount}>{items.length}</span>
      </button>)}
    </nav>
    <Automation state={state} commands={commands} readOnly={readOnly} t={t} onOpen={openDetail}
      onSchedule={() => { setSchedule('all') }} />
    <p className={boardCss.hint}><IconInfoOutlineRegular size={14} />{t(sort === 'execution' ? 'boardOrderHint' : 'boardLastRunHint')}</p>
    {multi && <section className={boardCss.toolbar} aria-label={t('boardBulk')}>
      <span role="status">{t('boardSelectedCount', { count: selectedItems.length })}</span>
      <div className={boardCss.controls}>
        <Button variant="outline" size="sm" disabled={readOnly || busy || !enableFor(true).length}
          title={t('boardBatchUnavailable')} onClick={() => { batch(true) }}>{t('boardBulkExclude')}</Button>
        <Button variant="outline" size="sm" disabled={readOnly || busy || !enableFor(false).length}
          title={t('boardBatchUnavailable')} onClick={() => { batch(false) }}>{t('boardBulkRestore')}</Button>
      </div>
      {failure && <p className={boardCss.notice} role="alert">{batchItem === undefined ? failure
        : t('boardPartialFailure', { title: batchItem, error: failure })}</p>}
    </section>}
    {emptyFilters && <div className={boardCss.emptyFilters}>
      <p role="status">{t('noMatches')}</p>
      <Button size="sm" variant="outline" onClick={() => { clearFilters(); search.current?.focus() }}>{t('clearFilters')}</Button>
    </div>}
    <section className={boardCss.lanes} data-view={view} aria-label={t('boardLanes')} tabIndex={0}>
      {lanes.filter(({ stage }) => shownStages.includes(stage)).map(({ stage, items }) => {
        const listed = limit === 'all' ? items : items.slice(0, Number(limit))
        return <section key={stage} className={boardCss.lane} data-phase={stage} aria-label={t(stage)}>
          <header className={boardCss.laneHeader}>
            <h3 className={boardCss.laneTitle}><span className={boardCss.dot} aria-hidden="true" />{t(stage)}</h3>
            <Tooltip label={t('boardStageSchedule', { stage: t(stage) })} portal>
              <Button className={boardCss.laneSchedule} size="sm" aria-haspopup="dialog" aria-label={t('boardStageSchedule', { stage: t(stage) })}
                data-scheduled={state.schedules?.some(rule => rule.stage === stage && rule.nextAt !== null) || undefined}
                onClick={() => { setSchedule(stage) }}><IconAlarmClockOutlineRegular size={14} /></Button>
            </Tooltip>
            <span className={boardCss.laneCount}>{items.length}</span>
            <StageAutomaticSwitch stage={stage} enabled={stageAutomatic(state, stage)}
              allowed={configurableStage(state, stage)}
              commands={commands} readOnly={readOnly} t={t} />
          </header>
          {listed.length ? <ul className={boardCss.stack}>{listed.map((item) => {
            const runs = runsByRequirement.get(item.id) ?? []
            return <RequirementCard key={item.id} item={item} progress={describeProgress(item, state, runs, busyRepositories)}
              runs={runs} commands={commands} readOnly={readOnly || busy} multi={multi}
              selected={selected.has(item.id)} t={t} date={date}
              onOpen={(trigger, document) => { openDetail(item.id, trigger, document) }} onToggle={() => {
                if (busy) return
                setSelected((current) => {
                  const next = new Set(current)
                  if (!next.delete(item.id)) next.add(item.id)
                  return next
                })
              }} />
          })}</ul> : <p className={boardCss.emptyLane}>{t('empty')}</p>}
          {listed.length < items.length && <div className={boardCss.remaining}>
            <span>{t('boardRemaining', { count: items.length - listed.length })}</span>
            <Button size="sm" onClick={() => { setLimit('all') }}>{t('boardRevealAll')}</Button>
          </div>}
        </section>
      })}
    </section>
    {selection ? <RequirementDetail state={state} key={selection.id} item={selection} runs={selectedRuns}
      initialDocument={detail?.document} initialVisit={detail?.visit} initialReviewVisit={detail?.reviewVisit}
      repositories={state.repositories} repositoryPaths={repositories}
      progress={describeProgress(selection, state, selectedRuns, busyRepositories)}
      commands={commands} t={t} readOnly={readOnly || !liveSelection}
      onClose={dismissDetail}
      remove={() => {
        // The committed removal can reach the snapshot stream before its command reply.
        setDetail(current => current && { ...current, deletionSnapshot: { item: selection, runs: selectedRuns } })
        return commands.removeRequirement(selection.id)
      }} onDeleted={() => { opener.current = null; dismissDetail() }} />
      : detail !== undefined && <Modal open title={t('details')} closeLabel={t('close')} onClose={dismissDetail}><p role="status">{t('loading')}</p></Modal>}
    {dialog === 'create' && <NewRequirement state={state} repositories={state.repositories} defaults={state.defaults} commands={commands} t={t} readOnly={readOnly}
      onClose={() => { setDialog(undefined) }} onCreated={(id) => { opener.current = null; setDialog(undefined); setDetail({ id }) }} />}
    {dialog === 'import' && <ImportRequirements state={state} commands={commands} t={t} readOnly={readOnly}
      onClose={() => { setDialog(undefined) }} onImported={() => { setDialog(undefined); clearFilters() }} />}
    {schedule !== undefined && <BoardSchedule initialStage={schedule} rules={state.schedules ?? []}
      commands={commands} t={t} readOnly={readOnly} onClose={() => { setSchedule(undefined) }} />}
  </div>
}
