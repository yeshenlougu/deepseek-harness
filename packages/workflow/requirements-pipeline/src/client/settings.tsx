/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** Profile defaults, run limits, and workflow diagram in the pipeline's Settings tab. */
import { useId, useState } from 'react'
import { Button, IconPlusOutlineRegular, Input, Switch, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  defaultPipelineConcurrency, defaultPipelineDefaults, isValidPipelineConcurrency, maxPipelineConcurrency,
} from '../milestones.ts'
import type { PipelineConcurrency, PipelineDefaults } from '../types.ts'
import { initialWorkflowDiagram } from '../workflow-diagram.ts'
import { SettingsWorkflow } from './settings-workflow.tsx'
import { usePipelineAction } from './view.ts'
import type { T, View } from './view.ts'
import css from './settings.module.css'

const roleFields = ['analysis', 'design', 'development', 'rework', 'audit'] as const
const quotaFields = ['global', ...roleFields] as const
const adjustableRoles = ['analysis', 'design', 'audit'] as const
const designModes = ['interactive', 'automatic'] as const
const quotaLabels = {
  global: 'settingsGlobalLimit', analysis: 'settingsAnalystLimit', design: 'settingsDesignerLimit',
  development: 'settingsDeveloperLimit', rework: 'settingsReworkLimit', audit: 'settingsAuditorLimit',
} as const
const balancedExtra = defaultPipelineConcurrency.global - roleFields.length
const balanced = { ...defaultPipelineConcurrency }
for (const [index, role] of adjustableRoles.entries()) {
  balanced[role] = 1 + Math.floor(balancedExtra / adjustableRoles.length) + Number(index < balancedExtra % adjustableRoles.length)
}

type QuotaField = typeof quotaFields[number]
type FormProps = {
  state: Pick<View['state'], 'defaults' | 'concurrency'>
  t: T
  commands: Pick<View['commands'], 'setDefaults' | 'setConcurrency'>
  readOnly: boolean
}
type SettingsProps = FormProps & {
  state: Pick<View['state'], 'workflowDiagram'>
  commands: Pick<View['commands'], 'setWorkflowDiagram'>
  active: boolean
}

function DefaultsCard({ state, t, commands, readOnly }: FormProps) {
  const id = useId()
  const { action, busy, failure, clearFailure } = usePipelineAction(t)
  const committed = state.defaults ?? defaultPipelineDefaults
  const [draft, setDraft] = useState<Partial<PipelineDefaults>>({})
  const value = { ...committed, ...draft }
  const dirty = value.analysis !== committed.analysis || value.audit !== committed.audit || value.design !== committed.design
  const [saved, setSaved] = useState(false)
  const disabled = busy || readOnly
  const update = (patch: Partial<PipelineDefaults>) => {
    clearFailure()
    setSaved(false)
    setDraft(current => ({ ...current, ...patch }))
  }
  return <form className={css.card} aria-labelledby={id} aria-describedby={`${id}-help`} aria-busy={busy} onSubmit={(event) => {
    event.preventDefault()
    if (disabled || !dirty) return
    action(() => commands.setDefaults(value), () => { setDraft({}); setSaved(true) })
  }}>
    <header className={css.cardHeader}><h3 id={id}>{t('settingsDefaults')}</h3></header>
    <div className={css.cardBody}>
      <p className={css.status} id={`${id}-help`}>{t('settingsDefaultsHelp')}</p>
      <div className={css.field}>
        <span>{t('settingsDefaultAnalysis')}</span>
        <Switch label={t('settingsDefaultAnalysis')} checked={value.analysis} disabled={disabled}
          onChange={(analysis) => { update({ analysis }) }} />
      </div>
      <div className={css.designField} role="radiogroup" aria-labelledby={`${id}-design`}>
        <span id={`${id}-design`}>{t('settingsDefaultDesign')}</span>
        <div className={css.options}>
          {designModes.map(mode => <label key={mode}>
            <input name={`${id}-mode`} type="radio" value={mode} checked={value.design === mode} disabled={disabled}
              onChange={() => { update({ design: mode }) }} />
            {t(mode === 'interactive' ? 'settingsInteractiveDesign' : 'settingsAutomaticDesign')}
          </label>)}
        </div>
      </div>
      <div className={css.field}>
        <span>{t('settingsDefaultAudit')}</span>
        <Switch label={t('settingsDefaultAudit')} checked={value.audit} disabled={disabled} onChange={(audit) => { update({ audit }) }} />
      </div>
      <div className={css.actions}>
        {failure && <p className={css.error} role="alert">{failure}</p>}
        {!failure && <p className={css.status} role="status">
          {saved ? t('settingsDefaultsSaved') : null}
          {!saved && dirty && !busy && t('settingsUnsaved')}
        </p>}
        <Button type="submit" variant="primary" disabled={disabled || !dirty}>{t(busy ? 'settingsSaving' : 'settingsSaveDefaults')}</Button>
      </div>
    </div>
  </form>
}

