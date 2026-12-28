/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Actions close over the displayed decision and editable notes. */
/** Owner review of a frozen report and its supporting documents. */
import { useEffect, useMemo, useState } from 'react'
import { Button, MarkdownText, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Delivery } from './delivery.tsx'
import { missingEvidence, verdictFor } from '../results.ts'
import type { Requirement, ReviewRequest, Run } from '../types.ts'
import { usePipelineAction } from './view.ts'
import type { Commands, T } from './view.ts'
import css from './page.module.css'
import boardCss from './board.module.css'

const verdictLabel = { pass: 'reviewPass', fail: 'reviewFail', 'needs-info': 'reviewInfo', unverified: 'reviewUnknown' } as const

/** Keep the report token fixed even when the board subscription receives another result.
 * @param props - Selected visit, current result and commands.
 * @returns A modal with the exact evidence underlying an owner decision.
 */
export function ReviewDialog(props: {
  item: Requirement
  run: Run
  runs: readonly Run[]
  disabled: boolean
  commands: Commands
  t: T
  onClose: () => void
}) {
  const { commands, run, t, onClose } = props
  const [detail, setDetail] = useState<Run | null>()
  useEffect(() => {
    if (!run.compact) return
    let closed = false
    void commands.runDetail(run.id).then((reply) => {
      if (!closed) setDetail(reply.ok && reply.value.reviewId === run.reviewId ? reply.value : null)
    }, () => { if (!closed) setDetail(null) })
    return () => { closed = true }
  }, [commands, run])
  if (run.compact && !detail) return <Modal open title={t('reviewResult')} onClose={onClose} closeLabel={t('close')}>
    <p role="status">{t(detail === null ? 'reviewStale' : 'loading')}</p>
  </Modal>
  return <Report {...props} run={detail ?? run} />
}

function Report({ item, run, runs, disabled, commands, t, onClose }: {
  item: Requirement
  run: Run
  runs: readonly Run[]
  disabled: boolean
  commands: Commands
  t: T
  onClose: () => void
}) {
  const [reason, setReason] = useState('')
  const [bodies, setBodies] = useState<string[] | null>()
  const { busy, failure, action } = usePipelineAction(t)
  const { readDocument } = commands
  const labels = useMemo(() => ({
    code: { copyLabel: t('boardDocumentCopyCode'), copiedLabel: t('boardDocumentCopiedCode') }, footnotes: t('boardDocumentFootnotes'),
  }), [t])
  useEffect(() => {
    let closed = false
    void Promise.all((run.documents ?? []).map(async (doc) => {
      const reply = await readDocument(run.item, doc.nodeId, run.id)
      return reply.ok ? reply.value : null
    })).then((values) => {
      if (!closed) setBodies(values.every((value): value is string => !!value?.trim()) ? values : null)
    }, () => { if (!closed) setBodies(null) })
    return () => { closed = true }
  }, [readDocument, run])
  const report = run.stageResult
  const verdict = verdictFor(item.tasks, report)
  const positive = verdict === 'pass' && run.approval === 'pending' && !missingEvidence(run, run.requiredEvidence ?? []).length
  const prior = runs.flatMap(entry => entry.decisions ?? []).filter(entry => entry.action === 'return' || entry.action === 'request-info')
  const decide = (outcome: ReviewRequest['action']) => {
    const reviewId = run.reviewId
    if (!reviewId || disabled) return
    action(() => commands.review({ id: item.id, runId: run.id, visit: run.visit, reviewId, action: outcome, reason }), onClose)
  }
  const blocked = busy || disabled || !run.reviewId
  return <Modal open onClose={() => { if (!busy) onClose() }} title={t(run.stage === 'audit' ? 'reviewAuditResult' : 'reviewResult')}
    description={item.title} closeLabel={t('close')} className={boardCss.detailDialog ?? ''} contentClassName={boardCss.reasonContent ?? ''}>
    <div className={boardCss.review}>
      <h3>{t('reviewVerdict')} · {t(verdictLabel[verdict])}</h3>
      <p>{report?.summary || run.result}</p>
      <section className={css.detailSection}><h3>{t('requirementsAndCriteria')}</h3>
        {item.tasks.map((task, index) => {
          const result = report?.criteria.find(entry => entry.index === index + 1)
          return <div key={index}>
            <strong>{task.title} · {t(verdictLabel[result?.verdict ?? 'unverified'])}</strong>
            <p>{task.criteria}</p><p className={css.meta}>{result?.evidence}</p>
          </div>
        })}
      </section>
      {bodies === undefined && <p>{t('loading')}</p>}
      {bodies === null && <p className={css.notice} role="alert">{t('reviewMissing')}</p>}
      {bodies?.map((text, index) => <section className={css.detailSection} key={index}>
        <h3>{run.documents?.[index]?.fileName}</h3><MarkdownText text={text} labels={labels} omitHtml />
      </section>)}
      {!!report?.tests.length && <section className={css.detailSection}><h3>{t('reviewTests')}</h3>
        {report.tests.map((test, index) => <div key={index}><strong>{test.command} · {t('reviewExitCode', { code: test.exitCode })}</strong>
          <pre className={css.output}>{test.output}</pre></div>)}
      </section>}
      <Delivery run={run} commands={commands} t={t} disabled={blocked} refreshed={onClose} />
      {prior.length > 0 && <section className={css.detailSection}><h3>{t('reviewReturns')}</h3>
        {prior.map(entry => <p key={entry.reviewId}>{new Date(entry.at).toLocaleString()} · {entry.reason}</p>)}
      </section>}
      {!positive && <p className={css.notice}>{t('reviewException')}</p>}
      <label className={boardCss.operationField}>{t('reviewReason')}
        <textarea rows={3} maxLength={4_000} value={reason} disabled={blocked}
          onChange={(event) => { setReason(event.currentTarget.value) }} />
      </label>
      {(failure || disabled) && <p className={css.notice} role="alert">{failure ?? t('reviewStale')}</p>}
      <div className={boardCss.reviewActions}>
        <Button variant="outline" disabled={blocked || !reason.trim()} onClick={() => { decide('request-info') }}>{t('reviewRequestInfo')}</Button>
        <Button variant="outline" disabled={blocked || !reason.trim()} onClick={() => { decide('return') }}>{t('back')}</Button>
        <Button variant={positive ? 'primary' : 'outline'} disabled={blocked || !bodies || (!positive && !reason.trim())}
          onClick={() => { decide(positive ? 'approve' : 'waive') }}>{t(positive ? 'confirm' : 'reviewWaive')}</Button>
      </div>
    </div>
  </Modal>
}
