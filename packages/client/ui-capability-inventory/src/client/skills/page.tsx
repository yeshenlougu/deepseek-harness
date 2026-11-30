/** The skills panel: the current preset and workspace scope, grouped layers, and search. */

import { useMemo, useState, type ReactNode } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { Banner, EmptyState, ErrorState, PanelFrame, SkeletonList } from '../shared/panel.tsx'
import { SkillRow } from './skill-row.tsx'
import { foldHome, layerLabel } from './presentation.ts'
import { createSkillsStore } from './store.ts'
import css from './page.module.css'

/** Host calls the page may make; the component never touches ctx. */
export interface SkillsPanelFace {
  /** Re-read the current scope. */
  readonly refresh: () => void
  /**
   * Switch the preset and re-read.
   * @param presetId - chosen preset, or undefined for the Host default.
   */
  readonly selectPreset: (presetId: string | undefined) => void
  /** Open the Host directory picker and re-read the chosen workspace. */
  readonly pickDirectory: () => void
  /**
   * Copy one instruction-file path.
   * @param path - the absolute path.
   */
  readonly copyPath: (path: string) => void
  /** Host home directory for display folding, absent before the first ready frame. */
  readonly home: string | undefined
}

/** Full component props assembled by the main slot renderer. */
export type SkillsPanelProps =
  PropsRuntime<'main'>
  & PropsLocale<'capabilityInventory'>
  & InjectFace<SkillsPanelFace>
  & PropsStore<ReturnType<typeof createSkillsStore>>

/**
 * Render the skills panel.
 * @param props - the store share, locale seat, and Host callbacks.
 * @returns the panel element.
 */
export function SkillsPage({
  t, useStore, actions, useRemoteAccess, refresh, selectPreset, pickDirectory, copyPath, home,
}: SkillsPanelProps): ReactNode {
  const state = useStore(snapshot => snapshot)
  const [copied, setCopied] = useState<string | undefined>(undefined)
  // The directory picker is owner-only, so a viewer can read but not choose a scope.
  const readOnly = !useRemoteAccess('directoryPicker/pick')
  const index = useMemo(() => new TextSearchIndex(state.entries, entry => ({
    fuzzy: [entry.name],
    substring: [entry.description, entry.whenToUse ?? ''],
  })), [state.entries])
  const visible = new Set(index.search(state.query).map(entry => entry.name))
  const modelCount = state.entries.filter(entry => entry.modelInvocable).length
  const defaultPreset = state.presets.find(preset => preset.isDefault)
  const presetValue = state.scope.presetId ?? defaultPreset?.id ?? state.presetId ?? ''
  const workspaceText = state.cwd ?? state.scope.cwd
  return (
    <PanelFrame
      title={t('panelSkills')}
      intro={t('skillsIntro')}
      count={t('skillsCount', { total: state.entries.length, model: modelCount })}
      refreshLabel={t('refreshAria')}
      onRefresh={refresh}
      refreshDisabled={state.phase === 'loading'}
      toolbar={(
        <>
          <label className={css.scopeControl}>
            <span className={css.scopeLabel}>{t('preset')}</span>
            <select
              className={css.presetSelect}
              aria-label={t('preset')}
              value={presetValue}
              disabled={readOnly}
              onChange={(event) => { selectPreset(event.target.value === '' ? undefined : event.target.value) }}
            >
              <option value="">{t('defaultPreset')}</option>
              {state.presets.map(preset => (
                <option key={preset.id} value={preset.id}>{preset.name ?? preset.id}</option>
              ))}
              {state.presets.length === 0 && presetValue !== ''
                ? <option value={presetValue}>{presetValue}</option>
                : null}
            </select>
          </label>
          <label className={css.scopeControl}>
            <span className={css.scopeLabel}>{t('workspace')}</span>
            <Button
              variant="outline"
              size="sm"
              disabled={readOnly}
              title={workspaceText ?? undefined}
              onClick={pickDirectory}
            >
              {workspaceText === undefined ? t('chooseWorkspace') : foldHome(workspaceText, home)}
            </Button>
          </label>
        </>
      )}
    >
      {readOnly ? <Banner tone="info">{t('readOnly')}</Banner> : null}
      {state.broken === undefined ? null : <Banner tone="warning">{t('brokenPreset', { reason: state.broken })}</Banner>}
      <Input
        type="search"
        placeholder={t('searchSkills')}
        aria-label={t('searchSkills')}
        value={state.query}
        onChange={(event) => { actions.setQuery(event.target.value) }}
      />
      {state.phase === 'loading'
        ? <SkeletonList count={3} />
        : state.phase === 'error'
          ? <ErrorState title={t('errorSkills')} reason={state.error ?? ''} retryLabel={t('retry')} onRetry={refresh} />
          : state.cwd === null
            ? (
              <EmptyState
                title={t('emptySkillsCwd')}
                hint={t('emptySkillsHint')}
                action={readOnly ? undefined : <Button variant="outline" size="sm" onClick={pickDirectory}>{t('chooseWorkspace')}</Button>}
              />
            )
            : state.entries.length === 0
              ? <EmptyState title={t('emptySkills')} hint={t('emptySkillsHint')} />
              : (
                <div className={css.groups}>
                  {state.groups.map((group) => {
                    const entries = group.entries.filter(entry => visible.has(entry.name))
                    if (entries.length === 0) return null
                    return (
                      <section key={group.layer} className={css.group} aria-label={t(layerLabel(group.layer))}>
                        <h2 className={css.groupTitle}>
                          {t(layerLabel(group.layer))}
                          <span className={css.groupCount}>{entries.length}</span>
                        </h2>
                        <ul className={css.rows}>
                          {entries.map(entry => (
                            <SkillRow
                              key={entry.name}
                              entry={entry}
                              expanded={state.expanded.includes(entry.name)}
                              readOnly={readOnly}
                              home={home}
                              copied={copied === entry.name}
                              t={t}
                              onToggle={() => { actions.toggleExpanded(entry.name) }}
                              onCopy={(path) => {
                                copyPath(path)
                                setCopied(entry.name)
                              }}
                            />
                          ))}
                        </ul>
                      </section>
                    )
                  })}
                </div>
              )}
    </PanelFrame>
  )
}
