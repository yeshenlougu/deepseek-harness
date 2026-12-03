/** Board, focused creation form, and stage actions for one selected requirement. */
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Button, Checkbox, IconAlarmClockOutlineRegular, IconCheckCircleOutlineRegular, IconDownloadOutlineRegular,
  IconEllipsisOutlineRegular, IconEyeOffOutlineRegular, IconFlatListOutlineRegular, IconInfoOutlineRegular,
  IconLayersOutlineRegular, IconPlayOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular,
  IconSearchOutlineRegular, IconWarningTriangleOutlineRegular, Input, Menu, MenuItemButton, Modal, Switch, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { automaticMilestones, primaryMilestones } from '../milestones.ts'
import type { AutomaticMilestone, Criterion, PipelineState, Priority, Repository, RepositoryId, Requirement, RequirementId, Run, Stage, Trigger } from '../types.ts'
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

function describeProgress(item: Requirement, state: PipelineState, runs: readonly Run[], busyRepositories: ReadonlySet<Repository['id']>): Progress {
  const latest = runs.findLast(run => run.visit === item.visit)
  const active = runs.some(run => run.status === 'running')
  const occupied = item.repo !== null && busyRepositories.has(item.repo)
  const role = item.stage === 'done' ? undefined : state.roles[item.stage]
  const canRun = role !== undefined && item.repo !== null && !occupied && !item.block && item.tasks.length > 0
  const terminal = role?.calls.finalize ? 'finalize' : 'run'
  const canConfirm = role !== undefined && !active && !item.block && latest?.status === 'success' && latest.trigger === terminal
  const choices = role === undefined ? [] : triggers.filter(trigger => role.calls[trigger] !== undefined)
  const condition = { latest, canRun, canConfirm, choices }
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
  const automatic = runsAutomatically(item.stage) && (item.automaticMilestones.includes(item.stage)
    || state.stageAutomation?.includes(item.stage))
  return { ...condition, statusKey: 'ready', tone: 'neutral', hint: automatic && !item.autoExcluded ? 'autoRunHint' : 'runHint' }
}

interface RepositorySelection {
  primary: RepositoryId | null
  related: RepositoryId[]
}

