/** Board, focused creation form, and stage actions for one selected requirement. */
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { Button, Checkbox, IconEllipsisOutlineRegular, IconSearchOutlineRegular, Input, Menu, MenuItemButton, Modal, Switch, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { automaticMilestones, primaryMilestones } from '../milestones.ts'
import type { AutomaticMilestone, Criterion, PipelineState, Priority, Repository, RepositoryId, Requirement, RequirementId, Run, Stage, Trigger } from '../types.ts'
import type { Key } from './locale.ts'
import { RunHistory } from './run-history.tsx'
import { field, stages, submit, triggers, usePipelineAction } from './view.ts'
import type { Commands, T } from './view.ts'
import css from './page.module.css'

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
  const { action, busy, failure } = usePipelineAction(t)
  const close = () => { if (!busy) onClose() }
  return <Modal open onClose={close} title={t('create')} closeLabel={t('close')} className={css.createDialog ?? ''}
    contentClassName={css.createContent ?? ''} footer={<>
      <Button variant="outline" disabled={busy} onClick={close}>{t('cancel')}</Button>
      <Button variant="primary" type="submit" form={formId} disabled={busy || readOnly}>{t(busy ? 'creating' : 'createSubmit')}</Button>
    </>}>
    <form className={css.createForm} id={formId} onSubmit={(event) =>{  submit(event, (data) => {
      if (readOnly) return
      const criteria: Criterion[] = tasks.map(id => ({ title: field(data, `title-${id}`), criteria: field(data, `criteria-${id}`) }))
      action(() => commands.createMilestone(field(data, 'title'), field(data, 'description'), selection.primary, selection.related, criteria, priority), onCreated)
    }) }}>
      <fieldset className={css.formFields} disabled={busy || readOnly}>
        <label>{t('title')}<Input name="title" maxLength={200} required /></label>
        <div className={css.createField}>
          <label htmlFor={`${formId}-priority`}>{t('priority')}</label>
          <select id={`${formId}-priority`} value={priority} onChange={(event) => {
            const next = priorities.find(value => value === event.currentTarget.value)
            if (next !== undefined) setPriority(next)
          }}>
            {priorities.map(value => <option value={value} key={value}>{t(value)}</option>)}
          </select>
        </div>
        <RepositoryFields repositories={repositories} selection={selection} onChange={setSelection} t={t} />
        <label>{t('description')}<textarea name="description" rows={4} maxLength={16_000} /></label>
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
  item, progress, runs, stageAutomation, repositories, repositoryPaths, commands, t, readOnly, heading, onClose,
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
  heading: RefObject<HTMLHeadingElement>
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
  const [showReason, setShowReason] = useState(false)
  const actionDisabled = busy || running || readOnly
  return <section className={css.detail} aria-label={t('details')}>
    <header className={css.detailHeader}>
      <Button variant="outline" size="sm" onClick={onClose}>{t('backToBoard')}</Button>
      <div className={css.detailIdentity}>
        <div className={css.statusLine}>
          <span>{t(item.stage)}</span>
          {item.stage !== 'done' && <span className={css.status} data-tone={progress.tone}>{t(progress.statusKey)}</span>}
        </div>
        <h2 tabIndex={-1} ref={heading}>{item.title}</h2>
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
          <label>{t('reason')}<Input value={reason} maxLength={item.stage === 'audit' || item.stage === 'acceptance' ? 4_000 : 1_000} onChange={(event) =>{  setReason(event.currentTarget.value) }} /></label>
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
  </section>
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

function RequirementCard({ item, progress, lastRun, commands, readOnly, selected, t, onOpen }: {
  item: Requirement
  progress: Progress
  lastRun: Run | undefined
  commands: Commands
  readOnly: boolean
  selected: boolean
  t: T
  onOpen: (trigger: HTMLButtonElement) => void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const { action, navigate, busy, failure } = usePipelineAction(t)
  const retry = failedRun(progress.latest)
  const disableChanges = busy || readOnly
  const cardPriority = priorityOf(item)
  const label = t('cardActions', { title: item.title })
  const select = (command: () => void) => {
    setMenuOpen(false)
    command()
  }
  const open = () => { if (trigger.current) onOpen(trigger.current) }
  return <li>
    <div className={css.requirementCard}>
      <button className={css.item} type="button" aria-pressed={selected}
        onClick={(event) => { onOpen(event.currentTarget) }}>
        <span className={css.itemTitle}>{item.title}</span>
        <span className={css.status} data-tone={progress.tone}>{t(progress.statusKey)}</span>
        {progress.hint && <span className={css.meta}>{t(progress.hint)}</span>}
        <span className={css.cardMeta}>
          <span className={css.meta} data-priority={cardPriority}>{t('priorityValue', { priority: t(cardPriority) })}</span>
          {item.autoExcluded && <span className={css.exclusion}>{t('excludedAutomatic')}</span>}
        </span>
      </button>
      <div className={css.requirementMenu}>
        <Menu open={menuOpen} onClose={() => { setMenuOpen(false) }} align="end" portal autoFocus
          anchor={<Tooltip label={label} side="bottom" delayMs={500} focusDelayMs={500} disabled={menuOpen} portal>
            <Button ref={trigger} size="sm" className={css.cardActionButton} aria-label={label}
              aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => { setMenuOpen(value => !value) }}>
              <IconEllipsisOutlineRegular size={16} />
            </Button>
          </Tooltip>}>
          <MenuItemButton onSelect={() => { select(open) }}>{t('openDetails')}</MenuItemButton>
          {lastRun && <MenuItemButton disabled={busy} onSelect={() => {
            select(() => { navigate(() => commands.openSession(lastRun.sessionId)) })
          }}>{t('openConversation')}</MenuItemButton>}
          {progress.canConfirm && (item.stage === 'audit'
            ? <MenuItemButton onSelect={() => { select(open) }}>{t('reviewAuditResult')}</MenuItemButton>
            : <MenuItemButton disabled={disableChanges} onSelect={() => { select(() => { action(() => commands.confirm(item.id)) }) }}>{t('confirm')}</MenuItemButton>)}
          {progress.canRun && !progress.canConfirm && <>
            {retry && <MenuItemButton disabled={disableChanges} onSelect={() => {
              select(() => { action(() => commands.invoke(item.id, retry.trigger, '', retry.id)) })
            }}>{t('retry')}</MenuItemButton>}
            {progress.choices.map(choice => <MenuItemButton key={choice} disabled={disableChanges} onSelect={() => {
              select(() => { action(() => commands.invoke(item.id, choice, '', null)) })
            }}>{t(choice)}</MenuItemButton>)}
          </>}
          {item.stage !== 'done' && <MenuItemButton disabled={disableChanges} separatorBefore onSelect={() => {
            select(() => { action(() => commands.setAutoExcluded(item.id, !item.autoExcluded)) })
          }}>{t(item.autoExcluded ? 'includeAutomatic' : 'excludeAutomatic')}</MenuItemButton>}
          {item.stage !== 'done' && priorities.filter(value => value !== cardPriority).map((value, index) =>
            <MenuItemButton key={value} disabled={disableChanges} separatorBefore={index === 0} onSelect={() => {
              select(() => { action(() => commands.setPriority(item.id, value)) })
            }}>{t('setPriority', { priority: t(value) })}</MenuItemButton>)}
        </Menu>
      </div>
    </div>
    {failure && <p className={css.cardFailure} role="alert">{failure}</p>}
  </li>
}

/** Render the board and keep its controls mounted while a requirement is selected.
 * @param props - committed workflow data and its commands.
 * @returns board workspace for the profile owner.
 */
export function Board({ state, t, commands, readOnly }: {
  state: PipelineState
  t: T
  commands: Commands
  readOnly: boolean
}) {
  const [selected, setSelected] = useState<RequirementId>()
  const [creating, setCreating] = useState(false)
  const [query, setQuery] = useState('')
  const [stageFilter, setStageFilter] = useState<Stage | 'all'>('all')
  const heading = useRef<HTMLHeadingElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const boardHeading = useRef<HTMLHeadingElement>(null)
  const restore = useRef(false)
  const selection = state.requirements.find(entry => entry.id === selected)
  const selectionId = selection?.id

  useLayoutEffect(() => {
    if (selectionId !== undefined) heading.current?.focus({ preventScroll: true })
    if (selected === undefined && restore.current) {
      restore.current = false
      const focused = opener.current
      if (focused?.isConnected && focused.getClientRects().length > 0) focused.focus({ preventScroll: true })
      else (search.current ?? boardHeading.current)?.focus({ preventScroll: true })
      opener.current = null
    }
  }, [selected, selectionId])

  const repositories = useMemo(() => new Map(state.repositories.map(repo => [repo.id, repo.path])), [state.repositories])
  const { busyRepositories, runsByRequirement } = useMemo(() => {
    const busy = new Set<Repository['id']>()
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
  const matched = useMemo(() => index.search(query), [index, query])
  const shownStages = stageFilter === 'all' ? stages : [stageFilter]
  const filtered = query.trim() !== '' || stageFilter !== 'all'
  const emptyFilters = state.requirements.length > 0 && filtered && !matched.some(item => stageFilter === 'all' || item.stage === stageFilter)
  const selectedRuns = selection ? (runsByRequirement.get(selection.id) ?? []) : []
  const dismissDetail = () => { restore.current = true; setSelected(undefined) }
  return <div className={css.boardWorkspace} data-detail-open={selected !== undefined}>
    <div className={css.boardPane}>
      <div className={css.boardHeader}>
        <h2 ref={boardHeading} tabIndex={-1}>{t('board')}</h2>
        <div className={css.boardToolbar}>
          <div className={css.boardFilters}>
            <Input ref={search} className={css.boardSearch ?? ''} type="search" aria-label={t('search')} placeholder={t('search')}
              value={query} onChange={(event) => { setQuery(event.currentTarget.value) }} icon={<IconSearchOutlineRegular size={14} />} />
            <select className={css.stageFilter} aria-label={t('stageFilter')} value={stageFilter} onChange={(event) => {
              const stage = stages.find(entry => entry === event.currentTarget.value)
              setStageFilter(stage ?? 'all')
            }}>
              <option value="all">{t('allStages')}</option>
              {stages.map(stage => <option key={stage} value={stage}>{t(stage)}</option>)}
            </select>
          </div>
          <Button className={css.createButton} variant="primary" disabled={readOnly} onClick={() =>{  setCreating(true) }}>{t('create')}</Button>
        </div>
      </div>
      {emptyFilters && <div className={css.emptyBoard}>
        <p role="status">{t('noMatches')}</p>
        <Button variant="outline" onClick={() => { setQuery(''); setStageFilter('all'); search.current?.focus() }}>{t('clearFilters')}</Button>
      </div>}
      <div className={css.boardScroll}>
        <div className={css.board} data-single-stage={stageFilter !== 'all'}>{shownStages.map((stage) => {
          const items = matched.filter(item => item.stage === stage)
            .sort((a, b) => priorities.indexOf(priorityOf(b)) - priorities.indexOf(priorityOf(a)))
          return <section key={stage} className={css.column}>
            <header className={css.stageHeader}>
              <h3>{t(stage)} <span className={css.count}>{items.length}</span></h3>
              {runsAutomatically(stage) && <StageAutomaticSwitch stage={stage} enabled={state.stageAutomation?.includes(stage) ?? false}
                commands={commands} readOnly={readOnly} t={t} />}
            </header>
            {items.length > 0 ? <ul className={css.stageItems}>{items.map((item) => {
              const runs = runsByRequirement.get(item.id) ?? []
              const progress = describeProgress(item, state, runs, busyRepositories)
              return <RequirementCard key={item.id} item={item} progress={progress} lastRun={runs.at(-1)} commands={commands}
                readOnly={readOnly} selected={selected === item.id} t={t} onOpen={(trigger) => {
                  if (selected === item.id) return
                  opener.current = trigger
                  setSelected(item.id)
                }} />
            })}</ul> : <p className={css.laneEmpty}>{t('empty')}</p>}
          </section>
        })}</div>
      </div>
    </div>
    {selection ? <RequirementDetail key={selection.id} item={selection} runs={selectedRuns} stageAutomation={state.stageAutomation ?? []}
      repositories={state.repositories} repositoryPaths={repositories}
      progress={describeProgress(selection, state, selectedRuns, busyRepositories)} commands={commands} t={t} heading={heading}
      readOnly={readOnly} onClose={dismissDetail} /> : selected !== undefined && <section className={css.detail} aria-label={t('details')}>
      <Button variant="outline" size="sm" onClick={dismissDetail}>{t('backToBoard')}</Button>
      <p role="status">{t('loading')}</p>
    </section>}
    {creating && <NewRequirement repositories={state.repositories} commands={commands} t={t} readOnly={readOnly}
      onClose={() =>{  setCreating(false) }} onCreated={(id) => { opener.current = null; setCreating(false); setSelected(id) }} />}
  </div>
}
