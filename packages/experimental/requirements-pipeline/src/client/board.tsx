/** Board, focused creation form, and stage actions for one selected requirement. */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Button, Checkbox, IconAlarmClockOutlineRegular, IconCheckCircleOutlineRegular, IconDownloadOutlineRegular,
  IconEllipsisOutlineRegular, IconEyeOffOutlineRegular, IconFlatListOutlineRegular, IconInfoOutlineRegular,
  IconLayersOutlineRegular, IconPlayOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular,
  IconSearchOutlineRegular, IconWarningTriangleOutlineRegular, Input, Menu, MenuItemButton, Modal, Switch, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { automaticMilestones, defaultPipelineDefaults, primaryMilestones } from '../milestones.ts'
import type {
  AnalysisWorkspacePreview, AutomaticMilestone, Criterion, InitialAnalysis, PipelineDefaults, PipelineState,
  Priority, Repository, RepositoryId, Requirement, RequirementId, Run, Stage, Trigger,
} from '../types.ts'
import { BoardSchedule } from './board-schedule.tsx'
import type { Key } from './locale.ts'
import { RunHistory } from './run-history.tsx'
import { field, stages, submit, triggers, usePipelineAction } from './view.ts'
import type { Commands, T } from './view.ts'
import css from './page.module.css'
import boardCss from './board.module.css'

const priorities = ['low', 'normal', 'high', 'urgent'] as const satisfies readonly Priority[]

function priorityOf(item: Requirement): Priority {
  return item.priority ?? 'normal'
}

