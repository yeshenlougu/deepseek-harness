/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** The MCP servers panel: the profile's mounted servers, their source, and their live connection state. */

import { useMemo, useState, type ReactNode } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots/client'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import type { McpServerActionId } from '@deepseek-ai/dsh-mcp-manager/types'
import type { CapabilityTranslate } from '../locales.ts'
import { Banner, EmptyState, ErrorState, PanelFrame, SkeletonList } from '../shared/panel.tsx'
import { createMcpStore, type McpPanelState } from './store.ts'
import { ServerRow } from './server-row.tsx'
import { McpSettingsDialog } from './settings-dialog.tsx'
import type { McpEditRequest, McpSettingsOperations, McpSettingsRead } from './settings.ts'
import css from './page.module.css'

/** Rows above this count get a search box. */
const SEARCH_THRESHOLD = 10

/** Host calls the page may make; the component never touches ctx. */
export interface McpPanelFace {
  /** Configuration actions, when the Settings Remote is mounted. */
  readonly settings?: McpSettingsOperations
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
export function McpPage(props: McpPanelProps): ReactNode {
  const mayRestart = props.useRemoteAccess('mcpManager/restart')
  const mayProbe = props.useRemoteAccess('mcpManager/probe')
  const mayReadSettings = props.useRemoteAccess('settings/describe')
  const mayWriteSettings = props.useRemoteAccess('settings/mutate')
  const settings = mayReadSettings && mayWriteSettings ? props.settings : undefined
  return (
    <McpInventoryPage key={String(settings !== undefined)} {...props} settings={settings} mayRestart={mayRestart} mayProbe={mayProbe} />
  )
}

function McpInventoryPage({ t, useStore, actions, refresh, restart, probe, settings,
  mayRestart, mayProbe }: Omit<McpPanelProps, 'settings'> & {
    settings: McpSettingsOperations | undefined
    mayRestart: boolean
    mayProbe: boolean
  }): ReactNode {
  const state = useStore(snapshot => snapshot)
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState<{ request: McpEditRequest; result?: McpSettingsRead }>()
  const [saved, setSaved] = useState(false)
  const readOnly = !mayRestart && !mayProbe && settings === undefined
  const open = (request: McpEditRequest): void => {
    if (settings === undefined) return
    setSaved(false)
    setDialog({ request })
    void settings.readSettings().then((result) => {
      setDialog(current => current?.request === request ? { request, result } : current)
    })
  }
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
      toolbar={settings !== undefined && state.phase === 'ready'
        ? <Button variant="primary" size="sm" onClick={() => { open({ kind: 'add' }) }}>{t('mcpAdd')}</Button>
        : undefined}
    >
      {readOnly ? <Banner tone="info">{t('readOnly')}</Banner> : null}
      {state.degraded === 'loader-unavailable' ? <Banner tone="warning">{t('degradedLoader')}</Banner> : null}
      {state.streamFailed ? <Banner tone="warning">{t('streamFailed')}</Banner> : null}
      {notice === undefined ? null : <Banner tone="info">{notice}</Banner>}
      {saved ? <Banner tone="info">{t('mcpSaved')}</Banner> : null}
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
                    mayRestart={mayRestart}
                    mayProbe={mayProbe}
                    onManage={settings !== undefined && entry.source === 'settings'
                      ? (kind) => { open({ kind, name: entry.serverName }) }
                      : undefined}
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
      {dialog === undefined || settings === undefined ? null : (
        <McpSettingsDialog
          t={t}
          request={dialog.request}
          result={dialog.result}
          knownNames={state.entries.map(entry => entry.serverName)}
          close={() => { setDialog(current => current?.request === dialog.request ? undefined : current) }}
          committed={() => {
            setSaved(true)
            if (dialog.request.kind === 'add') setQuery('')
            setDialog(current => current?.request === dialog.request ? undefined : current)
          }}
          writeSettings={settings.writeSettings}
        />
      )}
    </PanelFrame>
  )
}
