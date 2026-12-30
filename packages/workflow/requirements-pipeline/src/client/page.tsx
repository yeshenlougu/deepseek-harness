/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** Navigation and dashboard for the profile's requirements pipeline. */
import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Button, IconCloseOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { NS } from './locale.ts'
import { Workflows } from './workflows.tsx'
import { Board } from './board.tsx'
import { Repositories } from './repositories.tsx'
import { Roles } from './roles.tsx'
import { Activity, FullHistory } from './activity.tsx'
import { Settings } from './settings.tsx'
import { stages, usePipelineAction } from './view.ts'
import type { BoardTarget, Commands, View } from './view.ts'
import css from './pipeline-page.module.css'

const tabOrder = ['dashboard', 'board', 'repositories', 'roles', 'workflows', 'settingsTab'] as const
type Tab = typeof tabOrder[number]

const tabLabels = {
  workflows: 'flowTab', dashboard: 'dashboard', board: 'navBoard', repositories: 'navRepositories', roles: 'navRoles', settingsTab: 'navSettings',
} as const

/** Render the pipeline symbol at the current sidebar size.
 * @param props - sidebar icon dimensions.
 * @returns decorative sidebar symbol.
 */
export function PipelineIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16m6-16v16M5 9h2m4 4h2m4-4h2" />
  </svg>
}

function Dashboard({ state, t, commands, onBoard }: View & { onBoard: () => void }) {
  const id = useId()
  const counts = new Map(stages.map(stage => [stage, 0]))
  for (const item of state.requirements) counts.set(item.stage, (counts.get(item.stage) ?? 0) + 1)
  const titles = new Map<string, string>(state.requirements.map(item => [item.id, item.title]))
  const stats = state.statistics
  const counters = stats && [
    ['running', stats.active], ['activityPending', stats.pending], ['blocked', stats.blocked], ['runFailed', stats.failed],
    ['activityReturned', stats.returned], ['activityWaived', stats.waived], ['activityCalls', stats.totalRuns],
    ['activityDuration', Math.round(stats.averageMs / 100) / 10],
  ] as const
  return <div className={css.dashboard}>
    <header className={css.dashboardHeading}>
      <div>
        <h2>{t('dashboard')}</h2>
        <p>{t('dashboardCaption')}</p>
      </div>
      <Button variant="primary" size="sm" onClick={onBoard}>{t('dashboardOpenBoard')}</Button>
    </header>
    {counters && <section className={css.dashboardPanel} aria-labelledby={`${id}-activity`}>
      <header className={css.dashboardSection}><h3 id={`${id}-activity`}>{t('activityStatus')}</h3></header>
      <dl className={css.stageTotals}>
        {counters.map(([label, count]) => <div key={label} className={css.stageTotal}><dt>{t(label)}</dt><dd>{count}</dd></div>)}
      </dl>
    </section>}
    <Activity id={null} t={t} commands={commands} />
    <section className={css.dashboardPanel} aria-labelledby={`${id}-stages`}>
      <header className={css.dashboardSection}>
        <h3 id={`${id}-stages`}>{t('dashboardStages')}</h3>
        <p>{t('dashboardTotal', { count: state.requirements.length })}</p>
      </header>
      <dl className={css.stageTotals}>
        {stages.map(stage => <div key={stage} data-stage={stage} className={css.stageTotal}>
          <dt>{t(stage)}</dt><dd>{counts.get(stage)}</dd>
        </div>)}
      </dl>
    </section>
    <section className={css.dashboardPanel} aria-labelledby={`${id}-calls`}>
      <header className={css.dashboardSection}>
        <h3 id={`${id}-calls`}>{t('dashboardRecentCalls')}</h3>
        <p>{t('dashboardRecentOrder')}</p>
      </header>
      <FullHistory id={null} t={t} commands={commands} titles={titles} revision={state.revision} />
    </section>
  </div>
}

/** Render the pipeline views with one authoritative profile resource.
 * @param props - injected resource hook, pipeline commands, and panel navigation.
 * @returns the pipeline page, retaining its tab views while open.
 */
