import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { Context } from '@deepseek-ai/cordis'
import type { ActiveStage, PipelineState, RepositoryStatus, Requirement, Run, Stage, Trigger } from '../types.ts'
import type { Key, NS } from './locale.ts'
import styles from './page.module.css'

const stages: readonly Stage[] = ['analysis', 'design', 'development', 'audit', 'acceptance', 'done', 'rework']
const tabs = ['board', 'roles', 'repositories', 'dashboard'] as const
const triggers: readonly Trigger[] = ['run', 'chat', 'finalize']
const automatic: readonly Stage[] = ['analysis', 'development', 'rework', 'audit']
type Commands = Pick<Context['remote']['requirementsPipeline'], 'create' | 'addCriterion' | 'block' | 'confirm' | 'sendBack' | 'saveTemplate' | 'bindRole' | 'invoke' | 'discover' | 'register' | 'inspect' | 'fetch' | 'change'>
type T = (key: Key, params?: Record<string, string | number>) => string
type Reply<T> = { ok: true; value: T } | { ok: false; error: { message: string; details?: unknown } }
type Action = <T>(call: () => Promise<Reply<T>>, succeeded?: (value: T) => void) => void
type View = { state: PipelineState; t: T; commands: Commands; action: Action; busy: boolean }

function field(form: FormData, name: string): string {
  return String(form.get(name) ?? '')
}

function submit(event: FormEvent<HTMLFormElement>, action: (form: FormData, reset: () => void) => void): void {
  event.preventDefault()
  const form = event.currentTarget
  action(new FormData(form), () => form.reset())
}

/** Sidebar symbol that follows the configured panel icon size. */
export function PipelineIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16m6-16v16M5 9h2m4 4h2m4-4h2" />
  </svg>
}

function History({ runs, t, retry }: { runs: Run[]; t: T; retry?: (run: Run) => ReactNode }) {
  if (!runs.length) return <p>{t('noRuns')}</p>
  return <div className={styles.stack}>{runs.slice().reverse().map(run => <details key={run.id} className={styles.card}>
    <summary>{t(run.stage)} · {t(run.trigger)} · {t(run.status)} · {new Date(run.started).toLocaleString()}</summary>
    <p><code>{run.template} · v{run.version}</code></p>
    {run.retryOf && <p>{t('retry')} · <code>{run.retryOf}</code></p>}
    {run.input && <p className={styles.output}>{run.input}</p>}
    {run.result && <pre className={styles.output}>{run.result}</pre>}
    {retry?.(run)}
  </details>)}</div>
}

function RequirementDetail({ item, state, t, commands, action, busy }: View & { item: Requirement }) {
  const [input, setInput] = useState('')
  const [reason, setReason] = useState('')
  const runs = state.runs.filter(run => run.item === item.id)
  const role = item.stage === 'done' ? undefined : state.roles[item.stage]
  const running = runs.some(run => run.status === 'running')
  const latest = runs.findLast(run => run.visit === item.visit)
  return <section className={styles.card}>
    <h2>{item.title}</h2>
    <p>{t(item.stage)} · {state.repositories.find(repo => repo.id === item.repo)?.path}</p>
    {item.description && <p className={styles.output}>{item.description}</p>}
    {item.block && <p role="status">{t('blocked')} · {item.block}</p>}
    {item.feedback && <p>{t('back')} · {item.feedback}</p>}
    <h3>{t('criterion')}</h3>
    <ul>{item.tasks.map(task => <li key={task.title + '\u0000' + task.criteria}><strong>{task.title}</strong> · {task.criteria}</li>)}</ul>
    {role && <fieldset disabled={busy || running} className={styles.stack}>
      <form className={styles.row} onSubmit={event => submit(event, (data, reset) => action(() => commands.addCriterion(item.id, field(data, 'title'), field(data, 'criteria')), reset))}>
        <label>{t('subtask')}<input name="title" required /></label><label>{t('criterion')}<input name="criteria" required /></label><button>{t('add')}</button>
      </form>
      <label>{t('input')}<textarea value={input} onChange={event => setInput(event.target.value)} /></label>
      <div className={styles.row}>
        {triggers.filter(trigger => role.calls[trigger]).map(trigger => <button type="button" key={trigger} disabled={!!item.block || !item.tasks.length} onClick={() => action(() => commands.invoke(item.id, trigger, input, null), () => setInput(''))}>{t(trigger)}</button>)}
        <button type="button" disabled={!!item.block || latest?.status !== 'success' || latest.trigger !== (role.calls.finalize ? 'finalize' : 'run')} onClick={() => action(() => commands.confirm(item.id))}>{t('confirm')}</button>
      </div>
      <div className={styles.row}>
        <label>{t('reason')}<input value={reason} onChange={event => setReason(event.target.value)} /></label>
        <button type="button" disabled={!item.block && !reason.trim()} onClick={() => action(() => commands.block(item.id, item.block ? null : reason), () => setReason(''))}>{t(item.block ? 'unblock' : 'block')}</button>
        {(item.stage === 'audit' || item.stage === 'acceptance') && <button type="button" disabled={!reason.trim()} onClick={() => action(() => commands.sendBack(item.id, reason), () => setReason(''))}>{t('back')}</button>}
      </div>
    </fieldset>}
    <h3>{t('history')}</h3>
    <History runs={runs} t={t} retry={run => role && run.visit === item.visit && run.status !== 'running' && run.status !== 'success' &&
      <button disabled={busy || running || !!item.block} onClick={() => action(() => commands.invoke(item.id, run.trigger, '', run.id))}>{t('retry')}</button>} />
  </section>
}

