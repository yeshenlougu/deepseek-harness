/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Visit actions capture the displayed workflow version and review token. */
/** Per-visit actions and explicit mapping of an idle requirement to a published workflow. */
import { useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { publishedWorkflow, workNode } from '../graph.ts'
import { holdsCheckout, openDiscussion } from '../discussions.ts'
import type { PipelineState, Requirement, Run, WorkflowReference } from '../types.ts'
import { Delivery } from './delivery.tsx'
import { ReviewDialog } from './review-dialog.tsx'
import { WorkflowPicker, workflowTitle } from './workflows.tsx'
import { openDesignSession, usePipelineAction } from './view.ts'
import type { Commands, T } from './view.ts'
import css from './workflows.module.css'

/** Render every active visit, preserving its identity when parallel work changes the selected lane.
 * @param props - Requirement, profile, owner actions and locale.
 * @returns Current version, active nodes, owner approval and migration controls.
 */
export function WorkflowProgress({ item, state, commands, t, readOnly }: {
  item: Requirement
  state: PipelineState
  commands: Commands
  t: T
  readOnly: boolean
}) {
  const [selected, setSelected] = useState<WorkflowReference>()
  const [nodeId, setNodeId] = useState('')
  const [reason, setReason] = useState('')
  const [review, setReview] = useState<Run>()
  const [approval, setApproval] = useState<{ visit: number; revision: number; reason: string }>()
  const { action, busy, failure } = usePipelineAction(t)
  const cursor = item.workflow
  const template = state.workflows?.find(value => value.id === cursor?.template)
  if (!cursor || !template) return null
  const graph = publishedWorkflow(state, cursor)?.definition
  const target = selected ?? state.defaultWorkflow
  const candidates = target && publishedWorkflow(state, target)?.definition.nodes
    .filter(node => workNode(node) && node.stage === item.stage)
  const runs = state.runs.filter(run => run.item === item.id)
  const disabled = readOnly || busy || !!item.block
  const reviewable = review && runs.findLast(run => run.visit === review.visit)?.reviewId === review.reviewId
  const version = t('flowShownVersion', { name: workflowTitle(template, t), version: cursor.version })
  return <section className={css.panel} aria-label={t('flowCurrent')}>
    <h3>{version}</h3>
    {cursor.nodes.filter(value => value.status === 'active').map((value) => {
      const node = graph?.nodes.find(node => node.id === value.nodeId)
      if (!node || node.kind === 'end') return null
      const latest = runs.findLast(run => run.visit === value.visit)
      const running = latest && holdsCheckout(latest)
      const reason = approval?.visit === value.visit ? approval.reason : ''
      const stale = !!reason && approval?.revision !== state.revision
      const decide = (accepted: boolean) => {
        if (!approval) return
        action(() => commands.decideHuman(item.id, value.visit, approval.revision, accepted, reason), () => { setApproval(undefined) })
      }
      const failed = latest && (latest.status === 'failed' || latest.status === 'interrupted' || latest.status === 'blocked')
      return <div key={value.visit} className={css.summary}>
        <strong>{node.name === node.id && node.stage ? t(node.stage) : node.name} · {t('flowVisit', { visit: value.visit })}</strong>
        {node.kind === 'human' && <>
          <label className={css.field}>{t('flowRequiredReason')}
            <textarea rows={2} value={reason} maxLength={4_000} onChange={(event) => {
              setApproval({ visit: value.visit, revision: state.revision, reason: event.currentTarget.value })
            }} />
          </label>
          {stale && <p className={css.error} role="alert">{t('reviewStale')}</p>}
          <div className={css.buttons}>
            <Button variant="primary" disabled={disabled || stale || !reason.trim()} onClick={() => { decide(true) }}>{t('flowHumanApprove')}</Button>
            <Button variant="outline" disabled={disabled || stale || !reason.trim()} onClick={() => { decide(false) }}>{t('flowHumanReturn')}</Button>
          </div>
        </>}
        {node.kind !== 'human' && <div className={css.buttons}>
          {running && <span>{t('running')}</span>}
          {!running && latest?.reviewId && <Button variant="outline" onClick={() => { setReview(latest) }}>{t('reviewResult')}</Button>}
          {!running && !latest?.reviewId && <>
            {node.kind === 'discussion' && <Button variant="outline" disabled={disabled} onClick={() => {
              action(() => openDesignSession(commands, item.id, value.visit))
            }}>{t('chat')}</Button>}
            {(!latest || !openDiscussion(latest)) && <Button variant="outline" disabled={disabled}
              onClick={() => {
                const trigger = node.kind === 'discussion' ? 'finalize' : 'run'
                action(() => commands.invoke(item.id, trigger, '', failed && latest.trigger === trigger ? latest.id : null, value.visit))
              }}>{t(failed ? 'retry' : 'run')}</Button>}
          </>}
        </div>}
      </div>
    })}
    {runs.filter(run => run.delivery?.length && run.approval === 'approved').slice(-2).map(run =>
      <details key={run.id}><summary>{t('deliveryTitle')} · {t(run.stage)} · {t('flowVisit', { visit: run.visit })}</summary>
        <Delivery run={run} commands={commands} disabled={disabled} t={t} />
      </details>)}
    {review && <ReviewDialog item={item} run={review} runs={runs} disabled={disabled || !reviewable} commands={commands} t={t}
      onClose={() => { setReview(undefined) }} />}
    {item.stage !== 'done' && !cursor.groups.some(group => !group.closed) && !runs.some(run => holdsCheckout(run) || openDiscussion(run))
      && <details>
        <summary>{t('flowSwitch')}</summary>
        <div className={css.summary}>
          <WorkflowPicker state={state} selected={target} t={t} change={(reference) => { setSelected(reference); setNodeId('') }} />
          <label className={css.field}>{t('flowMapped')}
            <select value={nodeId} onChange={(event) => { setNodeId(event.currentTarget.value) }}>
              <option value="">{t('select')}</option>
              {candidates?.map(node => <option key={node.id} value={node.id}>{node.name} · {node.id}</option>)}
            </select>
          </label>
          <label className={css.field}>{t('reason')}
            <textarea rows={2} maxLength={4_000} value={reason} onChange={(event) => { setReason(event.currentTarget.value) }} />
          </label>
          <Button variant="outline" disabled={disabled || !target || !reason.trim() || !nodeId} onClick={() => {
            if (target) action(() => commands.migrateWorkflow({ id: item.id, visit: item.visit, nodeId, target, reason }), () => {
              setReason('')
              setNodeId('')
            })
          }}>{t('flowConfirm')}</Button>
        </div>
      </details>}
    {failure && <p role="alert" className={css.error}>{failure}</p>}
  </section>
}
