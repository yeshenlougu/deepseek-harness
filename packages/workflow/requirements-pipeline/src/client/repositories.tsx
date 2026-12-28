/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** Repository registry and explicit Git operations over the pipeline Host. */
import { useEffect, useId, useRef, useState } from 'react'
import { Button, IconWarningTriangleOutlineRegular, Input, Modal, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-host-directory-picker-auto/client'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { holdsCheckout } from '../discussions.ts'
import type { Repository, RepositoryId, RepositoryStatus } from '../types.ts'
import type { Key } from './locale.ts'
import type { T, View } from './view.ts'
import styles from './repositories.module.css'

const columnKeys = ['repoName', 'repoBranch', 'repoStatus', 'repoComparison', 'repoLastCommit', 'repoActions'] as const
const refusals = {
  invalid: 'invalidRequest', missing: 'repoNotAvailable', running: 'repoActive', blocked: 'requestBlocked',
  criteria: 'needsCriterion', result: 'needsResult', checkout: 'checkoutFailed', dirty: 'dirtyCheckout',
  upstream: 'upstreamMissing', scan: 'scanFailed', storage: 'storageUnavailable', repositoryRequired: 'repositoryRequired',
  modelUnavailable: 'pipelineModelUnavailable', workspace: 'boardWorkspaceFailed', documentChanged: 'boardDocumentChanged', discussionUnavailable: 'boardDiscussionUnavailable',
} as const

type Issue = { target: string; key: Key }
type Notice = { key: Key; params?: Record<string, string | number>; issues?: Issue[]; stopped?: boolean }
type Result<V> = { value: V; ok: true } | { key: Key; ok: false }
type Batch<E, V> = { done: { entry: E; value: V }[]; failed: { entry: E; key: Key }[]; skipped: E[] }
type Dialog = { kind: 'add' | 'history' } | { kind: 'detail' | 'branch'; repo: Repository }
  | { kind: 'update'; repos: Repository[]; batch: boolean; preflight?: Batch<Repository, RepositoryStatus> }
type Scan = { paths: string[]; selected: Set<string> }

function repoName(path: string): string {
  return path.split(path.startsWith('/') ? '/' : /[/\\]/u).filter(Boolean).at(-1) ?? path
}

function failureKey(error: RemoteFailure): Key {
  if (error.code === 'requirementsPipeline/refused') return refusals[error.details.reason]
  if (error.code === 'requirementsPipeline/owner-only') return 'ownerOnly'
  if (error.code === 'gateway/bad-request') return 'invalidRequest'
  return 'unknownOutcome'
}

function stopBatch(key: Key): boolean {
  return key === 'unknownOutcome' || key === 'storageUnavailable' || key === 'ownerOnly'
}

async function call<V>(request: () => Promise<RemoteResult<V>>): Promise<Result<V>> {
  try {
    const reply = await request()
    return reply.ok ? reply : { ok: false, key: failureKey(reply.error) }
  } catch (_dispatchError) {
    return { ok: false, key: 'unknownOutcome' }
  }
}

async function inOrder<E, V>(entries: E[], request: (entry: E) => Promise<RemoteResult<V>>, signal: AbortSignal): Promise<Batch<E, V>> {
  const result: Batch<E, V> = { done: [], failed: [], skipped: [] }
  for (const [index, entry] of entries.entries()) {
    signal.throwIfAborted()
    const reply = await call(() => request(entry))
    if (reply.ok) {
      result.done.push({ entry, value: reply.value })
    } else {
      result.failed.push({ entry, key: reply.key })
      if (stopBatch(reply.key)) {
        result.skipped = entries.slice(index + 1)
        break
      }
    }
  }
  return result
}

function batchNotice<E, V>(key: Key, batch: Batch<E, V>, target: (entry: E) => string, excluded: Issue[] = []): Notice {
  return {
    key, params: { done: batch.done.length, failed: batch.failed.length, skipped: batch.skipped.length + excluded.length },
    issues: [...excluded, ...batch.failed.map(({ entry, key }) => ({ target: target(entry), key })),
      ...batch.skipped.map(entry => ({ target: target(entry), key: 'repoNotAttempted' as const }))],
    stopped: batch.skipped.length > 0,
  }
}

function issuesFor(batch: Batch<Repository, RepositoryStatus>): Issue[] {
  return [
    ...batch.failed.map(({ entry, key }) => ({ target: entry.path, key })),
    ...batch.skipped.map(entry => ({ target: entry.path, key: 'repoNotAttempted' as const })),
  ]
}

function updatePlan(repos: Repository[], preflight: Batch<Repository, RepositoryStatus>, occupied: Set<RepositoryId>) {
  const ready: Repository[] = []
  const blocked: Issue[] = []
  const checked = new Map(preflight.done.map(({ entry, value }) => [entry.id, value]))
  for (const repo of repos) {
    const status = checked.get(repo.id)
    if (occupied.has(repo.id)) blocked.push({ target: repo.path, key: 'repoActive' })
    else if (status?.changes.length) blocked.push({ target: repo.path, key: 'dirtyCheckout' })
    else if (status && (!status.branch || !status.upstream)) blocked.push({ target: repo.path, key: 'upstreamMissing' })
    else if (status) ready.push(repo)
    else if (!preflight.failed.some(({ entry }) => entry.id === repo.id) && !preflight.skipped.some(entry => entry.id === repo.id)) {
      blocked.push({ target: repo.path, key: 'repoNotAttempted' })
    }
  }
  return { ready, blocked: [...blocked, ...issuesFor(preflight)] }
}

function tag(t: T, occupied: boolean, status: RepositoryStatus | undefined) {
  if (occupied) return <Tag tone="info">{t('repositoryBusy')}</Tag>
  if (!status) return <Tag tone="outline">{t('repoUninspected')}</Tag>
  return status.changes.length ? <Tag tone="warning">{t('repoDirty')}</Tag> : <Tag tone="success">{t('repoClean')}</Tag>
}

function comparison(t: T, status: RepositoryStatus | undefined): string {
  if (!status) return t('repoUninspected')
  if (!status.upstream) return t('noUpstream')
  return t('divergence', { ahead: status.ahead, behind: status.behind })
}

function IssueList({ t, issues }: { t: T; issues: Issue[] }) {
  return <ul className={styles.issues}>{issues.map(({ target, key }) => <li key={`${target}:${key}`}>{t('repoIssue', { name: target, issue: t(key) })}</li>)}</ul>
}

function ResultNotice({ t, notice }: { t: T; notice: Notice }) {
  return <>
    <p>{t(notice.key, notice.params)}</p>
    {notice.issues && notice.issues.length > 0 && <IssueList t={t} issues={notice.issues} />}
    {notice.stopped && <p>{t('repoPartialStop')}</p>}
  </>
}

function RepositoryDetail({ t, repo, status, occupied, busy, check, fetch }: {
  t: T
  repo: Repository
  status: RepositoryStatus | undefined
  occupied: boolean
  busy: boolean
  check: () => void
  fetch: () => void
}) {
  return <div className={styles.detail}>
    <div className={styles.detailActions} role="group" aria-label={t('repoActionsFor', { name: repoName(repo.path) })}>
      <Button size="sm" variant="outline" disabled={busy} onClick={check}>{t('inspect')}</Button>
      <Button size="sm" variant="outline" disabled={busy || occupied} onClick={fetch}>{t('fetch')}</Button>
      {!!status?.changes.length && <Button size="sm" variant="outline" disabled>{t('repoDiscard')}</Button>}
    </div>
    {occupied && <p className={styles.muted}>{t('repoActive')}</p>}
    {!!status?.changes.length && <p className={styles.muted}>{t('repoUnsupported')}</p>}
    <section className={styles.detailSection}><h3>{t('repoLastCommit')}</h3>
      <code>{status?.commit ?? t('activityClean')}</code>
    </section>
    <section className={styles.detailSection}>
      <h3>{t('repoChanges')}</h3>
      {!!status?.changes.length && <ul className={styles.files}>{status.changes.map(line => <li key={line}><code>{line}</code></li>)}</ul>}
      {!status?.changes.length && <p className={styles.muted}>{t(status ? 'repoNoChanges' : 'repoUninspected')}</p>}
    </section>
    <section className={styles.detailSection}><h3>{t('repoStash')}</h3><p className={styles.muted}>{t('repoUnavailable')}</p></section>
    <details className={styles.detailSection}>
      <summary>{t('repoInfo')}</summary>
      <dl className={styles.metadata}>
        <dt>{t('repoLocalDirectory')}</dt><dd><code>{repo.path}</code></dd>
        <dt>{t('repoBranch')}</dt><dd><code>{status ? status.branch || t('repoDetached') : t('repoUninspected')}</code></dd>
        <dt>{t('repoDetailStatus')}</dt><dd>{tag(t, occupied, status)}</dd>
        <dt>{t('repoUpstream')}</dt><dd><code>{status ? status.upstream || t('noUpstream') : t('repoUninspected')}</code></dd>
        <dt>{t('repoComparison')}</dt><dd>{comparison(t, status)}</dd>
      </dl>
    </details>
  </div>
}

/** Render repository operations and use the profile's directory picker to fill the scan path.
 * @param props - Committed registry, locale, Host commands, and directory picker renderer.
 * @returns Repository management view.
 */
export function Repositories({ state, t, commands, busy, renderFactorySlot }: View & PropsRenderFactories) {
  const formId = useId()
  const unavailableId = useId()
  const [dialog, setDialog] = useState<Dialog>()
  const [statuses, setStatuses] = useState(() => new Map<RepositoryId, RepositoryStatus>())
  const [selected, setSelected] = useState(() => new Set<RepositoryId>())
  const [path, setPath] = useState('')
  const [picking, setPicking] = useState(false)
  const [scan, setScan] = useState<Scan>()
  const [branch, setBranch] = useState('')
  const [pending, setPending] = useState<Key>()
  const [issue, setIssue] = useState<Key>()
  const [notice, setNotice] = useState<Notice>()
  const [history, setHistory] = useState<Notice[]>([])
  const active = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => { active.current?.abort() }, [])

  const repos = state.repositories
  const occupied = new Set(state.runs.filter(holdsCheckout)
    .flatMap(run => run.repositories ?? (run.repo === null ? [] : [run.repo])))
  const checkedRepos = repos.filter(repo => selected.has(repo.id))
  const allSelected = repos.length > 0 && repos.length === checkedRepos.length
  const locked = busy || pending !== undefined
  const dialogRepo = dialog && 'repo' in dialog ? dialog.repo : undefined
  const status = dialogRepo && statuses.get(dialogRepo.id)
  const repoOccupied = dialogRepo !== undefined && occupied.has(dialogRepo.id)
  const checkoutIssue = status?.changes.length ? 'dirtyCheckout' : undefined
  const branchIssue = repoOccupied ? 'repoActive' : checkoutIssue
  const alternatives = status?.branches.filter(value => value !== status.branch) ?? []
  const canSwitch = !locked && !branchIssue && alternatives.includes(branch)
  const plan = dialog?.kind === 'update' && dialog.preflight ? updatePlan(dialog.repos, dialog.preflight, occupied) : undefined
  const candidates = scan?.paths.filter(candidate => !repos.some(repo => repo.path === candidate)) ?? []
  const chosen = candidates.filter(candidate => scan?.selected.has(candidate))

  function open(next: Dialog) {
    setIssue(undefined)
    setNotice(undefined)
    setDialog(next)
  }

  function record(next: Notice) {
    setNotice(next)
    setHistory(items => [...items, next])
  }

  function start(label: Key, execute: (signal: AbortSignal) => Promise<void>) {
    if (busy || active.current) return
    setPicking(false)
    const controller = new AbortController()
    active.current = controller
    setPending(label)
    setIssue(undefined)
    setNotice(undefined)
    void execute(controller.signal).catch(() => {
      if (!controller.signal.aborted) setIssue('unknownOutcome')
    }).finally(() => {
      if (active.current !== controller) return
      active.current = undefined
      if (!controller.signal.aborted) setPending(undefined)
    })
  }

  function remember(results: Batch<Repository, RepositoryStatus>) {
    setStatuses((current) => {
      const next = new Map(current)
      for (const { entry } of results.failed) next.delete(entry.id)
      for (const { entry, value } of results.done) next.set(entry.id, value)
      return next
    })
  }

  function checkRepo(repo: Repository, remote: boolean) {
    start(remote ? 'repoChecking' : 'repoWorking', async (signal) => {
      const result = await inOrder([repo], entry => remote ? commands.fetch(entry.id) : commands.inspect(entry.id, signal), signal)
      if (signal.aborted) return
      remember(result)
      const failed = result.failed[0]
      if (failed) setIssue(failed.key)
      else if (remote) record({ key: 'repoFetchDone', params: { name: repoName(repo.path) } })
    })
  }

  function showRepo(kind: 'detail' | 'branch', repo: Repository) {
    setBranch('')
    open({ kind, repo })
    checkRepo(repo, false)
  }

  function checkUpdates() {
    start('repoChecking', async (signal) => {
      const blocked = repos.filter(repo => occupied.has(repo.id)).map(repo => ({ target: repo.path, key: 'repoActive' as const }))
      const result = await inOrder(repos.filter(repo => !occupied.has(repo.id)), repo => commands.fetch(repo.id), signal)
      if (signal.aborted) return
      remember(result)
      record(batchNotice('repoCheckedSummary', result, repo => repo.path, blocked))
    })
  }

  function prepareUpdate(targets: Repository[], batch: boolean) {
    open({ kind: 'update', repos: targets, batch })
    start('repoWorking', async (signal) => {
      const preflight = await inOrder(targets.filter(repo => !occupied.has(repo.id)), repo => commands.inspect(repo.id, signal), signal)
      if (signal.aborted) return
      remember(preflight)
      setDialog({ kind: 'update', repos: targets, batch, preflight })
    })
  }

  function update() {
    if (!plan?.ready.length) return
    start('repoUpdating', async (signal) => {
      const result = await inOrder(plan.ready, repo => commands.change(repo.id, null), signal)
      if (signal.aborted) return
      remember(result)
      setDialog(undefined)
      record(batchNotice('repoUpdatedSummary', result, repo => repo.path, plan.blocked))
    })
  }

  function switchBranch(repo: Repository) {
    if (!canSwitch) return
    start('repoSwitching', async (signal) => {
      const result = await inOrder([repo], entry => commands.change(entry.id, branch), signal)
      if (signal.aborted) return
      remember(result)
      if (result.failed[0]) setIssue(result.failed[0].key)
      else {
        setDialog(undefined)
        record({ key: 'repoSwitchDone', params: { name: repoName(repo.path), branch } })
      }
    })
  }

  async function register(paths: string[], signal: AbortSignal) {
    const result = await inOrder(paths, candidate => commands.register(candidate), signal)
    if (signal.aborted) return
    const registered = new Set(result.done.map(({ entry }) => entry))
    setScan(current => stopBatch(result.failed.at(-1)?.key ?? 'repoNotAttempted') ? undefined : current && ({
      paths: current.paths.filter(candidate => !registered.has(candidate)), selected: new Set<string>(),
    }))
    if (!result.failed.length) setDialog(undefined)
    record(batchNotice('repoAddedSummary', result, candidate => candidate))
  }

  function discover() {
    const root = path.trim()
    if (!root) return
    start('repoLooking', async (signal) => {
      setScan(undefined)
      const result = await call(() => commands.discover(root, signal))
      if (signal.aborted) return
      if (!result.ok) setIssue(result.key)
      else if (result.value.length === 1 && result.value[0] === root) {
        setPending('repoAdding')
        await register([root], signal)
      } else setScan({ paths: result.value, selected: new Set() })
    })
  }

  function setDirectory(next: string) {
    setPicking(false)
    setPath(next)
    setScan(undefined)
    setIssue(undefined)
    setNotice(undefined)
  }

  function browse() {
    setIssue(undefined)
    setNotice(undefined)
    setPicking(true)
  }

  function close() {
    if (!active.current) {
      setPicking(false)
      setDialog(undefined)
      setIssue(undefined)
    }
  }

  let dialogTitle = t(dialog?.kind === 'add' ? 'repoAddLocal' : 'repoHistory')
  if (dialog?.kind === 'detail') dialogTitle = repoName(dialog.repo.path)
  if (dialog?.kind === 'branch') dialogTitle = t('repoBranchDialog', { name: repoName(dialog.repo.path) })
  if (dialog?.kind === 'update') {
    dialogTitle = dialog.batch ? t('repoBatchUpdate') : t('repoOneUpdate', { name: repoName(dialog.repos[0]?.path ?? '') })
  }
  const standardDialog = dialog?.kind === 'branch' ? styles.branchDialog : styles.dialog
  const cancel = <Button size="sm" variant="outline" disabled={pending !== undefined} onClick={close}>
    {t(dialog?.kind === 'history' || (dialog?.kind === 'update' && !plan?.ready.length) ? 'close' : 'cancel')}
  </Button>

  return <div className={styles.page}>
    <section className={styles.toolbar} aria-label={t('repositories')}>
      <div className={styles.toolbarLine}>
        <div className={styles.heading}><h2>{t('repositories')}</h2><span className={styles.muted}>{t('repoCount', { count: repos.length })}</span></div>
        <div className={styles.toolbarActions} role="group" aria-label={t('repoToolbar')}>
          <Button size="sm" variant="outline" disabled={pending !== undefined} onClick={() => { open({ kind: 'history' }) }}>{t('repoHistory')}</Button>
          <Button size="sm" variant="outline" disabled aria-describedby={unavailableId}>{t('repoCredentials')}</Button>
          <Button size="sm" variant="outline" disabled={locked || !repos.length} onClick={checkUpdates}>{t('repoCheckUpdates')}</Button>
          <Button size="sm" variant="outline" disabled={locked || !checkedRepos.length} onClick={() => { prepareUpdate(checkedRepos, true) }}>{t('repoBatchUpdate')}</Button>
          <Button size="sm" variant="primary" disabled={locked} onClick={() => { setDirectory(''); open({ kind: 'add' }) }}>{t('repoAddLocal')}</Button>
          <Button size="sm" variant="outline" disabled aria-describedby={unavailableId}>{t('repoClone')}</Button>
        </div>
      </div>
      <p className={styles.warning}><IconWarningTriangleOutlineRegular size={16} aria-hidden="true" />{t('repoWorktreeWarning')}</p>
      <p className={styles.muted} id={unavailableId}>{t('repoUnsupported')}</p>
    </section>

    <section className={styles.list} aria-label={t('repoRegistered')}>
      <table className={styles.table} role="table" aria-label={t('repoRegistered')}>
        <thead role="rowgroup"><tr role="row">
          <th scope="col" role="columnheader"><input type="checkbox" aria-label={t('repoSelectAll')}
            ref={(node) => { if (node) node.indeterminate = !allSelected && checkedRepos.length > 0 }}
            checked={allSelected} disabled={!repos.length || locked}
            onChange={(event) => { setSelected(new Set(event.target.checked ? repos.map(repo => repo.id) : [])) }} /></th>
          {columnKeys.map(key => <th scope="col" role="columnheader" key={key}>{t(key)}</th>)}
        </tr></thead>
        <tbody role="rowgroup">
          {!repos.length && <tr role="row"><td role="cell" colSpan={7} className={styles.empty}>{t('noRepositories')}</td></tr>}
          {repos.map((repo) => {
            const current = statuses.get(repo.id)
            const latest = state.runs.findLast(run => run.baseline?.some(entry => entry.repo === repo.id))
            const commit = current?.commit ?? latest?.delivery?.find(entry => entry.repo === repo.id)?.after
              ?? latest?.baseline?.find(entry => entry.repo === repo.id)?.commit
            const holder = state.runs.find(run => holdsCheckout(run) && (run.repo === repo.id || run.repositories?.includes(repo.id)))
            const owner = state.requirements.find(item => item.id === holder?.item)
            const name = repoName(repo.path)
            return <tr role="row" key={repo.id}>
              <td role="cell"><input type="checkbox" aria-label={t('repoSelect', { path: repo.path })} checked={selected.has(repo.id)} disabled={locked}
                onChange={(event) => {
                  const checked = event.target.checked
                  setSelected((current) => {
                    const next = new Set(current)
                    if (checked) next.add(repo.id)
                    else next.delete(repo.id)
                    return next
                  })
                }} /></td>
              <td role="cell"><div className={styles.identity}><strong>{name}</strong><code className={styles.muted}>{repo.path}</code></div></td>
              <td role="cell"><span className={styles.mobileLabel} aria-hidden="true">{t('repoBranch')}</span><code>{current ? current.branch || t('repoDetached') : t('repoUninspected')}</code></td>
              <td role="cell"><span className={styles.mobileLabel} aria-hidden="true">{t('repoStatus')}</span>{tag(t, occupied.has(repo.id), current)}
                {owner && <p className={styles.muted}>{owner.title} · {t(owner.stage)}</p>}</td>
              <td role="cell" className={styles.muted}><span className={styles.mobileLabel} aria-hidden="true">{t('repoComparison')}</span>{comparison(t, current)}</td>
              <td role="cell" className={styles.muted}><span className={styles.mobileLabel} aria-hidden="true">{t('repoLastCommit')}</span>
                {commit ? <code title={commit}>{commit.slice(0, 12)}</code> : <span aria-label={t('repoUnavailable')}>{t('repoUnavailableMark')}</span>}</td>
              <td role="cell"><div className={styles.rowActions} role="group" aria-label={t('repoActionsFor', { name })}>
                <Button size="sm" disabled={locked} onClick={() => { prepareUpdate([repo], false) }}>{t('repoUpdate')}</Button>
                <Button size="sm" disabled={locked} onClick={() => { showRepo('detail', repo) }}>{t('repoDetails')}</Button>
                <Button size="sm" disabled={locked} onClick={() => { showRepo('branch', repo) }}>{t('repoSwitchBranch')}</Button>
                <Button size="sm" disabled aria-describedby={unavailableId}>{t('repoRemove')}</Button>
              </div></td>
            </tr>
          })}
        </tbody>
      </table>
      {!dialog && (pending || issue || notice) && <div className={styles.feedback} role={issue || notice?.issues?.length ? 'alert' : 'status'}>
        {pending && <p>{t(pending)}</p>}
        {issue && <p className={styles.error}>{t(issue)}</p>}
        {notice && <ResultNotice t={t} notice={notice} />}
      </div>}
    </section>

    <Modal open={dialog !== undefined} title={dialogTitle} closeLabel={t('close')} onClose={close} backdropBlur={false}
      className={(dialog?.kind === 'detail' ? styles.drawer : standardDialog) ?? ''}
      contentClassName={styles.dialogContent ?? ''}
      footer={dialog?.kind !== 'detail' && <div className={styles.footer}>
        {cancel}
        {dialog?.kind === 'add' && candidates.length > 0 && <Button size="sm" variant="primary" disabled={locked || !chosen.length}
          onClick={() => { start('repoAdding', signal => register(chosen, signal)) }}>{t('repoAddSelected')}</Button>}
        {dialog?.kind === 'update' && !!plan?.ready.length && <Button size="sm" variant="primary" disabled={locked} onClick={update}>{t('repoConfirmUpdate')}</Button>}
        {dialog?.kind === 'branch' && <Button size="sm" variant="primary" disabled={!canSwitch} onClick={() => { switchBranch(dialog.repo) }}>{t('repoConfirmSwitch')}</Button>}
      </div>}>
      <div className={styles.dialogBody}>
        {dialog?.kind === 'history' && <>
          <p className={styles.muted}>{t('repoHistoryScope')}</p>
          {history.length ? <ol reversed className={styles.history}>
            {history.map((entry, index) => <li key={index}><ResultNotice t={t} notice={entry} /></li>).reverse()}
          </ol>
            : <p>{t('repoNoHistory')}</p>}
        </>}
        {dialog?.kind === 'add' && <>
          <form className={styles.directory} onSubmit={(event) => { event.preventDefault(); discover() }}>
            <label htmlFor={`${formId}-path`}>{t('repoLocalDirectory')}</label>
            <Input id={`${formId}-path`} value={path} onChange={(event) => { setDirectory(event.target.value) }} required
              aria-describedby={`${formId}-hint`} placeholder={t('repoPathExample')} maxLength={4096} disabled={locked} spellCheck={false} autoComplete="off" />
            <Button size="sm" variant="outline" disabled={locked} onClick={browse}>{t('repoBrowse')}</Button>
            <Button size="sm" variant="outline" type="submit" disabled={locked || !path.trim()}>{t('scan')}</Button>
            <p className={styles.muted} id={`${formId}-hint`}>{t('repoPathHelp')}</p>
          </form>
          {picking && renderFactorySlot('directory.browser', {
            open: true,
            busy: false,
            onPicked: setDirectory,
            onCancel: () => { setPicking(false) },
            onError: () => { setPicking(false); setIssue('repoPickerUnavailable') },
          }, { fallback: <p className={styles.error} role="alert">{t('repoPickerUnavailable')}</p> })}
          {scan && <section className={styles.scanResults} aria-label={t('repoScanResults')}>
            <p role="status">{candidates.length ? t('repoScanCount', { count: candidates.length }) : t('noScan')}</p>
            {candidates.length > 0 && <fieldset className={styles.choices} disabled={locked}>
              <legend>{t('repoChoose')}</legend>
              {candidates.map(candidate => <div className={styles.candidate} key={candidate}>
                <label><input type="checkbox" checked={scan.selected.has(candidate)} onChange={(event) => {
                  const checked = event.target.checked
                  setScan((current) => {
                    if (!current) return current
                    const selected = new Set(current.selected)
                    if (checked) selected.add(candidate); else selected.delete(candidate)
                    return { ...current, selected }
                  })
                }} /><span className={styles.identity}>
                  <strong>{repoName(candidate)}</strong><code className={styles.muted}>{candidate}</code>
                </span></label>
                <Button size="sm" variant="outline" disabled={locked} onClick={() => { start('repoAdding', signal => register([candidate], signal)) }}>{t('register')}</Button>
              </div>)}
            </fieldset>}
          </section>}
        </>}
        {dialog?.kind === 'update' && plan && <>
          <p>{plan.ready.length ? t('repoUpdateCount', { count: plan.ready.length }) : t('repoNoUpdate')}</p>
          {plan.blocked.length > 0 && <><p>{t('repoBlocked')}</p><IssueList t={t} issues={plan.blocked} /></>}
        </>}
        {dialog?.kind === 'detail' && <RepositoryDetail t={t} repo={dialog.repo} status={status} busy={locked} occupied={repoOccupied}
          check={() => { checkRepo(dialog.repo, false) }} fetch={() => { checkRepo(dialog.repo, true) }} />}
        {dialog?.kind === 'branch' && <>
          {branchIssue && <p className={styles.muted}>{t(branchIssue)}</p>}
          {!branchIssue && status && !alternatives.length && <p className={styles.muted}>{t('repoNoAlternate')}</p>}
          {status && <fieldset className={styles.branches} disabled={locked || !!branchIssue} aria-label={t('repoLocalBranches')}>
            {status.branches.map(value => <label className={styles.branchOption} key={value}>
              <input type="radio" name={`${formId}-branch`} value={value} checked={branch === value} disabled={value === status.branch}
                onChange={() => { setBranch(value) }} />
              <code>{value}</code>{value === status.branch && <Tag tone="outline">{t('repoCurrent')}</Tag>}
            </label>)}
          </fieldset>}
        </>}
        {pending && <p className={styles.muted} role="status">{t(pending)}</p>}
        {issue && <p className={styles.error} role="alert">{t(issue)}</p>}
        {notice && <div className={styles.feedback} role={notice.issues?.length ? 'alert' : 'status'}><ResultNotice t={t} notice={notice} /></div>}
      </div>
    </Modal>
  </div>
}
