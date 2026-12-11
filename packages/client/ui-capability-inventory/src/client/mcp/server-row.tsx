/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** One MCP inventory row: status, redacted endpoint, source, and the inline detail accordion. */

import { useId, type ReactNode } from 'react'
import {
  Button, IconChevronDownOutlineRegular, StateDot, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { McpServerActionId, McpServerEntry } from '@deepseek-ai/dsh-mcp-manager/types'
import type { CapabilityTranslate } from '../locales.ts'
import { endpointText, sourceLabel, statusDot, statusLabel } from './presentation.ts'
import css from './page.module.css'

/** Props one row receives from the page. */
export interface ServerRowProps {
  /** The inventory row. */
  readonly entry: McpServerEntry
  /** Whether the detail accordion is open. */
  readonly expanded: boolean
  /** Whether an action on this row is in flight. */
  readonly busy: boolean
  /** The peer may restart this server. */
  readonly mayRestart: boolean
  /** The peer may test this server. */
  readonly mayProbe: boolean
  /** Translate seat of this package's namespace. */
  readonly t: CapabilityTranslate
  /** Toggle the detail accordion. */
  readonly onToggle: () => void
  /**
   * Invoke one row action.
   * @param id - the action the Host published for this row.
   */
  readonly onAction: (id: McpServerActionId) => void
  /** Configuration actions appear only for settings-owned servers. */
  readonly onManage?: ((kind: 'edit' | 'toggle' | 'remove') => void) | undefined
}

/** One labeled field in the detail body. */
function Field({ label, children }: { readonly label: string; readonly children: ReactNode }): ReactNode {
  return (
    <div className={css.field}>
      <dt className={css.fieldLabel}>{label}</dt>
      <dd className={css.fieldValue}>{children}</dd>
    </div>
  )
}

/**
 * Render one MCP server row.
 * @param props - the row data and its callbacks.
 * @returns the row element.
 */
export function ServerRow({ entry, expanded, busy, mayRestart, mayProbe, t, onToggle, onAction, onManage }: ServerRowProps): ReactNode {
  const detailId = useId()
  const status = entry.status === 'connected'
    ? t('connectedSummary', { count: entry.toolCount ?? 0 })
    : t(statusLabel(entry.status))
  const endpoint = endpointText(entry)
  return (
    <li className={css.row} data-source={entry.source} data-disabled={!entry.enabled ? '' : undefined}>
      <div className={css.rowHead}>
        <span className={css.dot}><StateDot state={statusDot(entry.status)} /></span>
        <button
          type="button"
          className={css.rowToggle}
          aria-expanded={expanded}
          aria-controls={detailId}
          onClick={onToggle}
        >
          <span className={css.rowTitle}>
            <span className={css.name}>{entry.serverName}</span>
            <span className={css.statusText} aria-live="polite">{status}</span>
          </span>
          <span className={css.rowMeta}>
            <Tag tone="neutral">{entry.transport}</Tag>
            {endpoint === undefined ? null : <span className={css.endpoint}>{endpoint}</span>}
            <Tag tone="quiet">{t(sourceLabel(entry.source))}</Tag>
          </span>
          <span className={css.chevron} data-open={expanded ? '' : undefined} aria-hidden="true">
            <IconChevronDownOutlineRegular size={14} />
          </span>
        </button>
      </div>
      {expanded
        ? (
          <div id={detailId} className={css.detail} role="region">
            <dl className={css.fields}>
              {entry.entryId === null ? null : <Field label={t('entry')}>{entry.entryId}</Field>}
              <Field label={t('transport')}>
                {[
                  entry.transport,
                  endpoint,
                  entry.endpoint.argCount === undefined ? undefined : t('argCount', { count: entry.endpoint.argCount }),
                ].filter((part): part is string => part !== undefined).join(' · ')}
              </Field>
              {entry.fiberPhase === null ? null : <Field label={t('pluginState')}>{entry.fiberPhase}</Field>}
              <Field label={t('headers')}>
                {entry.headerKeys.length === 0
                  ? t('noHeaders')
                  : <span className={css.chips}>{entry.headerKeys.map(key => <Tag key={key} tone="outline">{key}</Tag>)}</span>}
              </Field>
            </dl>
            <div className={css.actions}>
              {entry.actions.map((action) => {
                const label = action.id === 'restart' ? t('actionRestart') : t('actionProbe')
                const disabled = !(action.id === 'restart' ? mayRestart : mayProbe) || !action.enabled || busy
                const reason = !action.enabled && action.disabledReason === 'unmanaged' ? t('reasonUnmanaged') : undefined
                return (
                  <span key={action.id} title={reason}>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={disabled}
                      onClick={() => { onAction(action.id) }}
                    >
                      {label}
                    </Button>
                  </span>
                )
              })}
              {onManage === undefined ? null : (
                <>
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => { onManage('edit') }}>{t('mcpEdit')}</Button>
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => { onManage('toggle') }}>
                    {t(entry.enabled ? 'mcpDisable' : 'mcpEnable')}
                  </Button>
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => { onManage('remove') }}>{t('mcpRemove')}</Button>
                </>
              )}
            </div>
          </div>
        )
        : null}
    </li>
  )
}