export function PipelinePage({ t, useResource, renderFactorySlot, commands, refresh, onExit, startIntake, getBoardTarget, clearBoardTarget }: PropsRuntime<'main'> & PropsLocale<typeof NS> & PropsRenderFactories & {
  commands: Commands
  refresh: () => void
  onExit: () => void
  startIntake?: (() => void) | undefined
  getBoardTarget?: (() => BoardTarget | undefined) | undefined
  clearBoardTarget?: ((opened: BoardTarget | undefined) => void) | undefined
}) {
  const id = useId()
  const [target] = useState(() => getBoardTarget?.())
  useEffect(() => { clearBoardTarget?.(target) }, [clearBoardTarget, target])
  const [tab, setTab] = useState<Tab>('board')
  const tabButtons = useRef(new Map<Tab, HTMLButtonElement>())
  const { action, busy, failure, clearFailure } = usePipelineAction(t)
  const snapshot = useResource<'requirements-pipeline'>('dsh-resource://requirements-pipeline/profile')
  const state = snapshot.value
  const stale = snapshot.status === 'failed'
  const problem = snapshot.failure
  let notice = t(state ? 'pipelineStale' : 'snapshotFailed')
  if (problem?.code === 'requirementsPipeline/refused' && problem.details.reason === 'storage') notice = t('storageUnavailable')
  if (problem?.code === 'requirementsPipeline/owner-only') notice = t('ownerOnly')
  const view = state && { state, t, commands, action, busy: busy || stale, refresh }
  const selectTab = (next: Tab) => {
    clearFailure()
    setTab(next)
  }
  const focusTab = (next: Tab) => {
    selectTab(next)
    tabButtons.current.get(next)?.focus()
  }
  const navigateTabs = (event: KeyboardEvent<HTMLButtonElement>, current: Tab) => {
    const index = tabOrder.indexOf(current)
    let next: Tab | undefined
    switch (event.key) {
      case 'ArrowRight': next = tabOrder[(index + 1) % tabOrder.length]; break
      case 'ArrowLeft': next = tabOrder[(index - 1 + tabOrder.length) % tabOrder.length]; break
      case 'Home': next = tabOrder[0]; break
      case 'End': next = tabOrder[tabOrder.length - 1]; break
      default: return
    }
    event.preventDefault()
    if (next) focusTab(next)
  }
  return <main className={css.pipeline}>
    <header className={css.header}>
      <h1 className={css.brand}><button type="button" onClick={() => { focusTab('board') }}>{t('panel')}</button></h1>
      <div className={css.nav} role="tablist" aria-label={t('panel')}>
        {tabOrder.map(name => <button key={name} type="button" role="tab" id={`${id}-${name}`} aria-selected={tab === name}
          tabIndex={tab === name ? 0 : -1} aria-controls={`${id}-${name}-view`}
          ref={(element) => {
            if (element === null) tabButtons.current.delete(name)
            else tabButtons.current.set(name, element)
          }} onClick={() => { selectTab(name) }} onKeyDown={(event) => { navigateTabs(event, name) }}>{t(tabLabels[name])}</button>)}
      </div>
      <div className={css.account}>
        <span className={css.accountDot} aria-hidden="true" />
        <span>{t('pipelineOwner')}</span>
        <Tooltip label={t('pipelineExit')}><Button variant="ghost" size="sm" className={css.exit} aria-label={t('pipelineExit')} onClick={onExit}>
          <IconCloseOutlineRegular size={16} />
        </Button></Tooltip>
      </div>
    </header>
    {stale && <div className={css.pageNotice} role="alert">
      <span>{notice}</span><Button variant="outline" size="sm" onClick={refresh}>{t('pipelineReconnect')}</Button>
    </div>}
    {failure && !stale && <p className={css.pageNotice} role="alert">{failure}</p>}
    {!view && !stale && <p className={css.pageNotice} role="status">{t('loading')}</p>}
    {tabOrder.map(name => <section className={css.tabPanel} data-panel={name}
      key={name} hidden={tab !== name} id={`${id}-${name}-view`}
      aria-labelledby={`${id}-${name}`} role="tabpanel" tabIndex={0}>
      {view && name === 'board' && <Board state={view.state} t={t} commands={commands} readOnly={stale} onRefresh={refresh}
        initialTarget={target} startIntake={startIntake} />}
      {view && tab === 'dashboard' && name === 'dashboard' && <Dashboard {...view} onBoard={() => { focusTab('board') }} />}
      {view && name === 'repositories' && <Repositories {...view} renderFactorySlot={renderFactorySlot} />}
      {view && name === 'workflows' && <Workflows {...view} readOnly={stale} />}
      {view && name === 'roles' && <Roles {...view} active={tab === name} />}
      {view && name === 'settingsTab' && <Settings state={view.state} t={t} commands={commands} readOnly={stale} />}
    </section>)}
  </main>
}