function LimitStepper({ id, label, name, value, disabled, invalid, describedBy, t, onChange }: {
  id: string
  label: string
  name: QuotaField
  value: string
  disabled: boolean
  invalid: boolean
  describedBy: string | undefined
  t: T
  onChange: (value: string) => void
}) {
  const amount = value === '' ? undefined : Number(value)
  const step = (direction: -1 | 1) => {
    const decrement = direction === -1
    const actionLabel = t(decrement ? 'settingsDecreaseLimit' : 'settingsIncreaseLimit', { role: label })
    const locked = disabled || (amount !== undefined && (decrement ? amount <= 1 : amount >= maxPipelineConcurrency))
    return <Tooltip label={actionLabel} side="top" disabled={locked}>
      <Button className={css.step} size="sm" disabled={locked} aria-label={actionLabel} onClick={() => {
        const round = decrement ? Math.ceil : Math.floor
        const next = amount === undefined ? 1 : round(amount) + direction
        onChange(String(Math.min(maxPipelineConcurrency, Math.max(1, next))))
      }}>
        {decrement ? <span className={css.minus} aria-hidden="true" /> : <IconPlusOutlineRegular size={14} />}
      </Button>
    </Tooltip>
  }
  return <div className={css.stepper}>
    {step(-1)}
    <Input className={css.quota ?? ''} id={id} name={name} type="number" inputMode="numeric" step={1} min={1}
      max={maxPipelineConcurrency} required value={value} disabled={disabled} aria-invalid={invalid} aria-describedby={describedBy}
      onChange={(event) => { onChange(event.currentTarget.value) }} />
    {step(1)}
  </div>
}