function runsAutomatically(stage: Stage): stage is AutomaticMilestone {
  return automaticMilestones.some(entry => entry === stage)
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

function describeProgress(item: Requirement, state: PipelineState, runs: readonly Run[], busyRepositories: ReadonlySet<Repository['id']>): Progress {
  const latest = runs.findLast(run => run.visit === item.visit)
  const active = runs.some(run => run.status === 'running')
  const occupied = item.repo !== null && (busyRepositories.has(item.repo)
    || (item.stage === 'analysis' && item.relatedRepos?.some(repo => busyRepositories.has(repo))))
  const role = item.stage === 'done' ? undefined : state.roles[item.stage]
  const analysis = item.stage === 'analysis' ? item.analysis : undefined
  const analysisOwnsStage = analysis !== undefined && (analysisPending(analysis) || latest?.initialAnalysis === true)
  const canRun = !analysisOwnsStage && role !== undefined && item.repo !== null && !occupied && !item.block && item.tasks.length > 0
  const terminal = role?.calls.finalize ? 'finalize' : 'run'
  const canConfirm = role !== undefined && !active && !item.block && latest?.status === 'success' && latest.trigger === terminal
  const directDesign = item.stage === 'design' && item.flow?.design === 'automatic'
  const choices = role === undefined ? [] : (directDesign ? (['finalize', 'chat'] as const) : triggers)
    .filter(trigger => role.calls[trigger] !== undefined)
  const condition = { latest, canRun, canConfirm, choices }
  if (analysisOwnsStage && analysis.status !== 'success') return { ...condition, ...analysisProgress[analysis.status] }
  if (role === undefined) return { ...condition, statusKey: 'done', tone: 'complete', hint: undefined }
  if (active) return { ...condition, statusKey: 'running', tone: 'running', hint: 'runningHint' }
  if (item.block) return { ...condition, statusKey: 'blocked', tone: 'warning', hint: 'unblockHint' }
  if (canConfirm) return { ...condition, statusKey: 'awaitingReview', tone: 'warning', hint: item.stage === 'audit' ? 'auditReviewHint' : 'confirmHint' }
  if (latest?.status === 'failed' || latest?.status === 'interrupted' || latest?.status === 'blocked') {
    return { ...condition, statusKey: latest.status === 'failed' ? 'runFailed' : latest.status, tone: 'error', hint: occupied ? 'waitRepository' : 'retryHint' }
  }
  if (item.repo === null) return { ...condition, statusKey: 'notReady', tone: 'neutral', hint: 'repositoryRequired' }
  if (!item.tasks.length) return { ...condition, statusKey: 'notReady', tone: 'neutral', hint: 'needsCriterion' }
  if (occupied) return { ...condition, statusKey: 'repositoryBusy', tone: 'warning', hint: 'waitRepository' }
  if (role.calls.finalize) return { ...condition, statusKey: 'ready', tone: 'neutral', hint: latest ? 'finalizeHint' : 'discussionHint' }
  const automatic = runsAutomatically(item.stage) && !state.drainedStages?.includes(item.stage)
    && (item.automaticMilestones.includes(item.stage) || stageAutomatic(state, item.stage))
  return { ...condition, statusKey: 'ready', tone: 'neutral', hint: automatic && !item.autoExcluded ? 'autoRunHint' : 'runHint' }
}

interface RepositorySelection {
  primary: RepositoryId | null
  related: RepositoryId[]
}

function RepositoryFields({ repositories, selection, onChange, analysis, t }: {
  repositories: readonly Repository[]
  selection: RepositorySelection
  onChange: (selection: RepositorySelection) => void
  analysis?: boolean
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
      {repositories.map(repo => <Checkbox key={repo.id} className={css.repositoryChoice} label={repo.path}
        checked={repo.id === primary || related.includes(repo.id)} onChange={(checked) => { toggle(repo.id, checked) }} />)}
    </div>}
    {selected.length > 1 && <div className={css.createField}>
      <label htmlFor={`${id}-primary`}>{t('repository')}</label>
      <select id={`${id}-primary`} value={primary ?? ''} onChange={(event) => {
        const next = selected.find(repo => repo.id === event.currentTarget.value)
        if (next) onChange({ primary: next.id, related: selected.filter(repo => repo !== next).map(repo => repo.id) })
      }}>
        {selected.map(repo => <option value={repo.id} key={repo.id}>{repo.path}</option>)}
      </select>
    </div>}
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
  const error = current === undefined || reply?.ok ? undefined
    : reply?.error.code === 'requirementsPipeline/refused' && reply.error.details.reason === 'invalid' ? 'boardWorkspaceInvalid'
      : 'boardWorkspaceFailed'
  return {
    value: reply?.ok ? reply.value : undefined,
    loading: request !== undefined && current === undefined,
    error,
    retry: () => { setAttempt(current => current + 1) },
  } as const
}

function useAnalysisWorkspace(
  commands: Commands, selection: RepositorySelection, enabled: boolean, directoryName: string, editing?: RequirementId,
) {
  const base = useWorkspacePreview(commands.previewAnalysis, selection, enabled, undefined, editing)
  const needsName = base.value?.kind === 'symlink'
  const named = useWorkspacePreview(commands.previewAnalysis, selection, needsName && directoryName !== '', directoryName, editing)
  return { base, named, needsName, ready: !enabled || (needsName ? !!named.value?.path : !!base.value?.path) }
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
        <label>{t('boardWorkspaceDirectory')}<Input value={directoryName} required maxLength={80}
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

function NewRequirement({ repositories, defaults, commands, t, readOnly, onClose, onCreated }: {
  repositories: readonly Repository[]
  defaults: PipelineState['defaults']
  commands: Commands
  t: T
  readOnly: boolean
  onClose: () => void
  onCreated: (id: RequirementId) => void
}) {
  const formId = useId()
  const sequence = useRef(0)
  const [selection, setSelection] = useState<RepositorySelection>({ primary: null, related: [] })
  const [tasks, setTasks] = useState<number[]>([])
  const [priority, setPriority] = useState<Priority>('normal')
  const [flow, setFlow] = useState<PipelineDefaults>(() => defaults ?? defaultPipelineDefaults)
  const [directoryName, setDirectoryName] = useState('')
  const workspace = useAnalysisWorkspace(commands, selection, flow.analysis && !readOnly, directoryName)
  const description = useRef<HTMLTextAreaElement>(null)
  const markdown = useRef<HTMLInputElement>(null)
  const [markdownBusy, setMarkdownBusy] = useState(false)
  const [markdownError, setMarkdownError] = useState<Key>()
  const { action, busy, failure } = usePipelineAction(t)
  const close = () => { if (!busy) onClose() }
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
  return <Modal open onClose={close} title={t('create')} closeLabel={t('close')} className={boardCss.detailDialog ?? ''}
    contentClassName={css.createContent ?? ''} footer={<>
      <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
      <Button variant="primary" type="submit" form={formId} disabled={busy || markdownBusy || readOnly || !workspace.ready}>{t(busy ? 'creating' : 'createSubmit')}</Button>
    </>}>
    <form className={css.createForm} id={formId} onSubmit={(event) => { submit(event, (data) => {
      if (readOnly || markdownBusy || !workspace.ready) return
      const criteria: Criterion[] = tasks.map(id => ({ title: field(data, `title-${id}`), criteria: field(data, `criteria-${id}`) }))
      action(() => commands.createWithAnalysis({
        title: field(data, 'title'), description: field(data, 'description'), repo: selection.primary,
        relatedRepos: selection.related, tasks: criteria, priority, flow,
        ...(flow.analysis && workspace.needsName ? { directoryName } : {}),
      }), onCreated)
    }) }}>
      <fieldset className={css.formFields} disabled={busy || readOnly}>
        <label className={boardCss.formRow}>{t('title')}<Input name="title" maxLength={200} required /></label>
        <div className={boardCss.formRow}>
          <label htmlFor={`${formId}-description`}>{t('description')}</label>
          <div className={boardCss.editor}>
            <textarea id={`${formId}-description`} ref={description} name="description" rows={8} maxLength={16_000} />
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
        <div className={boardCss.formRow}>
          <label htmlFor={`${formId}-priority`}>{t('priority')}</label>
          <select id={`${formId}-priority`} value={priority} onChange={(event) => {
            const next = priorities.find(value => value === event.currentTarget.value)
            if (next !== undefined) setPriority(next)
          }}>
            {priorities.map(value => <option value={value} key={value}>{t(value)}</option>)}
          </select>
        </div>
        <RepositoryFields repositories={repositories} selection={selection} onChange={setSelection} analysis={flow.analysis} t={t} />
        <section className={boardCss.formRow} aria-labelledby={`${formId}-flow`}>
          <span id={`${formId}-flow`}>{t('boardFlowSettings')}</span>
          <div className={boardCss.workspaceFields}>
            <div className={boardCss.switchRow}><span>{t('boardFlowAnalysis')}</span>
              <Switch label={t('boardFlowAnalysis')} checked={flow.analysis} disabled={busy || readOnly}
                onChange={(analysis) => { setFlow(current => ({ ...current, analysis })) }} />
            </div>
            <label>{t('boardFlowDesign')}<select value={flow.design} onChange={(event) => {
              const design = event.currentTarget.value
              if (design === 'interactive' || design === 'automatic') setFlow(current => ({ ...current, design }))
            }}>
              <option value="interactive">{t('boardFlowDesignInteractive')}</option>
              <option value="automatic">{t('boardFlowDesignAutomatic')}</option>
            </select></label>
            <div className={boardCss.switchRow}><span>{t('boardFlowAudit')}</span>
              <Switch label={t('boardFlowAudit')} checked={flow.audit} disabled={busy || readOnly}
                onChange={(audit) => { setFlow(current => ({ ...current, audit })) }} />
            </div>
          </div>
        </section>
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
            <label>{t('subtask')}<Input name={`title-${id}`} maxLength={200} required /></label>
            <label>{t('criterion')}<textarea name={`criteria-${id}`} rows={2} maxLength={2_000} required /></label>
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
        item.id, selection.primary, selection.related, changingPlan && workspace.needsName ? directoryName : undefined,
      ), onClose)
    }}>
      <fieldset className={css.formFields} disabled={busy || disabled}>
        <RepositoryFields repositories={repositories} selection={selection} onChange={setSelection} analysis={changingPlan} t={t} />
        {changingPlan && <AnalysisWorkspaceFields workspace={workspace} directoryName={directoryName}
          setDirectoryName={setDirectoryName} t={t} />}
      </fieldset>
      {(readOnly || locked || failure) && <p className={css.notice} role="alert">
        {readOnly ? t('snapshotFailed') : locked ? t('repositoriesLocked') : failure}
      </p>}
    </form>
  </Modal>
}

