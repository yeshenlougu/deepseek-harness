/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Controls bind to a selected role, prompt version or provider. */
/** Profile-owned role settings and provider-advertised model options. */
import { useEffect, useId, useRef, useState } from 'react'
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ActiveStage, Binding, PipelineModelCatalog, PipelineModel, RoleProfile, Trigger } from '../types.ts'
import { SelectField, selectItem } from './select-field.tsx'
import { latestBindings, PromptSelect, templateName, updatePromptChoice } from './prompt-select.tsx'
import { stages, triggers, usePipelineAction } from './view.ts'
import type { Commands, T, View } from './view.ts'
import css from './workflows.module.css'
import styles from './roles.module.css'

function modelKey(model: PipelineModel): string {
  return JSON.stringify([model.provider, model.model])
}

/** Discover providers on request and retain a saved unavailable selection for repair.
 * @param props - Optional override, inherited selection label and owner commands.
 * @returns A provider/model selector and its supported reasoning efforts.
 */
export function ModelPicker({ commands, t, value, change, node = false, disabled }: {
  commands: Pick<Commands, 'modelCatalog'>
  t: T
  value: PipelineModel | undefined
  change: (value: PipelineModel | undefined) => void
  node?: boolean
  disabled: boolean
}) {
  const [catalog, setCatalog] = useState<PipelineModelCatalog>()
  const { action, busy, failure } = usePipelineAction(t)
  const request = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => { request.current?.abort() }, [])
  const options = catalog?.options ?? []
  const active = options.find(option => option.provider === value?.provider && option.model === value.model)
  const efforts = active?.efforts ?? []
  const inherited = t(node ? 'roleModelInherited' : 'roleModelDefault') + (!node && catalog ? ' · ' + catalog.current.model : '')
  const models = options.map(entry => ({
    id: modelKey(entry), label: entry.provider + ' / ' + entry.name + ' · ' + entry.model,
    value: { provider: entry.provider, model: entry.model },
  }))
  if (value && !active) models.unshift({ id: modelKey(value), label: value.provider + ' / ' + value.model, value })
  const effortItems = efforts.map(option => selectItem(option.id, option.name))
  if (value?.reasoningEffort && !efforts.some(option => option.id === value.reasoningEffort)) {
    effortItems.unshift(selectItem(value.reasoningEffort, value.reasoningEffort))
  }
  return <div className={css.summary}>
    <div className={css.bar}>
      <SelectField<PipelineModel | undefined> t={t} className={css.field} label={t('roleSelectModel')} selectedId={value ? modelKey(value) : ''}
        disabled={busy || disabled} change={change} items={[{ id: '', label: inherited, value: undefined }, ...models]} />
      <Button variant="outline" disabled={busy || disabled} onClick={() => {
        const controller = new AbortController()
        request.current = controller
        action(() => commands.modelCatalog(controller.signal), setCatalog)
      }}>{t('roleCatalog')}</Button>
    </div>
    {value && effortItems.length > 0 && <SelectField t={t} label={t('roleEffort')} selectedId={value.reasoningEffort ?? ''}
      items={[selectItem('', t('roleEffortDefault')), ...effortItems]} disabled={busy || disabled}
      change={(reasoningEffort) => { change({ ...value, reasoningEffort: reasoningEffort || undefined }) }} />}
    {!!catalog?.unavailable.length && <p className={css.error}>{t('roleCatalogFailure', { providers: catalog.unavailable.join(', ') })}</p>}
    {failure && <p className={css.error} role="alert">{failure}</p>}
  </div>
}