function RepositoryFields({ repositories, selection, onChange, t }: {
  repositories: readonly Repository[]
  selection: RepositorySelection
  onChange: (selection: RepositorySelection) => void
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
    <p id={`${id}-help`} className={css.meta}>{t('repositoryFieldHelp')}</p>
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

function NewRequirement({ repositories, commands, t, readOnly, onClose, onCreated }: {
  repositories: readonly Repository[]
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
      <Button variant="primary" type="submit" form={formId} disabled={busy || markdownBusy || readOnly}>{t(busy ? 'creating' : 'createSubmit')}</Button>
    </>}>
    <form className={css.createForm} id={formId} onSubmit={(event) => { submit(event, (data) => {
      if (readOnly || markdownBusy) return
      const criteria: Criterion[] = tasks.map(id => ({ title: field(data, `title-${id}`), criteria: field(data, `criteria-${id}`) }))
      action(() => commands.createMilestone(field(data, 'title'), field(data, 'description'), selection.primary, selection.related, criteria, priority), onCreated)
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
        <RepositoryFields repositories={repositories} selection={selection} onChange={setSelection} t={t} />
        <section className={boardCss.formRow} aria-label={t('boardFlowSettings')}>
          <span>{t('boardFlowSettings')}</span><p className={css.meta}>{t('boardFlowUnavailable')}</p>
        </section>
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
  const { action, busy, failure } = usePipelineAction(t)
  const close = () => { if (!busy) onClose() }
  const disabled = readOnly || locked
  const changed = selection.primary !== item.repo || selection.related.length !== (item.relatedRepos?.length ?? 0)
    || selection.related.some(repo => !item.relatedRepos?.includes(repo))
  return <Modal open onClose={close} title={t('editRepositories')} closeLabel={t('close')} className={css.createDialog ?? ''}
    contentClassName={css.createContent ?? ''} footer={<>
      <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
      <Button variant="primary" type="submit" form={formId} disabled={busy || disabled || !changed}>
        {t(busy ? 'savingRepositories' : 'saveRepositories')}
      </Button>
    </>}>
    <form className={css.createForm} id={formId} onSubmit={(event) => {
      event.preventDefault()
      if (!disabled && changed) action(() => commands.setRepositories(item.id, selection.primary, selection.related), onClose)
    }}>
      <fieldset className={css.formFields} disabled={busy || disabled}>
        <RepositoryFields repositories={repositories} selection={selection} onChange={setSelection} t={t} />
      </fieldset>
      {(readOnly || locked || failure) && <p className={css.notice} role="alert">
        {readOnly ? t('snapshotFailed') : locked ? t('repositoriesLocked') : failure}
      </p>}
    </form>
  </Modal>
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
  const repositoriesLocked = runs.length !== 0 || item.stage === 'done'
  const primaryPath = item.repo === null ? undefined : repositoryPaths.get(item.repo)
  const relatedPaths = (item.relatedRepos ?? []).flatMap((repo) => {
    const path = repositoryPaths.get(repo)
    return path === undefined ? [] : [{ repo, path }]
  })
  const { action, navigate, busy, failure } = usePipelineAction(t)
  const { latest, canRun, canConfirm } = progress
  const running = progress.statusKey === 'running'
  const currentFailure = failedRun(latest)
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
      {item.stage !== 'done' && <section className={css.detailSection}>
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
        {latest && <div className={css.actionRow}>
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
          retryEnabled={run => canRun && !actionDisabled && run.visit === item.visit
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
  return <>{choices.map(trigger => <Button key={trigger} variant={preferRetry || trigger === 'finalize' ? 'outline' : 'primary'}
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
        {lastRun && <MenuItemButton disabled={busy} onSelect={() => {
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

function Automation({ state, commands, readOnly, t, onOpen }: {
  state: PipelineState
  commands: Commands
  readOnly: boolean
  t: T
  onOpen: (id: RequirementId, trigger: HTMLButtonElement) => void
}) {
  const [selected, setSelected] = useState<readonly AutomaticMilestone[]>(['analysis', 'development', 'audit'])
  const { action, busy, failure } = usePipelineAction(t)
  const [lastStage, setLastStage] = useState<Stage>()
  const availability = automationOrder.filter(stage => !state.stageAutomation?.includes(stage))
  const enable = availability.filter(stage => selected.includes(stage))
  const allSelected = availability.length > 0 && enable.length === availability.length
  const monitored = monitorOrder.flatMap((stage) => {
    const active = state.runs.filter(run => run.stage === stage && run.status === 'running')
    const enabled = state.stageAutomation?.includes(stage) ?? false
    return active.length || enabled ? [{ stage, active, enabled }] : []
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
        <Button size="sm" variant="outline" disabled title={t('boardScheduleUnavailable')}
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
        {monitored.map(({ stage, active, enabled }) => <article key={stage} className={boardCss.monitorCard} data-phase={stage}>
          <h3><span className={boardCss.dot} aria-hidden="true" />{t(stage)}</h3>
          <p>{t(enabled ? 'boardAutomationEnabled' : 'boardAutomationDisabled')} · {t('boardActiveRuns', { count: active.length })}</p>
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
      if (run.status === 'running') busy.add(run.repo)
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
    <Automation state={state} commands={commands} readOnly={readOnly} t={t} onOpen={openDetail} />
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
            <Button className={boardCss.iconButton} size="sm" disabled aria-label={t('boardStageSchedule', { stage: t(stage) })}
              title={t('boardScheduleUnavailable')}><IconAlarmClockOutlineRegular size={14} /></Button>
            <span className={boardCss.laneCount}>{items.length}</span>
            {runsAutomatically(stage) && <StageAutomaticSwitch stage={stage} enabled={state.stageAutomation?.includes(stage) ?? false}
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
    {selection ? <RequirementDetail key={selection.id} item={selection} runs={selectedRuns} stageAutomation={state.stageAutomation ?? []}
      repositories={state.repositories} repositoryPaths={repositories}
      progress={describeProgress(selection, state, selectedRuns, busyRepositories)}
      commands={commands} t={t} readOnly={readOnly} startWithReason={detail?.startWithReason ?? false} onClose={dismissDetail} />
      : detail !== undefined && <Modal open title={t('details')} closeLabel={t('close')} onClose={dismissDetail}><p role="status">{t('loading')}</p></Modal>}
    {dialog === 'create' && <NewRequirement repositories={state.repositories} commands={commands} t={t} readOnly={readOnly}
      onClose={() => { setDialog(undefined) }} onCreated={(id) => { opener.current = null; setDialog(undefined); setDetail({ id }) }} />}
    {dialog === 'import' && <ImportRequirements commands={commands} t={t} readOnly={readOnly}
      onClose={() => { setDialog(undefined) }} onImported={() => { setDialog(undefined); clearFilters() }} />}
  </div>
}
