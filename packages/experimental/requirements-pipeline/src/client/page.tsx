/** Main requirements pipeline panel and its profile-level supporting views. */
import { useId, useState } from 'react'
import { SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ActiveStage, RepositoryStatus } from '../types.ts'
import type { NS } from './locale.ts'
import { Board } from './board.tsx'
import { RunHistory } from './run-history.tsx'
import { field, stages, submit, triggers, usePipelineAction } from './view.ts'
import type { Commands, View } from './view.ts'
import styles from './page.module.css'

const supportingViewIds = ['repositories', 'roles', 'dashboard'] as const
type Tab = 'board' | typeof supportingViewIds[number]

/** Render the pipeline symbol at the current sidebar size.
 * @param props - sidebar icon dimensions.
 * @returns decorative sidebar symbol.
 */
export function PipelineIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16m6-16v16M5 9h2m4 4h2m4-4h2" />
  </svg>
}

function Roles({ state, t, commands, action, busy }: View) {
  const [template, setTemplate] = useState('')
  const [prompt, setPrompt] = useState('')
  return <>
    <form className={styles.card} onSubmit={(event) =>{  submit(event, () =>{  action(() => commands.saveTemplate(template, prompt), () => { setTemplate(''); setPrompt('') }) }) }}>
      <fieldset disabled={busy} className={styles.stack}>
        <label>{t('template')}<input value={template} onChange={(event) =>{  setTemplate(event.target.value) }} required /></label>
        <label>{t('prompt')}<textarea value={prompt} onChange={(event) =>{  setPrompt(event.target.value) }} required rows={4} /></label>
        <button>{t('saveVersion')}</button>
      </fieldset>
    </form>
    <section className={styles.grid}>{stages.filter((stage): stage is ActiveStage => stage !== 'done').map(stage => <section className={styles.card} key={stage}>
      <h2>{t(stage)}</h2>
      {triggers.map((trigger) => {
        const role = state.roles[stage]
        const binding = role.calls[trigger]
        if (!binding) return null
        return <form key={`${trigger}:${binding.template}:${binding.version}`} onSubmit={(event) =>{  submit(event, (data) => {
          const selected = state.templates.flatMap(entry => entry.versions.map(version => ({ template: entry.id, version: version.version }))).find(value => JSON.stringify(value) === field(data, 'binding'))
          if (selected) action(() => commands.bindRole(stage, trigger, selected))
        }) }}>
          <fieldset disabled={busy} className={styles.stack}>
            <label>{t(trigger)}<select name="binding" defaultValue={JSON.stringify(binding)}>{state.templates.flatMap(entry => entry.versions.map((version) => {
              const option = JSON.stringify({ template: entry.id, version: version.version })
              return <option value={option} key={option}>{t('templateVersion', { template: entry.id, version: version.version })}</option>
            }))}</select></label>
            <button>{t('bind')}</button>
          </fieldset>
        </form>
      })}
    </section>)}</section>
    <h2>{t('versions')}</h2>
    <div className={styles.grid}>{state.templates.map(entry => <details className={styles.card} key={entry.id}>
      <summary>{entry.id}</summary>
      {entry.versions.slice().reverse().map(version => <div key={version.version}>
        <button type="button" onClick={() => { setTemplate(entry.id); setPrompt(version.prompt) }}>{t('templateVersion', { template: entry.id, version: version.version })}</button>
        <pre className={styles.output}>{version.prompt}</pre>
      </div>)}
    </details>)}</div>
  </>
}

