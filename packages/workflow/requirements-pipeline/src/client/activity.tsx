/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Each action advances a page cursor. */
/** Paginated profile activity and full run history, independent of the board subscription. */
import { useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PipelineEvent, RequirementId, Run, RunId } from '../types.ts'
import type { Commands, T } from './view.ts'
import { usePipelineAction } from './view.ts'
import { RunHistory } from './run-history.tsx'
import css from './workflows.module.css'

const actors = { owner: 'docAuthorOwner', host: 'activityHost', automatic: 'activityAuto' } as const

/** Show the latest activities on demand with a stable cursor across concurrent updates.
 * @param props - Optional item filter, owner commands and locale.
 * @returns Expandable event history.
 */
export function Activity({ id, commands, t }: { id: RequirementId | null; commands: Commands; t: T }) {
  const [entries, setEntries] = useState<PipelineEvent[]>()
  const [next, setNext] = useState<number | null>(null)
  const { action, busy, failure } = usePipelineAction(t)
  const load = (cursor: number | null) => {
    action(() => commands.activity(id, cursor, 30), (page) => {
      setEntries(current => cursor === null ? page.events : [...current ?? [], ...page.events])
      setNext(page.next)
    })
  }
  return <details className={css.panel} onToggle={(event) => {
    if (event.currentTarget.open && !entries) load(null)
  }}>
    <summary>{t('activityTitle')}</summary>
    <div className={css.summary}>
      <div className={css.buttons}><Button variant="outline" size="sm" disabled={busy} onClick={() => { load(null) }}>{t('activityRefresh')}</Button></div>
      {entries?.map((entry, index) => <div className={css.summary} key={index}>
        <strong>{t(actors[entry.actor])} · <code>{entry.operation}</code> · {new Date(entry.at).toLocaleString()}</strong>
        {entry.item && !id && <code>{entry.item}</code>}
        {entry.runId && <code>{entry.runId}</code>}
        {entry.visit && <span>{t('flowVisit', { visit: entry.visit })} · {entry.result}</span>}
        {entry.reason && <p>{entry.reason}</p>}
      </div>)}
      {entries?.length === 0 && <p>{t('activityEmpty')}</p>}
      {next !== null && <Button variant="outline" disabled={busy} onClick={() => { load(next) }}>{t('activityMore')}</Button>}
      {failure && <p className={css.error} role="alert">{failure}</p>}
    </div>
  </details>
}

/** Read full run data only when the dashboard or an individual history is open.
 * @param props - Optional item filter, current board revision, session opener and locale.
 * @returns A chronological page of complete results with continuation controls.
 */
export function FullHistory({ id, commands, t, revision, titles }: {
  id: RequirementId | null
  commands: Commands
  t: T
  revision: number
  titles?: ReadonlyMap<string, string>
}) {
  const [runs, setRuns] = useState<Run[]>()
  const [next, setNext] = useState<RunId | null>(null)
  const [stale, setStale] = useState(false)
  const { busy, action, failure } = usePipelineAction(t)
  const { history } = commands
  useEffect(() => {
    let closed = false
    void history(id, null, 20).then((reply) => {
      if (closed) return
      setStale(!reply.ok)
      if (reply.ok) {
        setRuns(reply.value.runs.toReversed())
        setNext(reply.value.next)
      }
    }, () => { if (!closed) setStale(true) })
    return () => { closed = true }
  }, [id, revision, history])
  return <div className={css.summary}>
    {runs && <RunHistory runs={runs} t={t} openSession={commands.openSession} canOpenSession={run => run.outcome !== 'workspaceFailed'}
      {...(titles ? { titles } : {})} />}
    {next !== null && <Button variant="outline" disabled={busy} onClick={() => {
      action(() => history(id, next, 20), (page) => {
        setRuns(current => [...page.runs.toReversed(), ...current ?? []])
        setNext(page.next)
      })
    }}>{t('activityMore')}</Button>}
    {(failure || stale) && <p className={css.error} role="alert">{failure ?? t('snapshotFailed')}</p>}
  </div>
}