function TriggerBindings({ primary, alternatives, trigger, versions, t, disabled, change }: {
  primary: Binding
  alternatives: Binding[]
  trigger: Trigger
  versions: Binding[]
  t: T
  disabled: boolean
  change: (primary: Binding, alternatives: Binding[]) => void
}) {
  const selected = new Set([primary.template, ...alternatives.map(binding => binding.template)])
  const available = versions.filter(option => !selected.has(option.template))
  const choicesFor = (binding: Binding) => versions.filter(option => option.template === binding.template || !selected.has(option.template))
  const operation = t(trigger)
  return <div className={styles.promptGroup} role="group" aria-label={operation}>
    <div className={styles.primaryBinding}>
      <PromptSelect label={alternatives.length ? t('roleDefaultBinding', { trigger: operation }) : operation}
        value={primary} options={choicesFor(primary)} disabled={disabled} t={t}
        change={(next) => { change(next, alternatives) }} />
      <PromptSelect label={t('roleAddBinding', { trigger: operation })} value={undefined} options={available}
        hideLabel disabled={disabled} t={t} change={(next) => { change(primary, [...alternatives, next]) }} />
    </div>
    {alternatives.map((binding, index) => {
      const label = templateName(t, binding.template)
      const current = versions.some(option => option.template === binding.template && option.version === binding.version)
      return <div className={styles.alternative} key={binding.template}>
        <PromptSelect label={t('roleAlternative', { trigger: operation, number: index + 1 })}
          value={binding} options={choicesFor(binding)} hideLabel disabled={disabled} t={t}
          change={(next) => { change(primary, alternatives.with(index, next)) }} />
        <div className={styles.actions}>
          <Button size="sm" variant="ghost" disabled={disabled || !current}
            aria-label={t('rolePromoteBinding', { trigger: operation, template: label })}
            onClick={() => { change(binding, alternatives.with(index, primary)) }}>{t('roleMakeDefault')}</Button>
          <Button size="sm" variant="ghost" disabled={disabled}
            aria-label={t('roleRemoveBinding', { trigger: operation, template: label })}
            onClick={() => { change(primary, alternatives.toSpliced(index, 1)) }}>{t('roleRemove')}</Button>
        </div>
      </div>
    })}
  </div>
}

const roles = stages.filter((stage): stage is ActiveStage => stage !== 'done')

type RoleEditorProps = Pick<View, 'state' | 'commands' | 't' | 'busy'> & {
  profile: RoleProfile | undefined
  name: string
  close: () => void
  saved: () => void
}

/** Execution roles and prompt templates share the same ID format. */
export const roleIdPattern = /^[a-z][a-z0-9-]{0,79}$/u

/** Edit one execution role and its bindings at the revision opened by the owner.
 * @param props - Selected profile and display name, or an empty name for a new role.
 * @returns A single form for prompts, model selection and tool restrictions.
 */