function AnalysisDetail({ item, analysis, attempt, commands, readOnly, t }: {
  item: Requirement
  analysis: InitialAnalysis
  attempt: Run | undefined
  commands: Commands
  readOnly: boolean
  t: T
}) {
  const { action, navigate, busy, failure } = usePipelineAction(t)
  const retry = !item.block && item.stage === 'analysis' && !analysisPending(analysis) && attempt?.visit === item.visit && failedRun(attempt)
  const sessionId = analysis.sessionAvailable ? analysis.sessionId : undefined
  const status = analysisProgress[analysis.status]
  return <section className={css.detailSection}>
    <h3>{t('boardAnalysisDetail')}</h3>
    <p className={css.status} data-tone={status.tone} role="status">{t(status.statusKey)}</p>
    <div className={boardCss.workspaceFields}><WorkspaceTarget workspace={analysis.workspace} t={t} /></div>
    {analysis.failure && <p className={css.notice} role="alert">
      {t(analysis.failure === 'workspace' ? 'boardAnalysisWorkspaceFailure' : 'boardAnalysisExecutionFailure')}
    </p>}
    {analysis.failure === 'workspace' && analysis.error && <p className={css.meta}>{analysis.error}</p>}
    {failure && <p className={css.notice} role="alert">{failure}</p>}
    {(sessionId || retry) && <div className={css.actionRow}>
      {sessionId && <Button variant="outline" disabled={busy}
        onClick={() => { navigate(() => commands.openSession(sessionId)) }}>{t('boardAnalysisOpen')}</Button>}
      {retry && <Button variant="primary" disabled={busy || readOnly}
        onClick={() => { action(() => commands.invoke(item.id, 'run', '', retry.id)) }}>{t('boardAnalysisRetry')}</Button>}
    </div>}
  </section>
}

