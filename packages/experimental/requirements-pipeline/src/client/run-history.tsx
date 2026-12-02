/** Run records shared by requirement details and the dashboard. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Run } from '../types.ts'
import { usePipelineAction } from './view.ts'
import type { T } from './view.ts'
import css from './page.module.css'

/** Render the newest calls first, keeping the recorded input and output available.
 * @param props - run records, current locale, session navigation, and the optional retry action.
 * @returns the run list or a localized empty state.
 */
export function RunHistory({ runs, t, openSession, retryEnabled, onRetry }: {
  runs: readonly Run[]
  t: T
  openSession: (sessionId: string) => Promise<void>
  retryEnabled?: (run: Run) => boolean
  onRetry?: (run: Run) => void
}) {
  const { navigate, busy, failure } = usePipelineAction(t)
  if (!runs.length) return <p className={css.meta}>{t('noRuns')}</p>
  return <div className={css.stack}>
    {failure && <p className={css.notice} role="alert">{failure}</p>}
    {runs.slice().reverse().map(run => <details key={run.id} className={css.historyItem}>
      <summary>{t(run.stage)} · {t(run.trigger)} · {t(run.status === 'failed' ? 'runFailed' : run.status)} · {new Date(run.started).toLocaleString()}</summary>
      <div className={css.historyBody}>
        <p className={css.meta}><code>{t('templateVersion', { template: run.template, version: run.version })}</code></p>
        {run.retryOf && <p className={css.meta}>{t('retry')} · <code>{run.retryOf}</code></p>}
        {run.input && <p className={css.description}>{run.input}</p>}
        {run.result && <pre className={css.output}>{run.result}</pre>}
        <div className={css.actionRow}>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => {
            navigate(() => openSession(run.sessionId))
          }}>{t('openConversation')}</Button>
          {onRetry && retryEnabled?.(run) && <Button variant="outline" size="sm" onClick={() => { onRetry(run) }}>{t('retry')}</Button>}
        </div>
      </div>
    </details>)}</div>
}