function Board(view: View) {
  const { state, t, commands, action, busy } = view
  const [selected, setSelected] = useState<string>()
  const item = state.requirements.find(entry => entry.id === selected)
  return <>
    {state.repositories.length ? <form className={styles.card} onSubmit={event => submit(event, (data, reset) => {
      const repo = state.repositories.find(entry => entry.id === field(data, 'repo'))
      if (repo) action(() => commands.create(field(data, 'title'), field(data, 'description'), repo.id), reset)
    })}>
      <fieldset disabled={busy} className={styles.row}>
        <label>{t('title')}<input name="title" required /></label>
        <label>{t('description')}<textarea name="description" /></label>
        <label>{t('repository')}<select name="repo" required defaultValue=""><option value="">{t('select')}</option>{state.repositories.map(repo => <option value={repo.id} key={repo.id}>{repo.path}</option>)}</select></label>
        <button>{t('create')}</button>
      </fieldset>
    </form> : <p>{t('noRepositories')}</p>}
    <div className={styles.board}>{stages.map((stage) => {
      const items = state.requirements.filter(entry => entry.stage === stage)
      return <section key={stage} className={styles.column}>
        <h2>{t(stage)} <span>{items.length}</span></h2>
        {items.length ? items.map(entry => <button type="button" className={styles.item} key={entry.id} aria-pressed={selected === entry.id} onClick={() => setSelected(entry.id)}>{entry.title}{entry.block && <small>{t('blocked')}</small>}</button>) : <p>{t('empty')}</p>}
      </section>
    })}</div>
    {item && <RequirementDetail key={item.id} {...view} item={item} />}
  </>
}

function Roles({ state, t, commands, action, busy }: View) {
  const [template, setTemplate] = useState('')
  const [prompt, setPrompt] = useState('')
  return <>
    <form className={styles.card} onSubmit={event => submit(event, () => action(() => commands.saveTemplate(template, prompt), () => { setTemplate(''); setPrompt('') }))}>
      <fieldset disabled={busy} className={styles.stack}>
        <label>{t('template')}<input value={template} onChange={event => setTemplate(event.target.value)} required /></label>
        <label>{t('prompt')}<textarea value={prompt} onChange={event => setPrompt(event.target.value)} required rows={4} /></label>
        <button>{t('saveVersion')}</button>
      </fieldset>
    </form>
    <section className={styles.grid}>{stages.filter((stage): stage is ActiveStage => stage !== 'done').map(stage => <section className={styles.card} key={stage}>
      <h2>{t(stage)}</h2>
      {triggers.map((trigger) => {
        const role = state.roles[stage]
        const binding = role.calls[trigger]
        if (!binding) return null
        return <form key={`${trigger}:${binding.template}:${binding.version}:${role.auto}`} onSubmit={event => submit(event, (data) => {
          const selected = state.templates.flatMap(entry => entry.versions.map(version => ({ template: entry.id, version: version.version }))).find(value => JSON.stringify(value) === field(data, 'binding'))
          if (selected) action(() => commands.bindRole(stage, trigger, selected, data.has('auto')))
        })}>
          <fieldset disabled={busy} className={styles.stack}>
            <label>{t(trigger)}<select name="binding" defaultValue={JSON.stringify(binding)}>{state.templates.flatMap(entry => entry.versions.map((version) => {
              const option = JSON.stringify({ template: entry.id, version: version.version })
              return <option value={option} key={option}>{entry.id} · v{version.version}</option>
            }))}</select></label>
            {automatic.includes(stage) && <label className={styles.row}><input type="checkbox" name="auto" defaultChecked={role.auto} />{t('auto')}</label>}
            <button>{t('bind')}</button>
          </fieldset>
        </form>
      })}
    </section>)}</section>
    <h2>{t('versions')}</h2>
    <div className={styles.grid}>{state.templates.map(entry => <details className={styles.card} key={entry.id}>
      <summary>{entry.id}</summary>
      {entry.versions.slice().reverse().map(version => <div key={version.version}>
        <button type="button" onClick={() => { setTemplate(entry.id); setPrompt(version.prompt) }}>{entry.id} · v{version.version}</button>
        <pre className={styles.output}>{version.prompt}</pre>
      </div>)}
    </details>)}</div>
  </>
}

