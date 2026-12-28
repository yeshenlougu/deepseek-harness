/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Dialog handlers capture the preview and visit. */
import { useEffect, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Requirement, RollbackPlan } from '../types.ts'
import type { Commands, T } from './view.ts'
import { usePipelineAction } from './view.ts'
import css from './board.module.css'

/** Confirm a workflow rollback and optionally create Git recovery branches in a separate operation. */
export function RollbackDialog({ item, visit, commands, t, onClose }: {
  item: Requirement
  visit: number
  commands: Commands
  t: T
  onClose: () => void
}) {
  const [plan, setPlan] = useState<RollbackPlan>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [prepared, setPrepared] = useState(false)
  const [target, setTarget] = useState<number>()
  const [reason, setReason] = useState('')
  const { action, busy, failure } = usePipelineAction(t)
  useEffect(() => {
    let active = true
    setLoadFailed(false)
    void commands.previewRollback(item.id).then((reply) => {
      if (!active) return
      if (reply.ok) setPlan(reply.value)
      else setLoadFailed(true)
    }, () => { if (active) setLoadFailed(true) })
    return () => { active = false }
  }, [attempt, commands, item.id])
  const stale = item.visit !== visit || (plan !== undefined && plan.visit !== visit)
  const close = () => { if (!busy) onClose() }
  return <Modal open title={t('boardRollbackTitle')} closeLabel={t('close')} tone="warning" onClose={close}
    description={item.title} className={css.reasonDialog ?? ''} contentClassName={css.reasonContent ?? ''} footer={<>
      <Button variant="outline" onClick={close} disabled={busy}>{t('cancel')}</Button>
      <Button variant="primary" disabled={!plan || stale || busy} onClick={() => {
        action(() => commands.rollbackStage(item.id, visit, reason, target), onClose)
      }}>{t('boardRollback')}</Button>
    </>}>
    {stale && <p role="alert">{t('requestBlocked')}</p>}
    {loadFailed && <p role="alert">{t('failed')} <Button size="sm" onClick={() => { setAttempt(value => value + 1) }}>{t('retry')}</Button></p>}
    {!plan && !loadFailed && <p role="status">{t('loading')}</p>}
    {plan && <div className={css.rollbackBody}>
      <p>{t('boardRollbackFlow', { from: t(plan.from), to: t(plan.to) })}</p>
      {(plan.predecessors?.length ?? 0) > 1 && <label className={css.operationField}>{t('flowMapped')}
        <select value={target ?? plan.predecessors?.[0]?.visit} onChange={(event) => { setTarget(Number(event.currentTarget.value)) }}>
          {plan.predecessors?.map(entry => <option key={entry.visit} value={entry.visit}>{entry.nodeId} · {t(entry.stage)}</option>)}
        </select>
      </label>}
      {plan.running && <p>{t('boardRollbackStopsWork')}</p>}
      <label className={css.operationField}>{t('boardRollbackReason')}
        <textarea rows={3} maxLength={4000} disabled={busy} value={reason} onChange={(event) => { setReason(event.currentTarget.value) }} />
      </label>
      <section className={css.rollbackBody} aria-label={t('boardRollbackGit')}>
        {plan.branches.length === 0 ? <p>{t('boardRollbackGitMissing')}</p> : <>
          <p>{t('boardRollbackGitHelp')}</p>
          <ul>{plan.branches.map(ref => <li key={ref.repo}>
            <bdi>{ref.path}</bdi><br /><code>{ref.commit.slice(0, 12)} · {ref.branch}</code>
          </li>)}</ul>
          <div><Button variant="outline" size="sm" disabled={stale || busy || prepared} onClick={() => {
            action(() => commands.prepareRollbackGit(item.id, visit), () => { setPrepared(true) })
          }}>{t('boardRollbackGitCreate')}</Button></div>
          {prepared && <p role="status">{t('boardRollbackGitCreated')}</p>}
        </>}
      </section>
      {failure && <p role="alert">{failure}</p>}
    </div>}
  </Modal>
}
