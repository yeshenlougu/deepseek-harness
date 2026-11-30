/** The MCP servers panel: the profile's mounted servers, their source, and their live connection state. */

import { useMemo, useState, type ReactNode } from 'react'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { McpServerActionId } from '@deepseek-ai/dsh-mcp-manager/types'
import type { CapabilityTranslate } from '../locales.ts'
import { Banner, EmptyState, ErrorState, PanelFrame, SkeletonList } from '../shared/panel.tsx'
import { createMcpStore, type McpPanelState } from './store.ts'
import { ServerRow } from './server-row.tsx'
import css from './page.module.css'

/** Rows above this count get a search box. */
const SEARCH_THRESHOLD = 10

/** Host calls the page may make; the component never touches ctx. */
export interface McpPanelFace {
  /** Re-read the snapshot. */
  readonly refresh: () => void
  /** Restart one managed server. */
  readonly restart: (serverName: string) => void
  /** Probe one managed server. */
  readonly probe: (serverName: string) => void
}

/** Full component props assembled by the main slot renderer. */
export type McpPanelProps =
  PropsRuntime<'main'>
  & PropsLocale<'capabilityInventory'>
  & InjectFace<McpPanelFace>
  & PropsStore<ReturnType<typeof createMcpStore>>

/** The notice line one completed action leaves. */
function noticeText(state: McpPanelState, t: CapabilityTranslate): string | undefined {
  const notice = state.notice
  if (notice === undefined) return undefined
  if (notice.kind === 'probe-ok') return t('probeOk')
  return t(notice.kind === 'probe-failed' ? 'probeFailed' : 'actionFailed', { reason: notice.detail ?? '' })
}

/**
 * Render the MCP servers panel.
 * @param props - the store share, locale seat, and Host callbacks.
 * @returns the panel element.
 */
export function McpPage({ t, useStore, actions, useRemoteAccess, refresh, restart, probe }: McpPanelProps): ReactNode {
  const state = useStore(snapshot => snapshot)
  const [query, setQuery] = useState('')
  const readOnly = !useRemoteAccess('mcpManager/restart')
  const index = useMemo(() => new TextSearchIndex(state.entries, entry => ({
    fuzzy: [entry.serverName],
    substring: [entry.endpoint.url ?? entry.endpoint.command ?? ''],
  })), [state.entries])
  const shown = index.search(query)
  const connected = state.entries.filter(entry => entry.status === 'connected').length
  const notice = noticeText(state, t)

  return (
    <PanelFrame
      title={t('panelMcp')}
      intro={t('mcpIntro')}
      count={t('mcpCount', { total: state.entries.length, connected })}
      refreshLabel={t('refreshAria')}
      onRefresh={refresh}
      refreshDisabled={state.phase === 'loading'}
    >
      {readOnly ? <Banner tone="info">{t('readOnly')}</Banner> : null}
      {state.degraded === 'loader-unavailable' ? <Banner tone="warning">{t('degradedLoader')}</Banner> : null}
      {state.streamFailed ? <Banner tone="warning">{t('streamFailed')}</Banner> : null}
      {notice === undefined ? null : <Banner tone="info">{notice}</Banner>}
      {state.entries.length > SEARCH_THRESHOLD
        ? (
          <Input
            type="search"
            placeholder={t('searchServers')}
            aria-label={t('searchServers')}
            value={query}
            onChange={(event) => { setQuery(event.target.value) }}
          />
        )
        : null}
      {state.phase === 'loading'
        ? <SkeletonList count={3} />
        : state.phase === 'error'
          ? <ErrorState title={t('errorMcp')} reason={state.error ?? ''} retryLabel={t('retry')} onRetry={refresh} />
          : state.entries.length === 0
            ? <EmptyState title={t('emptyMcp')} hint={t('emptyMcpHint')} />
            : (
              <ul className={css.rows}>
                {shown.map(entry => (
                  <ServerRow
                    key={entry.serverName}
                    entry={entry}
                    expanded={state.expanded.includes(entry.serverName)}
                    busy={state.busy.includes(entry.serverName)}
                    readOnly={readOnly}
                    t={t}
                    onToggle={() => { actions.toggleExpanded(entry.serverName) }}
                    onAction={(id: McpServerActionId) => {
                      if (id === 'restart') restart(entry.serverName)
                      else probe(entry.serverName)
                    }}
                  />
                ))}
              </ul>
            )}
    </PanelFrame>
  )
}