function RequirementDetail({
  item, progress, runs, stageAutomation, repositories, repositoryPaths, commands, t, readOnly, startWithReason, onClose,
}: {
  item: Requirement
  progress: Progress
  runs: readonly Run[]
  stageAutomation: readonly AutomaticMilestone[]
  repositories: readonly Repository[]
  repositoryPaths: ReadonlyMap<RepositoryId, string>
  commands: Commands
  t: T
  readOnly: boolean
  startWithReason: boolean
  onClose: () => void
}) {
  const [input, setInput] = useState('')
  const [reason, setReason] = useState('')
  const [editingRepositories, setEditingRepositories] = useState(false)
  const analysis = item.analysis
  const latestAnalysis = runs.findLast(run => run.initialAnalysis)
  const canBindAfterAnalysis = analysis !== undefined && !analysisPending(analysis)
    && runs.every(run => run.initialAnalysis && run.repo === null)
  const repositoriesLocked = item.stage === 'done' || (runs.length !== 0 && !canBindAfterAnalysis)
  const primaryPath = item.repo === null ? undefined : repositoryPaths.get(item.repo)
  const relatedPaths = (item.relatedRepos ?? []).flatMap((repo) => {
    const path = repositoryPaths.get(repo)
    return path === undefined ? [] : [{ repo, path }]
  })
  const { action, navigate, busy, failure } = usePipelineAction(t)
  const { latest, canRun, canConfirm } = progress
  const preparingAnalysis = item.stage === 'analysis' && (analysis?.status === 'preparing' || analysis?.status === 'running')
  const running = progress.statusKey === 'running' || preparingAnalysis
  const currentFailure = latest?.initialAnalysis ? undefined : failedRun(latest)
  const [showReason, setShowReason] = useState(startWithReason)
  const actionDisabled = busy || running || readOnly
  return <Modal open onClose={onClose} title={item.title} closeLabel={t('close')} className={boardCss.detailDialog ?? ''}
    contentClassName={boardCss.detailContent ?? ''} footer={<>
      <Button variant="outline" disabled title={t('boardUnsupported')}>{t('boardMoveUp')}</Button>
      <Button variant="outline" disabled title={t('boardUnsupported')}>{t('boardMoveDown')}</Button>
      <Button variant="outline" onClick={onClose}>{t('close')}</Button>
    </>}>
    <div className={boardCss.detailBody}>
      <header className={css.detailHeader}>
        <div className={css.detailIdentity}>
          <div className={css.statusLine}>
            <span>{t(item.stage)}</span>
            {item.stage !== 'done' && <span className={css.status} data-tone={progress.tone}>{t(progress.statusKey)}</span>}
          </div>
          <div className={css.cardMeta}>
            <span className={css.meta}>{t('priorityValue', { priority: t(priorityOf(item)) })}</span>
            {item.autoExcluded && <span className={css.exclusion}>{t('excludedAutomatic')}</span>}
          </div>
        </div>
      </header>
      {analysis && <AnalysisDetail item={item} analysis={analysis} attempt={latestAnalysis}
        commands={commands} readOnly={readOnly} t={t} />}
      {item.stage !== 'done' && !preparingAnalysis && <section className={css.detailSection}>
        <h3>{t('nextAction')}</h3>
        {progress.hint && <p className={css.meta}>{t(progress.hint)}</p>}
        {item.block && <p className={css.meta}>{t('reason')}: {item.block}</p>}
        {item.feedback && <p className={css.meta}>{t('reworkFeedback')}: {item.feedback}</p>}
        {failure && <p className={css.notice} role="alert">{failure}</p>}
        {canConfirm && latest?.result && <div className={css.latestResult}>
          <h4>{t('latestResult')}</h4><pre className={css.output}>{latest.result}</pre>
        </div>}
        <fieldset className={css.stageFields} disabled={actionDisabled}>
          {canRun && !canConfirm && <label>{t('input')}
            <textarea value={input} rows={2} maxLength={16_000} onChange={(event) => { setInput(event.currentTarget.value) }} />
          </label>}
          <div className={css.actionRow}>
            {canConfirm && <Button variant="primary" onClick={() => { action(() => commands.confirm(item.id)) }}>{t('confirm')}</Button>}
            {currentFailure && canRun && <Button variant="primary" onClick={() => { action(() => commands.invoke(item.id, currentFailure.trigger, '', currentFailure.id)) }}>{t('retry')}</Button>}
            {canRun && !canConfirm && <StageButtons item={item} choices={progress.choices} preferRetry={currentFailure !== undefined}
              input={input} commands={commands} action={action} t={t} onStarted={() => { setInput('') }} />}
            {item.block && <Button variant="outline" onClick={() =>{  action(() => commands.block(item.id, null)) }}>{t('unblock')}</Button>}
            {!item.block && !running && <Button variant="outline" aria-expanded={showReason} onClick={() =>{  setShowReason(current => !current) }}>{t('stageActions')}</Button>}
          </div>
          {showReason && !item.block && <div className={css.stageFields}>
            <label>{t('reason')}<Input value={reason} maxLength={item.stage === 'audit' || item.stage === 'acceptance' ? 4_000 : 1_000}
              data-modal-autofocus={startWithReason ? '' : undefined} onChange={(event) => { setReason(event.currentTarget.value) }} /></label>
            <div className={css.actionRow}>
              <Button variant="outline" disabled={!reason.trim() || reason.length > 1_000} onClick={() =>{  action(() => commands.block(item.id, reason), () => { setReason(''); setShowReason(false) }) }}>{t('block')}</Button>
              {(item.stage === 'audit' || item.stage === 'acceptance') && <Button variant="outline" disabled={!reason.trim()} onClick={() =>{  action(() => commands.sendBack(item.id, reason), () => { setReason(''); setShowReason(false) }) }}>{t('back')}</Button>}
            </div>
          </div>}
        </fieldset>
        {latest && latest.sessionId !== analysis?.sessionId && <div className={css.actionRow}>
          <Button variant="outline" disabled={busy} onClick={() => { navigate(() => commands.openSession(latest.sessionId)) }}>{t('openConversation')}</Button>
        </div>}
      </section>}
      <section className={css.detailSection}>
        <div className={css.sectionHeading}>
          <h3>{t('associatedRepositories')}</h3>
          {!repositoriesLocked && <Button variant="outline" size="sm" disabled={readOnly || busy}
            onClick={() => { setEditingRepositories(true) }}>{t('editRepositories')}</Button>}
        </div>
        {primaryPath === undefined ? <p className={css.meta}>{t('noAssociatedRepositories')}</p>
          : <p className={css.meta}>{t('repository')}: <bdi>{primaryPath}</bdi></p>}
        {!!relatedPaths.length && <ul aria-label={t('relatedRepositories')} className={css.relatedRepositories}>
          {relatedPaths.map(({ repo, path }) => <li key={repo}><bdi>{path}</bdi></li>)}
        </ul>}
      </section>
      <section className={css.detailSection}>
        <h3>{t('requirementsAndCriteria')}</h3>
        {item.description && <p className={css.description}>{item.description}</p>}
        {item.tasks.length === 0 ? <p className={css.meta}>{t('noCriteria')}</p> : <ol className={css.criteriaList}>
          {item.tasks.map((task, index) => <li key={`${item.id}:${index}`}>
            <strong>{task.title}</strong><p className={css.description}>{task.criteria}</p>
          </li>)}
        </ol>}
        {item.stage !== 'done' && <details className={css.addCriteria}>
          <summary>{t('add')}</summary>
          <form onSubmit={(event) =>{  submit(event, (data, reset) =>{  action(() => commands.addCriterion(item.id, field(data, 'title'), field(data, 'criteria')), reset) }) }}>
            <fieldset className={css.stageFields} disabled={actionDisabled}>
              <label>{t('subtask')}<Input name="title" maxLength={200} required /></label>
              <label>{t('criterion')}<textarea name="criteria" rows={2} maxLength={2_000} required /></label>
              <Button variant="outline" type="submit">{t('saveSubtask')}</Button>
            </fieldset>
          </form>
        </details>}
      </section>
      <RequirementMilestones item={item} stageAutomation={stageAutomation} commands={commands} readOnly={readOnly} t={t} />
      <section className={css.detailSection}>
        <h3>{t('history')}</h3>
        <RunHistory runs={runs} t={t} openSession={commands.openSession}
          canOpenSession={run => !run.initialAnalysis || (analysis?.sessionAvailable === true && analysis.sessionId === run.sessionId)}
          retryEnabled={run => !run.initialAnalysis && canRun && !actionDisabled && run.visit === item.visit
        && run.id !== currentFailure?.id && run.status !== 'running' && run.status !== 'success'}
          onRetry={(run) => { action(() => commands.invoke(item.id, run.trigger, '', run.id)) }} />
      </section>
      {editingRepositories && <EditRepositories item={item} repositories={repositories} commands={commands} t={t}
        locked={repositoriesLocked} readOnly={readOnly} onClose={() => { setEditingRepositories(false) }} />}
    </div>
  </Modal>
}

