/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** Run records shared by requirement details and the dashboard. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Run } from '../types.ts'
import { usePipelineAction } from './view.ts'
import type { T } from './view.ts'
import css from './page.module.css'
import dashboard from './pipeline-page.module.css'

/** Render the newest calls first, keeping the recorded input and output available.
 * @param props - run records, current locale, session navigation, and the optional retry action.
 * @returns the run list or a localized empty state.
 */
export function RunHistory({ runs, t, openSession, canOpenSession, retryEnabled, onRetry, titles }: {
  runs: readonly Run[]
  t: T
  openSession: (sessionId: string) => Promise<void>
  canOpenSession?: (run: Run) => boolean
  retryEnabled?: (run: Run) => boolean
  onRetry?: (run: Run) => void
  titles?: ReadonlyMap<string, string>
}) {
  const { navigate, busy, failure } = usePipelineAction(t)
  if (!runs.length) return <p className={css.meta}>{t('noRuns')}</p>
  return <div className={titles ? dashboard.runList : css.stack}>
    {failure && <p className={css.notice} role="alert">{failure}</p>}
    {runs.slice().reverse().map(run => <details key={run.id} className={titles ? dashboard.runItem : css.historyItem}>
      {titles && <summary className={dashboard.runSummary}>
        <span className={dashboard.runTitle}>{titles.get(run.item) ?? t('historyUnknownTitle', { id: run.item })}
          <span>{t(run.stage)} · {t(run.trigger)}</span>
        </span>
        <span className={dashboard.runStatus} data-status={run.status}>{t(run.status === 'failed' ? 'runFailed' : run.status)}</span>
        <time dateTime={new Date(run.started).toISOString()}>{new Date(run.started).toLocaleString(undefined, {
          month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
        })}</time>
      </summary>}
      {!titles && <summary>{t(run.stage)} · {t(run.trigger)} · {t(run.status === 'failed' ? 'runFailed' : run.status)} · {new Date(run.started).toLocaleString()}</summary>}
      <div className={titles ? dashboard.runBody : css.historyBody}>
        <p className={css.meta}><code>{t('templateVersion', { template: run.template, version: run.version })}</code></p>
        {run.execution && <p className={css.meta}>{t('roleRunProfile', { role: run.execution.role,
          provider: run.execution.model.provider, model: run.execution.model.model, preset: run.execution.preset })}
        {run.execution.model.reasoningEffort && ` · ${run.execution.model.reasoningEffort}`}</p>}
        {run.outcome === 'modelUnavailable' && <p className={css.notice}>{t('pipelineModelUnavailable')}</p>}
        {run.retryOf && <p className={css.meta}>{t('retry')} · <code>{run.retryOf}</code></p>}
        {run.input && <p className={css.description}>{run.input}</p>}
        {run.result && <pre className={css.output}>{run.result}</pre>}
        <div className={css.actionRow}>
          {(canOpenSession?.(run) ?? !run.initialAnalysis) && <Button variant="outline" size="sm" disabled={busy} onClick={() => {
            navigate(() => openSession(run.sessionId))
          }}>{t('openConversation')}</Button>}
          {onRetry && retryEnabled?.(run) && <Button variant="outline" size="sm" onClick={() => { onRetry(run) }}>{t('retry')}</Button>}
        </div>
      </div>
    </details>)}</div>
}