function ConcurrencyCard({ state, t, commands, readOnly }: FormProps) {
  const id = useId()
  const { action, busy, failure, clearFailure } = usePipelineAction(t)
  const committed = state.concurrency ?? defaultPipelineConcurrency
  const [draft, setDraft] = useState<Partial<Record<QuotaField, string>>>({})
  const [saved, setSaved] = useState(false)
  const disabled = busy || readOnly
  const current = (key: QuotaField) => draft[key] ?? String(committed[key])
  const value = {
    global: Number(current('global')), analysis: Number(current('analysis')), design: Number(current('design')),
    development: Number(current('development')), rework: Number(current('rework')), audit: Number(current('audit')),
  }
  const dirty = quotaFields.some(key => current(key) !== String(committed[key]))
  const sum = roleFields.reduce((total, key) => total + value[key], 0)
  const inRange = (key: QuotaField) => Number.isInteger(value[key]) && value[key] >= 1 && value[key] <= maxPipelineConcurrency
  const badField = quotaFields.find(key => !inRange(key))
  const exceed = badField === undefined && sum > value.global
  const valid = isValidPipelineConcurrency(value)
  const edit = (changes: Partial<Record<QuotaField, string>>) => {
    setDraft(changes)
    clearFailure()
    setSaved(false)
  }
  const preset = (limits: PipelineConcurrency) => {
    edit({ global: String(limits.global), analysis: String(limits.analysis), design: String(limits.design), audit: String(limits.audit),
      development: String(limits.development), rework: String(limits.rework) })
  }
  return <form className={css.card} aria-labelledby={id} aria-describedby={`${id}-help`} aria-busy={busy} noValidate onSubmit={(event) => {
    event.preventDefault()
    if (disabled || !dirty || !valid) return
    action(() => commands.setConcurrency(value), () => { setDraft({}); setSaved(true) })
  }}>
    <header className={css.cardHeader}><h3 id={id}>{t('settingsConcurrency')}</h3></header>
    <div className={css.cardBody}>
      <p className={css.status} id={`${id}-help`}>{t('settingsConcurrencyHelp')}</p>
      <div className={css.field}>
        <span>{t('settingsWorktrees')}</span>
        <Switch label={t('settingsWorktrees')} checked={false} disabled describedBy={`${id}-worktrees`} onChange={() => {}} />
      </div>
      <p className={css.status} id={`${id}-worktrees`}>{t('settingsWorktreesUnavailable')}</p>
      <div className={css.quotaRows}>
        {quotaFields.map((key) => {
          const invalid = !inRange(key) || (key === 'global' && exceed)
          const label = t(quotaLabels[key])
          return <div className={css.field} key={key}>
            <label htmlFor={`${id}-${key}`}>{label}</label>
            <LimitStepper id={`${id}-${key}`} label={label} name={key} value={current(key)}
              disabled={disabled} invalid={invalid} t={t}
              describedBy={invalid ? `${id}-validation` : undefined}
              onChange={(next) => { edit({ ...draft, [key]: next }) }} />
          </div>
        })}
      </div>
      <p id={`${id}-validation`} className={css.error} aria-live="polite">
        {badField && t('settingsQuotaInteger', { max: maxPipelineConcurrency })}
        {!badField && exceed && t('settingsQuotaExceeded')}
      </p>
      <footer className={css.quotaFooter}>
        <div className={css.actions}>
          <output className={exceed ? css.error : css.status} aria-live="off">
            {badField ? t('settingsQuotaPending') : t('settingsQuotaTotal', { sum, global: value.global })}
          </output>
          <div className={css.buttons}>
            <Button variant="outline" disabled={disabled} onClick={() => { preset(defaultPipelineConcurrency) }}>{t('settingsConservative')}</Button>
            <Button variant="outline" disabled={disabled} onClick={() => { preset(balanced) }}>{t('settingsBalanced')}</Button>
            <Button type="submit" variant="primary" disabled={disabled || !dirty || !valid}>{t(busy ? 'settingsSaving' : 'settingsSaveConcurrency')}</Button>
          </div>
        </div>
        {failure && <p className={css.error} role="alert">{failure}</p>}
        {!failure && <p className={css.status} role="status">
          {saved ? t('settingsConcurrencySaved') : null}
          {!saved && dirty && !busy && t('settingsUnsaved')}
        </p>}
      </footer>
    </div>
  </form>
}

/** Edit the workflow diagram, profile defaults, and run limits independently.
 * @param props - committed settings, localized labels, Remote commands, and Settings visibility and freshness.
 * @returns Settings tab content, retaining unsaved fields on Remote failures.
 */
export function Settings(props: SettingsProps) {
  const [starterDiagram] = useState(initialWorkflowDiagram)
  const [expanded, setExpanded] = useState(false)
  return <div className={css.settings} data-expanded={expanded || undefined}>
    <h2 className={css.title} hidden={expanded}>{props.t('settingsTitle')}</h2>
    <div className={css.layout}>
      <SettingsWorkflow diagram={props.state.workflowDiagram ?? starterDiagram} t={props.t} readOnly={props.readOnly}
        save={props.commands.setWorkflowDiagram} expanded={expanded} onExpandedChange={setExpanded} active={props.active} />
      <div className={css.forms} hidden={expanded}>
        <DefaultsCard {...props} />
        <ConcurrencyCard {...props} />
      </div>
    </div>
  </div>
}