function StageButtons({ item, choices, preferRetry, input, commands, action, t, onStarted }: {
  item: Requirement
  choices: readonly Trigger[]
  preferRetry: boolean
  input: string
  commands: Commands
  action: ReturnType<typeof usePipelineAction>['action']
  t: T
  onStarted: () => void
}) {
  const preferred = item.stage === 'design' && item.flow?.design === 'automatic' ? 'finalize' : choices.find(trigger => trigger !== 'finalize')
  return <>{choices.map(trigger => <Button key={trigger} variant={!preferRetry && trigger === preferred ? 'primary' : 'outline'}
    onClick={() => { action(() => commands.invoke(item.id, trigger, input, null), onStarted) }}>{t(trigger)}</Button>)}</>
}

function RequirementMilestones({ item, stageAutomation, commands, readOnly, t }: {
  item: Requirement
  stageAutomation: readonly AutomaticMilestone[]
  commands: Commands
  readOnly: boolean
  t: T
}) {
  const { action, busy, failure } = usePipelineAction(t)
  const currentIndex = primaryMilestones.indexOf(item.stage === 'rework' ? 'audit' : item.stage)
  const completed = item.stage === 'done' ? primaryMilestones.length : currentIndex
  return <details className={css.detailSection}>
    <summary className={css.milestoneSummary}>
      {t('milestones')}{' '}
      <span className={css.meta}>{t('milestoneCount', { completed, total: primaryMilestones.length })}</span>
    </summary>
    <p className={css.meta}>{t(item.autoExcluded ? 'milestonesExcluded' : 'milestoneAutomationHelp')}</p>
    {failure && <p className={css.notice} role="alert">{failure}</p>}
    <ol className={css.milestoneList}>
      {stages.map((stage) => {
        const current = stage === item.stage && stage !== 'done'
        const done = stage === 'rework' ? !!item.feedback && item.stage !== 'rework'
          : primaryMilestones.some((milestone, index) => milestone === stage && index < completed)
        const phase = current ? 'milestoneCurrent' : done ? 'milestoneComplete' : stage === 'rework' ? 'milestoneOptional' : 'milestonePending'
        return <li className={css.milestoneRow} key={stage} aria-current={current ? 'step' : undefined}>
          <div className={css.milestoneIdentity}>
            <span>{t(stage)}</span><span className={css.meta}>{t(phase)}</span>
          </div>
          {runsAutomatically(stage) && item.stage !== 'done' && <div className={css.milestoneControl}>
            {stageAutomation.includes(stage) && <span className={css.meta}>{t('automaticFromBoard')}</span>}
            <Switch checked={item.automaticMilestones.includes(stage)} disabled={readOnly || busy}
              label={t('requirementAutomationFor', { stage: t(stage) })}
              onChange={(enabled) => { action(() => commands.setMilestoneAutomation(item.id, stage, enabled)) }} />
          </div>}
        </li>
      })}
    </ol>
  </details>
}

function StageAutomaticSwitch({ stage, enabled, commands, readOnly, t }: {
  stage: AutomaticMilestone
  enabled: boolean
  commands: Commands
  readOnly: boolean
  t: T
}) {
  const hint = useId()
  const { action, busy, failure } = usePipelineAction(t)
  return <div className={css.stageAutomatic}>
    <div className={css.stageAutomaticRow}>
      <span className={css.meta}>{t('automaticLabel')}</span>
      <Switch checked={enabled} disabled={readOnly || busy} label={t('stageAutomatic', { stage: t(stage) })}
        describedBy={stage === 'audit' && enabled ? hint : undefined}
        onChange={(next) => { action(() => commands.setStageAutomatic(stage, next)) }} />
    </div>
    {stage === 'audit' && enabled && <p id={hint} className={css.meta}>{t('autoAuditHint')}</p>}
    {failure && <p className={css.notice} role="alert">{failure}</p>}
  </div>
}