function Repositories({ state, t, commands, action, busy }: View) {
  const [found, setFound] = useState<string[]>()
  const [statuses, setStatuses] = useState<Record<string, RepositoryStatus>>({})
  return <>
    <form className={styles.card} onSubmit={(event) =>{  submit(event, (data) =>{  action(() => commands.discover(field(data, 'path')), setFound) }) }}>
      <fieldset disabled={busy} className={styles.row}><label>{t('path')}<input name="path" required /></label><button>{t('scan')}</button></fieldset>
    </form>
    {found && <div className={styles.stack}>{found.length ? found.map(path => <div key={path} className={styles.row}>
      <code>{path}</code><button disabled={busy || state.repositories.some(repo => repo.path === path)} onClick={() =>{  action(() => commands.register(path), () =>{  setFound(paths => paths?.filter(entry => entry !== path)) }) }}>{t('register')}</button>
    </div>) : <p>{t('noScan')}</p>}</div>}
    {state.repositories.map((repo) => {
      const current = statuses[repo.id]
      const capture = (value: RepositoryStatus) =>{  setStatuses(values => ({ ...values, [repo.id]: value })) }
      return <section className={styles.card} key={repo.id}>
        <h2>{repo.path}</h2>
        <div className={styles.row}>
          <button disabled={busy} onClick={() =>{  action(() => commands.inspect(repo.id), capture) }}>{t('inspect')}</button>
          <button disabled={busy} onClick={() =>{  action(() => commands.fetch(repo.id), capture) }}>{t('fetch')}</button>
          <button disabled={busy || !current?.upstream || !!current.changes.length} onClick={() =>{  action(() => commands.change(repo.id, null), capture) }}>{t('update')}</button>
        </div>
        {current && <>
          <p>{current.branch} · {current.upstream || t('noUpstream')} · {t('divergence', { ahead: current.ahead, behind: current.behind })}</p>
          {current.changes.length ? <pre className={styles.output}>{current.changes.join('\n')}</pre> : <p>{t('clean')}</p>}
          <form onSubmit={(event) =>{  submit(event, (data) =>{  action(() => commands.change(repo.id, field(data, 'branch')), capture) }) }}>
            <fieldset disabled={busy || !!current.changes.length} className={styles.row}>
              <label>{t('switch')}<select name="branch" defaultValue="" required><option value="">{t('select')}</option>{current.branches.filter(branch => branch !== current.branch).map(branch => <option key={branch}>{branch}</option>)}</select></label>
              <button>{t('switch')}</button>
            </fieldset>
          </form>
        </>}
      </section>
    })}
  </>
}

/** Render the board and its supporting views from one profile snapshot.
 * @param props - injected resource hook, locale, and pipeline commands.
 * @returns the currently selected pipeline view.
 */
export function PipelinePage({ t, useResource, commands }: PropsRuntime<'main'> & PropsLocale<typeof NS> & { commands: Commands }) {
  const id = useId()
  const [tab, setTab] = useState<Tab>('board')
  const { action, busy, failure, clearFailure } = usePipelineAction(t)
  const snapshot = useResource<'requirements-pipeline'>('dsh-resource://requirements-pipeline/profile')
  const state = snapshot.value
  const stale = snapshot.status === 'failed'
  const view = state && { state, t, commands, action, busy: busy || stale }
  const tabItem = (value: Tab) => ({ value, label: t(value), id: `${id}-${value}`, panelId: `${id}-${value}-view` })
  const selectTab = (next: Tab) => { clearFailure(); setTab(next) }
  return <main className={styles.page}>
    <header className={styles.pageHeader}>
      <h1>{t('panel')}</h1>
      <SegmentedTabs className={styles.tabs} size="sm" items={[tabItem('board'), ...supportingViewIds.map(tabItem)]}
        label={t('panel')} value={tab} onChange={selectTab} />
    </header>
    {(stale || failure) && <p className={styles.notice} role="alert">{stale ? t('snapshotFailed') : failure}</p>}
    {!view && !stale && <p role="status">{t('loading')}</p>}
    <section className={styles.tabPanel} hidden={tab !== 'board'} id={tabItem('board').panelId} aria-labelledby={tabItem('board').id} role="tabpanel">
      {state && <Board state={state} t={t} commands={commands} readOnly={stale} />}
    </section>
    {supportingViewIds.map(name => <section key={name} className={styles.supportingView} hidden={tab !== name}
      id={tabItem(name).panelId} aria-labelledby={tabItem(name).id} role="tabpanel">
      {view && name === tab && name === 'roles' && <Roles {...view} />}
      {view && name === tab && name === 'repositories' && <Repositories {...view} />}
      {state && name === tab && name === 'dashboard' && <>
        <div className={styles.grid}>
          {stages.map(stage => <section className={styles.card} key={stage}>
            <h2>{t(stage)}</h2>
            <strong>{state.requirements.filter(item => item.stage === stage).length}</strong>
          </section>)}
        </div>
        <h2>{t('history')}</h2><RunHistory runs={state.runs} t={t} openSession={commands.openSession} />
      </>}
    </section>)}
  </main>
}