function Repositories({ state, t, commands, action, busy }: View) {
  const [found, setFound] = useState<string[]>()
  const [statuses, setStatuses] = useState<Record<string, RepositoryStatus>>({})
  return <>
    <form className={styles.card} onSubmit={event => submit(event, data => action(() => commands.discover(field(data, 'path')), setFound))}>
      <fieldset disabled={busy} className={styles.row}><label>{t('path')}<input name="path" required /></label><button>{t('scan')}</button></fieldset>
    </form>
    {found && <div className={styles.stack}>{found.length ? found.map(path => <div key={path} className={styles.row}>
      <code>{path}</code><button disabled={busy || state.repositories.some(repo => repo.path === path)} onClick={() => action(() => commands.register(path), () => setFound(paths => paths?.filter(entry => entry !== path)))}>{t('register')}</button>
    </div>) : <p>{t('noScan')}</p>}</div>}
    {state.repositories.map((repo) => {
      const current = statuses[repo.id]
      const capture = (value: RepositoryStatus) => setStatuses(values => ({ ...values, [repo.id]: value }))
      return <section className={styles.card} key={repo.id}>
        <h2>{repo.path}</h2>
        <div className={styles.row}>
          <button disabled={busy} onClick={() => action(() => commands.inspect(repo.id), capture)}>{t('inspect')}</button>
          <button disabled={busy} onClick={() => action(() => commands.fetch(repo.id), capture)}>{t('fetch')}</button>
          <button disabled={busy || !current?.upstream || !!current.changes.length} onClick={() => action(() => commands.change(repo.id, null), capture)}>{t('update')}</button>
        </div>
        {current && <>
          <p>{current.branch} · {current.upstream || t('noUpstream')} · {t('divergence', { ahead: current.ahead, behind: current.behind })}</p>
          {current.changes.length ? <pre className={styles.output}>{current.changes.join('\n')}</pre> : <p>{t('clean')}</p>}
          <form onSubmit={event => submit(event, data => action(() => commands.change(repo.id, field(data, 'branch')), capture))}>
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

/** Render the board and its supporting views from one profile snapshot. */
export function PipelinePage({ t, useResource, commands }: PropsRuntime<'main'> & PropsLocale<typeof NS> & { commands: Commands }) {
  const [tab, setTab] = useState<typeof tabs[number]>('board')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()
  const snapshot = useResource<'requirements-pipeline'>('dsh-resource://requirements-pipeline/profile')
  const state = snapshot.value
  const action: Action = (call, succeeded) => {
    setBusy(true)
    setFailure(undefined)
    void (async () => {
      try {
        const reply = await call()
        if (reply.ok) succeeded?.(reply.value)
        else setFailure(reply.error.message)
      } catch {
        setFailure(t('failed'))
      } finally {
        setBusy(false)
      }
    })()
  }
  const view = state && { state, t, commands, action, busy }
  return <main className={styles.page}>
    <header><h1>{t('panel')}</h1><nav className={styles.row} aria-label={t('panel')}>{tabs.map(key => <button type="button" key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>{t(key)}</button>)}</nav></header>
    {(failure || snapshot.status === 'failed') && <p role="alert">{failure ?? t('failed')}</p>}
    {!view && snapshot.status !== 'failed' && <p role="status">{t('loading')}</p>}
    {view && tab === 'board' && <Board {...view} />}
    {view && tab === 'roles' && <Roles {...view} />}
    {view && tab === 'repositories' && <Repositories {...view} />}
    {state && tab === 'dashboard' && <>
      <div className={styles.grid}>
        {stages.map(stage => <section className={styles.card} key={stage}>
          <h2>{t(stage)}</h2>
          <strong>{state.requirements.filter(item => item.stage === stage).length}</strong>
        </section>)}
      </div>
      <h2>{t('history')}</h2><History runs={state.runs} t={t} />
    </>}
  </main>
}