function RequirementCard({ item, progress, lastRun, commands, readOnly, multi, selected, t, onOpen, onToggle, date }: {
  item: Requirement
  progress: Progress
  lastRun: Run | undefined
  commands: Commands
  readOnly: boolean
  multi: boolean
  selected: boolean
  t: T
  onOpen: (trigger: HTMLButtonElement, startWithReason?: boolean) => void
  onToggle: () => void
  date: Intl.DateTimeFormat
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const { action, navigate, busy, failure } = usePipelineAction(t)
  const retry = failedRun(progress.latest)
  const disabled = busy || readOnly
  const priority = priorityOf(item)
  const label = t('cardActions', { title: item.title })
  const select = (command: () => void) => {
    setMenuOpen(false)
    command()
  }
  const open = () => { if (trigger.current) onOpen(trigger.current) }
  const exclude = () => { action(() => commands.setAutoExcluded(item.id, !item.autoExcluded)) }
  const canSendBack = (item.stage === 'audit' || item.stage === 'acceptance') && !item.block && progress.statusKey !== 'running'
  const confirmLabel = t(item.stage === 'acceptance' ? 'boardPassAcceptance' : 'confirm')
  const run = (choice: Trigger) => { action(() => commands.invoke(item.id, choice, '', null)) }
  return <li className={boardCss.requirementCard} data-excluded={!!item.autoExcluded} data-selected={multi && selected}>
    <button className={boardCss.item} type="button" aria-pressed={multi ? selected : undefined}
      aria-label={multi ? t('boardSelectItem', { title: item.title }) : item.title} aria-haspopup={multi ? undefined : 'dialog'}
      onClick={(event) => { if (multi) onToggle(); else onOpen(event.currentTarget) }}>
      <span className={boardCss.itemHeading}>
        <span className={boardCss.itemTitle}>{item.title}</span><span className={boardCss.tag}>{t(item.stage)}</span>
      </span>
      <span className={boardCss.cardMeta}>
        <span className={css.status} data-tone={progress.tone}>{t(progress.statusKey)}</span>
        {item.autoExcluded && <span className={boardCss.tag} data-tone="warn">{t('boardExcluded')}</span>}
        {!!item.feedback && <span className={boardCss.tag} data-tone="warn">{t('boardReworked')}</span>}
      </span>
      <span className={boardCss.cardMeta}>
        <span data-priority={priority}>{t('priorityValue', { priority: t(priority) })}</span>
        {lastRun && <time dateTime={new Date(lastRun.started).toISOString()}>{t('boardLastRunAt', { date: date.format(lastRun.started) })}</time>}
      </span>
      <span className={boardCss.itemSummary}>{item.description || t('boardNoDescription')}</span>
      {progress.hint && <span className={boardCss.cardHint}>{t(progress.hint)}</span>}
    </button>
    <div className={boardCss.requirementMenu}>
      <Menu open={menuOpen} onClose={() => { setMenuOpen(false) }} align="end" portal autoFocus
        anchor={<Tooltip label={label} side="bottom" delayMs={500} focusDelayMs={500} disabled={menuOpen} portal>
          <Button ref={trigger} size="sm" className={boardCss.iconButton} aria-label={label} aria-haspopup="menu"
            aria-expanded={menuOpen} onClick={() => { setMenuOpen(value => !value) }}
            onKeyDown={(event) => {
              if (!menuOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                event.preventDefault()
                setMenuOpen(true)
              }
            }}><IconEllipsisOutlineRegular size={16} /></Button>
        </Tooltip>}>
        <MenuItemButton onSelect={() => { select(open) }}>{t('openDetails')}</MenuItemButton>
        {lastRun && (!lastRun.initialAnalysis || (item.analysis?.sessionAvailable && item.analysis.sessionId === lastRun.sessionId))
          && <MenuItemButton disabled={busy} onSelect={() => {
            select(() => { navigate(() => commands.openSession(lastRun.sessionId)) })
          }}>{t('openConversation')}</MenuItemButton>}
        {progress.canConfirm && <MenuItemButton disabled={item.stage !== 'audit' && disabled} onSelect={() => {
          select(item.stage === 'audit' ? open : () => { action(() => commands.confirm(item.id)) })
        }}>{item.stage === 'audit' ? t('reviewAuditResult') : confirmLabel}</MenuItemButton>}
        {progress.canRun && !progress.canConfirm && progress.choices.map(choice => <MenuItemButton key={choice} disabled={disabled}
          onSelect={() => { select(() => { run(choice) }) }}>{t(choice)}</MenuItemButton>)}
        {item.stage !== 'done' && <MenuItemButton disabled={disabled} separatorBefore onSelect={() => {
          select(exclude)
        }}>{t(item.autoExcluded ? 'includeAutomatic' : 'excludeAutomatic')}</MenuItemButton>}
        {item.stage !== 'done' && priorities.filter(value => value !== priority).map(value =>
          <MenuItemButton key={value} disabled={disabled} onSelect={() => {
            select(() => { action(() => commands.setPriority(item.id, value)) })
          }}>{t('setPriority', { priority: t(value) })}</MenuItemButton>)}
        {(['boardWithdraw', 'boardHide', 'boardDelete'] as const).map((key, index) => <MenuItemButton key={key}
          disabled separatorBefore={index === 0} disabledReason={t('boardUnsupported')} onSelect={() => {}}>{t(key)}</MenuItemButton>)}
      </Menu>
    </div>
    <div className={boardCss.cardActions}>
      {progress.canConfirm && <Button size="sm" disabled={item.stage !== 'audit' && disabled} onClick={(event) => {
        if (item.stage === 'audit') onOpen(event.currentTarget); else action(() => commands.confirm(item.id))
      }}>{item.stage === 'audit' ? t('reviewAuditResult') : confirmLabel}</Button>}
      {progress.canRun && !progress.canConfirm && (retry
        ? <Button size="sm" disabled={disabled} onClick={() => { action(() => commands.invoke(item.id, retry.trigger, '', retry.id)) }}>{t('retry')}</Button>
        : progress.choices.map(choice => <Button size="sm" key={choice} disabled={disabled} onClick={() => { run(choice) }}>{t(choice)}</Button>))}
      {canSendBack && <Button size="sm" disabled={disabled} onClick={(event) => { onOpen(event.currentTarget, true) }}>{t('back')}</Button>}
      {item.stage !== 'done' && <Button size="sm" disabled={disabled} onClick={exclude}>{t(item.autoExcluded ? 'boardInclude' : 'boardExclude')}</Button>}
    </div>
    {failure && <p className={css.cardFailure} role="alert">{failure}</p>}
  </li>
}

const laneLimits = ['30', '10', 'all'] as const
const automationOrder = stages.filter(runsAutomatically)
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
  const availability = automationOrder.filter(stage => !stageAutomatic(state, stage))
  const enable = availability.filter(stage => selected.includes(stage))
  const allSelected = availability.length > 0 && enable.length === availability.length
  const monitored = monitorOrder.flatMap((stage) => {
    const active = state.runs.filter(run => run.stage === stage && run.status === 'running')
    const enabled = stageAutomatic(state, stage)
    const draining = active.length > 0 && state.drainedStages?.includes(stage)
    return active.length || enabled ? [{ stage, active, enabled, draining }] : []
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
        <h2>{t('boardAutomation')}</h2>
        <div className={boardCss.controls} role="group" aria-label={t('boardAutomationStages')}>
          {availability.map(stage => <button key={stage} type="button" className={boardCss.phasePill} data-phase={stage}
            aria-pressed={selected.includes(stage)} disabled={busy || readOnly} onClick={() => {
              setSelected(current => current.includes(stage) ? current.filter(entry => entry !== stage) : [...current, stage])
            }}><span className={boardCss.dot} aria-hidden="true" />{t(stage)}</button>)}
        </div>
      </div>
      <div className={boardCss.controls}>
        <Button size="sm" variant="outline" aria-haspopup="dialog" onClick={onSchedule}
          icon={<IconAlarmClockOutlineRegular size={14} />}>{t('boardSchedule')}</Button>
        <Button size="sm" variant="outline" disabled={!availability.length || readOnly || busy} aria-pressed={allSelected}
          onClick={() => { setSelected(allSelected ? [] : availability) }}>{t('boardSelectAll')}</Button>
        <Button variant="primary" size="sm" disabled={!enable.length || readOnly || busy} icon={<IconPlayOutlineRegular size={14} />}
          onClick={() => { configure(enable, true) }}>{t('boardEnableCount', { count: enable.length })}</Button>
        {monitored.some(entry => entry.active.length > 0) && <Button size="sm" variant="outline" disabled
          title={t('boardForceUnavailable')}>{t('boardForceStop')}</Button>}
      </div>
      {failure && <p className={boardCss.notice} role="alert">{lastStage === undefined ? failure
        : t('boardPartialFailure', { title: t(lastStage), error: failure })}</p>}
    </section>
    {!!monitored.length && <section className={boardCss.monitor} aria-label={t('boardAutomation')}>
      <h2>{t('boardAutomation')}</h2>
      <div className={boardCss.monitorCards}>
        {monitored.map(({ stage, active, enabled, draining }) => <article key={stage} className={boardCss.monitorCard} data-phase={stage}>
          <h3><span className={boardCss.dot} aria-hidden="true" />{t(stage)}</h3>
          <p>{t(draining ? 'boardAutomationDraining' : enabled ? 'boardAutomationEnabled' : 'boardAutomationDisabled')} · {t('boardActiveRuns', { count: active.length })}</p>
          {active.length ? active.map((run) => {
            const item = state.requirements.find(entry => entry.id === run.item)
            if (!item) return null
            return <div key={run.id} className={boardCss.liveRun}><span>{item.title}</span><Button variant="outline" size="sm"
              onClick={(event) => { onOpen(item.id, event.currentTarget) }}>{t('openDetails')}</Button></div>
          }) : <p>{t('boardNoActiveRuns')}</p>}
          {enabled && <Button variant="outline" size="sm" disabled={busy || readOnly} title={t('boardAutomationHint')}
            onClick={() => { configure([stage], false) }}>{t('boardDisableAutomation')}</Button>}
        </article>)}
      </div>
    </section>}
  </>
}

const importLimit = 30

function ImportRequirements({ commands, t, readOnly, onClose, onImported }: {
  commands: Commands
  t: T
  readOnly: boolean
  onClose: () => void
  onImported: () => void
}) {
  const formId = useId()
  const [invalid, setInvalid] = useState(false)
  const [last, setLast] = useState<{ title: string; created: number }>()
  const { action, busy, failure } = usePipelineAction(t)
  const close = () => { if (!busy) onClose() }
  return <Modal open onClose={close} title={t('boardImport')} closeLabel={t('close')} className={css.createDialog ?? ''}
    contentClassName={css.createContent ?? ''} footer={<>
      <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
      <Button variant="primary" type="submit" form={formId} disabled={busy || readOnly || !!last}>{t('boardImportSubmit')}</Button>
    </>}>
    <form id={formId} className={css.createForm} onSubmit={(event) => { submit(event, (data) => {
      if (readOnly || last) return
      const titles = field(data, 'titles').split(/\r?\n/u).map(title => title.trim()).filter(Boolean)
      const valid = titles.length >= 1 && titles.length <= importLimit && titles.every(title => title.length <= 200)
      setInvalid(!valid)
      if (!valid) return
      action(async () => {
        for (const [created, title] of titles.entries()) {
          setLast({ title, created })
          const result = await commands.createMilestone(title, '', null, [], [], 'normal')
          if (!result.ok) return result
        }
        return { ok: true, value: undefined }
      }, onImported)
    }) }}>
      <fieldset className={css.formFields} disabled={busy || readOnly || !!last}>
        <label>{t('boardImportTitles')}<textarea name="titles" maxLength={importLimit * 201} required rows={6} /></label>
      </fieldset>
      <p className={css.meta}>{t('boardImportHelp')}</p>
      {invalid && <p className={css.notice} role="alert">{t('boardImportValidate', { limit: importLimit })}</p>}
      {failure && last && <p className={css.notice} role="alert">{t('boardImportStop', { count: last.created, title: last.title })} {failure}</p>}
    </form>
  </Modal>
}

/** Render the board without replacing its controls when a requirement opens in a dialog.
 * @param props - committed workflow data, commands, and optional snapshot refresh.
 * @returns interactive requirement board and dialogs.
 */
export function Board({ state, t, commands, readOnly, onRefresh, refreshing }: {
  state: PipelineState
  t: T
  commands: Commands
  readOnly: boolean
  onRefresh?: () => void
  refreshing?: boolean
}) {
  const [detail, setDetail] = useState<{ id: RequirementId; startWithReason?: boolean }>()
  const [dialog, setDialog] = useState<'create' | 'import'>()
  const [schedule, setSchedule] = useState<Stage | 'all'>()
  const [query, setQuery] = useState('')
  const [stageFilter, setStageFilter] = useState<Stage | 'all'>('all')
  const [limit, setLimit] = useState<typeof laneLimits[number]>('30')
  const [sort, setSort] = useState<'execution' | 'latest'>('execution')
  const [view, setView] = useState<'grid' | 'list'>('grid')
  const [onlyFailed, setOnlyFailed] = useState(false)
  const [multi, setMulti] = useState(false)
  const [selected, setSelected] = useState<ReadonlySet<RequirementId>>(() => new Set())
  const [batchItem, setBatchItem] = useState<string>()
  const { action, busy, failure, clearFailure } = usePipelineAction(t)
  const search = useRef<HTMLInputElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const restore = useRef(false)
  const selection = state.requirements.find(entry => entry.id === detail?.id)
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
      if (run.status === 'running') {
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
    if (!onlyFailed) return true
    return failedRun(runsByRequirement.get(item.id)?.findLast(run => run.visit === item.visit)) !== undefined
  }), [index, onlyFailed, query, runsByRequirement])
  const rank = (a: Requirement, b: Requirement) => sort === 'latest' ? (
    (runsByRequirement.get(b.id)?.at(-1)?.started ?? 0) - (runsByRequirement.get(a.id)?.at(-1)?.started ?? 0)
  ) : priorities.indexOf(priorityOf(b)) - priorities.indexOf(priorityOf(a))
  const shownStages = stageFilter === 'all' ? stages : [stageFilter]
  const filtered = query.trim() !== '' || stageFilter !== 'all' || onlyFailed
  const lanes = stages.map(stage => ({ stage, items: matches.filter(item => item.stage === stage).sort(rank) }))
  const emptyFilters = filtered && !matches.some(item => stageFilter === 'all' || item.stage === stageFilter)
  const selectedRuns = selection ? (runsByRequirement.get(selection.id) ?? []) : []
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
  const openDetail = (id: RequirementId, trigger: HTMLButtonElement, startWithReason = false) => {
    opener.current = trigger
    setDetail({ id, startWithReason })
  }
  const dismissDetail = () => { restore.current = true; setDetail(undefined) }
  const clearFilters = () => { setQuery(''); setOnlyFailed(false); setStageFilter('all') }
  return <div className={boardCss.workspace}>
    <section className={boardCss.toolbar} aria-label={t('boardTools')}>
      <div className={boardCss.controls}>
        <select className={boardCss.select} disabled aria-label={t('boardAuthor')} title={t('boardAuthorUnavailable')}><option>{t('boardAuthor')}</option></select>
        <select className={boardCss.select} aria-label={t('boardLimit')} value={limit} onChange={(event) => {
          setLimit(laneLimits.find(entry => entry === event.currentTarget.value) ?? '30')
        }}>
          {laneLimits.map(value => <option key={value} value={value}>{value === 'all' ? t('boardLimitAll') : t('boardPerLane', { count: value })}</option>)}
        </select>
        <Input ref={search} className={boardCss.search ?? ''} type="search" aria-label={t('search')} placeholder={t('boardSearchPlaceholder')}
          value={query} onChange={(event) => { setQuery(event.currentTarget.value) }} icon={<IconSearchOutlineRegular size={14} />} />
        <select className={boardCss.select} aria-label={t('boardSort')} value={sort}
          onChange={(event) => { setSort(event.currentTarget.value === 'latest' ? 'latest' : 'execution') }}>
          <option value="execution">{t('boardExecutionOrder')}</option><option value="latest">{t('boardLastInvocation')}</option>
        </select>
        <Button variant="outline" size="sm" disabled={!onRefresh || refreshing} onClick={onRefresh}
          icon={<IconRefreshOutlineRegular size={14} />}>{t('boardRefresh')}</Button>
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
            {runsAutomatically(stage) && <StageAutomaticSwitch stage={stage} enabled={stageAutomatic(state, stage)}
              commands={commands} readOnly={readOnly} t={t} />}
          </header>
          {listed.length ? <ul className={boardCss.stack}>{listed.map((item) => {
            const runs = runsByRequirement.get(item.id) ?? []
            return <RequirementCard key={item.id} item={item} progress={describeProgress(item, state, runs, busyRepositories)}
              lastRun={runs.at(-1)} commands={commands} readOnly={readOnly || busy} multi={multi}
              selected={selected.has(item.id)} t={t} date={date}
              onOpen={(trigger, startWithReason) => { openDetail(item.id, trigger, startWithReason) }} onToggle={() => {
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
    {selection ? <RequirementDetail key={selection.id} item={selection} runs={selectedRuns}
      stageAutomation={automationOrder.filter(stage => stageAutomatic(state, stage))}
      repositories={state.repositories} repositoryPaths={repositories}
      progress={describeProgress(selection, state, selectedRuns, busyRepositories)}
      commands={commands} t={t} readOnly={readOnly} startWithReason={detail?.startWithReason ?? false} onClose={dismissDetail} />
      : detail !== undefined && <Modal open title={t('details')} closeLabel={t('close')} onClose={dismissDetail}><p role="status">{t('loading')}</p></Modal>}
    {dialog === 'create' && <NewRequirement repositories={state.repositories} defaults={state.defaults} commands={commands} t={t} readOnly={readOnly}
      onClose={() => { setDialog(undefined) }} onCreated={(id) => { opener.current = null; setDialog(undefined); setDetail({ id }) }} />}
    {dialog === 'import' && <ImportRequirements commands={commands} t={t} readOnly={readOnly}
      onClose={() => { setDialog(undefined) }} onImported={() => { setDialog(undefined); clearFilters() }} />}
    {schedule !== undefined && <BoardSchedule initialStage={schedule} rules={state.schedules ?? []}
      commands={commands} t={t} readOnly={readOnly} onClose={() => { setSchedule(undefined) }} />}
  </div>
}