export function RoleSettingsDialog({ commands, state, t, busy: unavailable, profile, name, close, saved }: RoleEditorProps) {
  const formId = useId()
  const { action, failure, busy, clearFailure } = usePipelineAction(t, {
    documentChanged: 'roleBindingChanged', invalid: 'roleSettingsInvalid',
  })
  const versions = latestBindings(state.templates)
  const newCalls = (stage: ActiveStage) => {
    const calls = { ...state.roles[stage].calls }
    for (const trigger of triggers) {
      const binding = calls[trigger]
      const latest = versions.find(option => option.template === binding?.template)
      if (latest) calls[trigger] = latest
    }
    return calls
  }
  const [draft, setDraft] = useState<RoleProfile>()
  const value: RoleProfile = draft ?? (profile ? { ...profile, name } : {
    id: '', name: '', stage: 'analysis', revision: 0, calls: newCalls('analysis'), deniedTools: [],
  })
  const error = useRef<HTMLParagraphElement>(null)
  useEffect(() => { if (failure) error.current?.focus() }, [failure])
  const change = (fields: Partial<RoleProfile>) => {
    clearFailure()
    setDraft({ ...value, ...fields })
  }
  const setBindings = (trigger: Trigger, primary: Binding, extra: Binding[]) => {
    const alternatives = updatePromptChoice(value.alternatives, trigger, extra.length ? extra : undefined)
    change({ calls: { ...value.calls, [trigger]: primary }, alternatives })
  }
  const disabled = unavailable || busy
  const closeWhenIdle = () => { if (!busy) close() }
  const taken = !profile && (Object.hasOwn(state.roles, value.id) || state.roleProfiles?.some(entry => entry.id === value.id))
  const idError = taken ? 'roleIdInUse' : value.id && !roleIdPattern.test(value.id) ? 'roleIdInvalid' : undefined
  const canSave = !disabled && !!draft && !!value.id && !idError && !!value.name.trim()
  const title = profile ? t('roleBindingTitle', { stage: name }) : t('roleNewProfile')
  return <Modal open onClose={closeWhenIdle} title={title} closeLabel={t('close')} className={styles.profileDialog ?? ''}
    contentClassName={styles.dialogContent ?? ''} footer={<>
      <Button variant="outline" disabled={busy} onClick={closeWhenIdle}>{t('cancel')}</Button>
      <Button type="submit" form={formId} variant="primary" disabled={!canSave}>{t('roleModelSave')}</Button>
    </>}>
    <form id={formId} className={[styles.dialogBody, styles.profileBody].join(' ')} aria-busy={busy} onSubmit={(event) => {
      event.preventDefault()
      if (!canSave) return
      const settings = { ...value, name: profile && value.name === name ? profile.name : value.name.trim(),
        deniedTools: value.deniedTools.map(tool => tool.trim()).filter(Boolean) }
      action(() => commands.saveRole(settings), saved)
    }}>
      <div className={styles.profileFields}>
        <label className={styles.field}>{t('roleProfileId')}
          <Input value={value.id} readOnly={!!profile} disabled={disabled} maxLength={80}
            data-modal-autofocus={!profile || undefined} aria-invalid={!!idError} autoComplete="off" spellCheck={false}
            aria-describedby={idError ? formId + '-id-error' : undefined}
            onChange={(event) => { change({ id: event.currentTarget.value }) }} />
        </label>
        <label className={styles.field}>{t('roleProfileName')}
          <Input value={value.name} disabled={disabled} maxLength={100} data-modal-autofocus={!!profile || undefined}
            onChange={(event) => { change({ name: event.currentTarget.value }) }} />
        </label>
        <SelectField t={t} label={t('flowRole')} selectedId={value.stage} disabled={!!profile || disabled}
          items={roles.map(role => selectItem(role, t(role)))}
          change={(stage) => { change({ stage, calls: newCalls(stage), alternatives: undefined }) }} />
      </div>
      {idError && <p id={formId + '-id-error'} className={styles.error} role="alert">{t(idError)}</p>}
      <div className={styles.bindingFields}>
        {triggers.map((trigger) => {
          const primary = value.calls[trigger]
          return primary && <TriggerBindings key={trigger} t={t} primary={primary} trigger={trigger} versions={versions}
            alternatives={value.alternatives?.[trigger] ?? []} disabled={disabled}
            change={(next, extra) => { setBindings(trigger, next, extra) }} />
        })}
        <p className={styles.meta}>{t('roleBindingHelp')}</p>
      </div>
      <div className={styles.bindingFields}>
        <ModelPicker commands={commands} t={t} disabled={disabled} value={value.model} change={(model) => { change({ model }) }} />
        <p className={styles.meta}>{t('roleSelectionHint')}</p>
      </div>
      <label className={styles.field}>{t('roleDeny')}
        <textarea className={styles.control} value={value.deniedTools.join('\n')} rows={3} disabled={disabled} spellCheck={false}
          onChange={(event) => { change({ deniedTools: event.currentTarget.value.split('\n') }) }} />
      </label>
      {failure && <p ref={error} role="alert" tabIndex={-1} className={styles.error}>{failure}</p>}
    </form>
  </Modal>
}
