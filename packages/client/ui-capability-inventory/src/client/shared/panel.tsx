/** List shell pieces shared by the MCP and skill panels: page frame, states, banners, and skeletons. */

import type { ReactNode } from 'react'
import { Button, IconRefreshOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './panel.module.css'

/** Page frame props: the header, the count line, and the scrolling body. */
export interface PanelFrameProps {
  /** Page title and accessible name of the heading. */
  readonly title: string
  /** One-line explanation under the title. */
  readonly intro: string
  /** Count summary under the header; omitted hides the line. */
  readonly count?: string
  /** Accessible name of the refresh control. */
  readonly refreshLabel: string
  /** Refresh handler; omitted hides the control. */
  readonly onRefresh?: () => void
  /** Whether refresh is unavailable, such as while the first read runs. */
  readonly refreshDisabled?: boolean
  /** Controls between the count line and the list, such as the scope selectors. */
  readonly toolbar?: ReactNode
  /** The list region. */
  readonly children: ReactNode
}

/**
 * Render the panel page: a sticky header, the count line, an optional toolbar, and the body.
 * @param props - frame content and the refresh control.
 * @returns the page element.
 */
export function PanelFrame({
  title, intro, count, refreshLabel, onRefresh, refreshDisabled, toolbar, children,
}: PanelFrameProps): ReactNode {
  return (
    <section className={css.page}>
      <header className={css.head}>
        <div className={css.headText}>
          <h1 className={css.title}>{title}</h1>
          <p className={css.intro}>{intro}</p>
        </div>
        {onRefresh === undefined
          ? null
          : (
            <Button
              variant="toolbar"
              size="sm"
              aria-label={refreshLabel}
              title={refreshLabel}
              disabled={refreshDisabled}
              icon={<IconRefreshOutlineRegular size={14} />}
              onClick={onRefresh}
            />
          )}
      </header>
      {count === undefined ? null : <p className={css.count}>{count}</p>}
      {toolbar === undefined ? null : <div className={css.toolbar}>{toolbar}</div>}
      <div className={css.body}>{children}</div>
    </section>
  )
}

/** An informational or warning line above the list. */
export function Banner({ tone, children }: { readonly tone: 'info' | 'warning'; readonly children: ReactNode }): ReactNode {
  return <p className={css.banner} data-tone={tone} role="status">{children}</p>
}

/** The empty state: what the list would hold, why it is empty, and an optional action. */
export function EmptyState({ title, hint, action }: {
  readonly title: string
  readonly hint: string
  readonly action?: ReactNode
}): ReactNode {
  return (
    <div className={css.state}>
      <p className={css.stateTitle}>{title}</p>
      <p className={css.stateHint}>{hint}</p>
      {action === undefined ? null : <div className={css.stateAction}>{action}</div>}
    </div>
  )
}

/** The error state: the failed read, the Host reason, and a retry control. */
export function ErrorState({ title, reason, retryLabel, onRetry }: {
  readonly title: string
  readonly reason: string
  readonly retryLabel: string
  readonly onRetry: () => void
}): ReactNode {
  return (
    <div className={css.state} role="alert">
      <p className={css.stateTitle}>{title}</p>
      <p className={css.stateReason}>{reason}</p>
      <div className={css.stateAction}>
        <Button variant="outline" size="sm" onClick={onRetry}>{retryLabel}</Button>
      </div>
    </div>
  )
}

/**
 * Render placeholder rows while the first read runs.
 * @param props.count - number of placeholder rows.
 * @returns the skeleton list.
 */
export function SkeletonList({ count }: { readonly count: number }): ReactNode {
  return (
    <ul className={css.skeletonList} aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <li key={index} className={css.skeleton}>
          <span className={css.skeletonDot} />
          <span className={css.skeletonLines}>
            <span className={css.skeletonLine} />
            <span className={css.skeletonLineShort} />
          </span>
        </li>
      ))}
    </ul>
  )
}
