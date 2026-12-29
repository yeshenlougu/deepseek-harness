/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Controls bind to a selected role, prompt version or provider. */
/** Profile-owned role settings and provider-advertised model options. */
import { useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ActiveStage, PipelineModelCatalog, PipelineModel, RoleProfile } from '../types.ts'
import { SelectField, selectItem } from './select-field.tsx'
import { latestBindings, PromptSelect } from './prompt-select.tsx'
import { stages, triggers, usePipelineAction } from './view.ts'
import type { Commands, T, View } from './view.ts'
import css from './workflows.module.css'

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

const roles = stages.filter((stage): stage is ActiveStage => stage !== 'done')

/** Edit custom roles or narrow a stage's default permissions and model.
 * @param props - Versioned prompts, saved role profiles and owner commands.
 * @returns The role configuration editor.
 */
export function RoleSettings({ commands, state, t, busy: unavailable }: View) {
  const [id, setId] = useState<string>('analysis')
  const [draft, setDraft] = useState<RoleProfile>()
  const [saved, setSaved] = useState(false)
  const { action, failure, busy, clearFailure } = usePipelineAction(t, { documentChanged: 'roleBindingChanged' })
  const defaults: RoleProfile[] = roles.map(stage => ({ id: stage, stage, name: stage,
    calls: state.roles[stage].calls, deniedTools: [], revision: 0 }))
  const profiles = new Map([...defaults, ...state.roleProfiles ?? []].map(profile => [profile.id, profile]))
  const base = profiles.get(id) ?? defaults[0]
  if (!base) return null
  const value = draft ?? base
  const versions = latestBindings(state.templates)
  const newCalls = (stage: ActiveStage) => {
    const calls = structuredClone(state.roles[stage].calls)
    for (const trigger of triggers) {
      const binding = calls[trigger]
      const latest = versions.find(option => option.template === binding?.template)
      if (latest) calls[trigger] = latest
    }
    return calls
  }
  const change = (fields: Partial<RoleProfile>) => {
    setSaved(false)
    clearFailure()
    setDraft({ ...value, ...fields })
  }
  const disabled = unavailable || busy
  const creating = !id
  return <section className={css.panel} aria-label={t('roleModels')}>
    <header className={css.top}><h3>{t('roleModels')}</h3>
      <Button variant="outline" disabled={disabled || !!draft} onClick={() => {
        setId('')
        change({ id: '', name: '', revision: 0, calls: newCalls(value.stage) })
      }}>{t('roleNewProfile')}</Button>
    </header>
    <p className={css.subtle}>{t('roleSelectionHint')}</p>
    <div className={css.fields}>
      {!creating && <SelectField t={t} label={t('roleProfileSelect')} selectedId={id} disabled={disabled || !!draft}
        items={[...profiles.values()].map(profile => selectItem(profile.id,
          (profile.name === profile.stage ? t(profile.stage) : profile.name) + ' · ' + profile.id))}
        change={(next) => { setId(next); setSaved(false) }} />}
      <label className={css.field}>{t('roleProfileId')}
        <input value={value.id} disabled={!creating || disabled} maxLength={80}
          onChange={(event) => { change({ id: event.currentTarget.value }) }} />
      </label>
      <label className={css.field}>{t('roleProfileName')}
        <input value={value.name} disabled={disabled} maxLength={100}
          onChange={(event) => { change({ name: event.currentTarget.value }) }} />
      </label>
      <SelectField t={t} label={t('flowRole')} selectedId={value.stage} disabled={!creating || disabled}
        items={roles.map(role => selectItem(role, t(role)))}
        change={(stage) => { change({ stage, calls: newCalls(stage) }) }} />
      {triggers.map((trigger) => {
        const binding = value.calls[trigger]
        if (!binding) return null
        return <PromptSelect key={trigger} label={t(trigger)} value={binding} options={versions} disabled={disabled} t={t}
          change={(next) => { change({ calls: { ...value.calls, [trigger]: next } }) }} />
      })}
    </div>
    <ModelPicker commands={commands} t={t} disabled={disabled} value={value.model} change={(model) => { change({ model }) }} />
    <label className={css.field}>{t('roleDeny')}
      <textarea value={value.deniedTools.join('\n')} rows={2} disabled={disabled}
        onChange={(event) => { change({ deniedTools: event.currentTarget.value.split('\n') }) }} />
    </label>
    <div className={css.buttons}>
      <Button variant="primary" disabled={disabled || !draft || !value.id || !value.name.trim()} onClick={() => {
        const settings = { ...value, deniedTools: value.deniedTools.map(name => name.trim()).filter(Boolean) }
        action(() => commands.saveRole(settings), () => { setId(settings.id); setDraft(undefined); setSaved(true) })
      }}>{t('roleModelSave')}</Button>
      {draft && <Button variant="outline" disabled={busy} onClick={() => {
        setDraft(undefined)
        if (!id) setId('analysis')
      }}>{t('roleDiscardDraft')}</Button>}
      {saved && <span role="status">{t('roleSaved')}</span>}
      {failure && <p role="alert" className={css.error}>{failure}</p>}
    </div>
  </section>
}
