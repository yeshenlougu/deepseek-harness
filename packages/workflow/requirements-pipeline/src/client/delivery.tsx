/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Each link and refresh addresses one checkout or run. */
/** Read-only delivery checks and owner-supplied change request links. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { missingEvidence } from '../results.ts'
import type { RepositoryId, Requirement, Run } from '../types.ts'
import { usePipelineAction } from './view.ts'
import type { Commands, T } from './view.ts'
import css from './workflows.module.css'

const kinds = { tests: 'flowTest', commit: 'flowCommit', 'pull-request': 'flowPR', checks: 'flowCI' } as const
const states = { open: 'deliveryOpen', merged: 'deliveryMerged', closed: 'deliveryClosed', unavailable: 'deliveryUnavailable' } as const
const rollup = { success: 'success', failure: 'runFailed', pending: 'deliveryPending', none: 'deliveryNoChecks', incomplete: 'deliveryIncomplete' } as const

/** Owner-maintained association. Linking does not create, update or merge requests.
 * @param props - Selected requirement and checkout.
 * @returns A credential-free URL field and explicit save or unlink action.
 */
export function ChangeRequestLink({ item, repo, path, commands, disabled, t }: {
  item: Requirement
  repo: RepositoryId
  path: string
  commands: Commands
  disabled: boolean
  t: T
}) {
  const saved = item.changeRequests?.find(value => value.repo === repo)?.url
  const [draft, setDraft] = useState<string>()
  const { action, failure, busy } = usePipelineAction(t)
  const value = draft ?? saved ?? ''
  return <details>
    <summary>{t('deliveryLink')} · <bdi>{path}</bdi></summary>
    <div className={css.bar}>
      <label className={css.field}>{t('deliveryLink')}
        <input type="url" maxLength={2048} value={value} onChange={(event) => { setDraft(event.currentTarget.value) }} disabled={disabled || busy} />
      </label>
      <Button variant="outline" disabled={disabled || busy || value === (saved ?? '')} onClick={() => {
        action(() => commands.linkChangeRequest(item.id, repo, value.trim() || null), () => { setDraft(undefined) })
      }}>{t(value.trim() ? 'deliverySave' : 'deliveryRemove')}</Button>
    </div>
    {failure && <p className={css.error} role="alert">{failure}</p>}
  </details>
}

/** Present exact Git observations and optional provider status for one run.
 * @param props - Run under review, owner commands and refresh completion action.
 * @returns Omitted when the node has no evidence.
 */
export function Delivery({ run, commands, disabled, t, refreshed }: {
  run: Run
  commands: Commands
  disabled: boolean
  t: T
  refreshed?: () => void
}) {
  const { action, failure, busy } = usePipelineAction(t)
  const [expanded, setExpanded] = useState<Run>()
  const detail = expanded?.id === run.id ? expanded : run
  const missing = missingEvidence(detail, detail.requiredEvidence ?? [])
  if (run.compact && detail.compact) return <>
    <Button size="sm" variant="outline" disabled={busy} onClick={() => {
      action(() => commands.runDetail(run.id), setExpanded)
    }}>{t('activityRun')}</Button>
    {failure && <p className={css.error}>{failure}</p>}
  </>
  if (!run.delivery?.length && !missing.length) return null
  return <section className={css.summary}>
    <h3>{t('deliveryTitle')}</h3>
    {missing.length > 0 && <p className={css.error}>{t('deliveryMissing')} · {missing.map(kind => t(kinds[kind])).join(' / ')}</p>}
    {detail.delivery?.map(entry => <div key={entry.repo} className={css.summary}>
      <strong>{t('deliveryBranch')} · {entry.branch}</strong>
      <code>{entry.before ?? '—'} → {entry.after ?? '—'}</code>
      <span className={css.subtle}>{new Date(entry.at).toLocaleString()} · {entry.repo}</span>
      {entry.stale && <p className={css.error}>{t('deliveryStale')}</p>}
      <details>
        <summary>{t('deliveryFiles')} · {entry.files.length}</summary>
        <ul>{entry.files.map((file, index) => <li key={index}><code>{file}</code></li>)}</ul>
        {entry.changes.map((line, index) => <p key={index}><code>{line}</code></p>)}
        {!entry.changes.length && <span>{t('deliveryClean')}</span>}
        {entry.truncated && <p>{t('deliveryIncomplete')}</p>}
      </details>
      {entry.forge && <>
        <strong>{t(states[entry.forge.state])} · {t(rollup[entry.forge.checks])}</strong>
        <code>{entry.forge.url}</code>
        <code>{entry.forge.head}</code>
        {entry.forge.head !== entry.after && <p className={css.error}>{t('deliveryStale')}</p>}
        {entry.forge.jobs.map((job, index) => <p key={index}>{job.name} · {job.state}</p>)}
      </>}
    </div>)}
    {run.approval === 'pending' && <div className={css.buttons}>
      <Button size="sm" variant="outline" disabled={disabled || busy} onClick={() => {
        action(() => commands.refreshEvidence(run.item, run.id), refreshed)
      }}>{t('deliveryRefresh')}</Button>
    </div>}
    {failure && <p className={css.error} role="alert">{failure}</p>}
  </section>
}
