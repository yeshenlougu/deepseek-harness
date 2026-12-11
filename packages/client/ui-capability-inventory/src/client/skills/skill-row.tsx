/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** One skill row: name, invocation policy, layer, description, and the expanded path and guidance. */

import { useId, type ReactNode } from 'react'
import {
  Button, IconChevronDownOutlineRegular, IconCopyOutlineRegular, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SkillInventoryEntry } from '@deepseek-ai/dsh-api-session-controller/types'
import type { CapabilityTranslate } from '../locales.ts'
import { foldHome, layerLabel, invocationPolicyKey } from './presentation.ts'
import css from './page.module.css'

/** Props one skill row receives from the page. */
export interface SkillRowProps {
  /** The skill row. */
  readonly entry: SkillInventoryEntry
  /** Whether the detail accordion is open. */
  readonly expanded: boolean
  /** Whether a shared viewer hides the absolute path and its copy control. */
  readonly readOnly: boolean
  /** Host home directory used to fold the displayed path. */
  readonly home: string | undefined
  /** Whether this row's path was just copied. */
  readonly copied: boolean
  /** Translate seat of this package's namespace. */
  readonly t: CapabilityTranslate
  /** Toggle the detail accordion. */
  readonly onToggle: () => void
  /**
   * Copy one path.
   * @param path - the absolute instruction-file path.
   */
  readonly onCopy: (path: string) => void
  /** Available mutations for this owner skill. */
  readonly mayEdit?: boolean
  readonly mayRemove?: boolean
  readonly onManage?: (operation: 'edit' | 'remove') => void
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
 * Render one skill row.
 * @param props - the row data and its callbacks.
 * @returns the row element.
 */
export function SkillRow({
  entry, expanded, readOnly, home, copied, t, onToggle, onCopy, onManage, mayEdit, mayRemove,
}: SkillRowProps): ReactNode {
  const detailId = useId()
  const path = entry.path
  return (
    <li className={css.row} data-layer={entry.layer}>
      <button
        type="button"
        className={css.rowToggle}
        aria-expanded={expanded}
        aria-controls={detailId}
        onClick={onToggle}
      >
        <span className={css.rowTitle}>
          <span className={css.skillName}>{entry.name}</span>
          <Tag tone="info">{t(invocationPolicyKey(entry))}</Tag>
          <Tag tone="neutral">{t(layerLabel(entry.layer))}</Tag>
        </span>
        <span className={css.description}>{entry.description}</span>
        <span className={css.chevron} data-open={expanded ? '' : undefined} aria-hidden="true">
          <IconChevronDownOutlineRegular size={14} />
        </span>
      </button>
      {expanded
        ? (
          <div id={detailId} className={css.detail} role="region">
            <dl className={css.fields}>
              <Field label={t('description')}>{entry.description}</Field>
              {entry.whenToUse === undefined ? null : <Field label={t('whenToUse')}>{entry.whenToUse}</Field>}
              <Field label={t('provider')}>{entry.provider}</Field>
              {path === undefined ? null : (
                <Field label={t('path')}>
                  <span className={css.pathRow}>
                    <code className={css.path}>{foldHome(path, home)}</code>
                    {readOnly
                      ? null
                      : (
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<IconCopyOutlineRegular size={14} />}
                          onClick={() => { onCopy(path) }}
                        >
                          {copied ? t('copied') : t('copyPath')}
                        </Button>
                      )}
                  </span>
                </Field>
              )}
            </dl>
            {onManage !== undefined && (mayEdit || mayRemove) ? (
              <div className={css.managementActions}>
                {mayEdit ? <Button variant="outline" size="sm" onClick={() => { onManage('edit') }}>{t('skillEdit')}</Button> : null}
                {mayRemove ? <Button variant="outline" size="sm" onClick={() => { onManage('remove') }}>{t('skillRemove')}</Button> : null}
              </div>
            ) : null}
            {readOnly ? <p className={css.pathNote}>{t('pathHidden')}</p> : null}
          </div>
        )
        : null}
    </li>
  )
}
