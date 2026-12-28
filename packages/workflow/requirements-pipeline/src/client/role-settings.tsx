/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Controls bind to a selected role, prompt version or provider. */
/** Profile-owned role settings and provider-advertised model options. */
import { useEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ActiveStage, PipelineModelCatalog, PipelineModel, RoleProfile } from '../types.ts'
import { stages, triggers, usePipelineAction } from './view.ts'
import type { Commands, T, View } from './view.ts'
import css from './workflows.module.css'

/** Discover providers on request and retain a saved unavailable selection for repair.
 * @param props - Optional override, inherited selection label and owner commands.
 * @returns A provider/model selector and its supported reasoning efforts.
 */
export function ModelPicker({ commands, t, value, change, node = false }: {
  commands: Pick<Commands, 'modelCatalog'>
  t: T
  value: PipelineModel | undefined
  change: (value: PipelineModel | undefined) => void
  node?: boolean
}) {
  const [catalog, setCatalog] = useState<PipelineModelCatalog>()
  const { action, busy, failure } = usePipelineAction(t)
  const request = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => { request.current?.abort() }, [])
  const options = catalog?.options ?? []
  const index = options.findIndex(option => option.provider === value?.provider && option.model === value.model)
  const effort = options[index]?.efforts ?? []
  return <div className={css.summary}>
    <div className={css.bar}>
      <label className={css.field}>{t('roleSelectModel')}
        <select value={value ? index : ''} disabled={busy} onChange={(event) => {
          const selected = event.currentTarget.value
          const option = selected ? options[Number(selected)] : undefined
          change(option ? { provider: option.provider, model: option.model } : undefined)
        }}>
          <option value="">{t(node ? 'roleModelInherited' : 'roleModelDefault')}{!node && catalog && ` · ${catalog.current.model}`}</option>
          {value && index < 0 && <option value={-1}>{value.provider} / {value.model}</option>}
          {options.map((entry, i) => <option key={i} value={i}>{entry.provider} / {entry.name} · {entry.model}</option>)}
        </select>
      </label>
      <Button variant="outline" disabled={busy} onClick={() => {
        const controller = new AbortController()
        request.current = controller
        action(() => commands.modelCatalog(controller.signal), setCatalog)
      }}>{t('roleCatalog')}</Button>
    </div>
    {value && (!!effort.length || value.reasoningEffort) && <label className={css.field}>{t('roleEffort')}
      <select value={value.reasoningEffort ?? ''} onChange={(event) => {
        change({ ...value, reasoningEffort: event.currentTarget.value || undefined })
      }}>
        <option value="">{t('roleEffortDefault')}</option>
        {value.reasoningEffort && !effort.some(option => option.id === value.reasoningEffort)
          && <option value={value.reasoningEffort}>{value.reasoningEffort}</option>}
        {effort.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
      </select>
    </label>}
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
  const { action, failure, busy, clearFailure } = usePipelineAction(t)
  const defaults: RoleProfile[] = roles.map(stage => ({ id: stage, stage, name: stage,
    calls: state.roles[stage].calls, deniedTools: [], revision: 0 }))
  const profiles = new Map([...defaults, ...state.roleProfiles ?? []].map(profile => [profile.id, profile]))
  const base = profiles.get(id) ?? defaults[0]
  if (!base) return null
  const value = draft ?? base
  const versions = state.templates.flatMap(template => template.versions.toReversed().map(entry =>
    ({ template: template.id, version: entry.version })))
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
        change({ id: '', name: '', revision: 0 })
      }}>{t('roleNewProfile')}</Button>
    </header>
    <p className={css.subtle}>{t('roleSelectionHint')}</p>
    <div className={css.fields}>
      {!creating && <label className={css.field}>{t('roleProfileSelect')}
        <select value={id} disabled={disabled || !!draft} onChange={(event) => { setId(event.currentTarget.value); setSaved(false) }}>
          {[...profiles.values()].map(profile => <option key={profile.id} value={profile.id}>
            {profile.name === profile.stage ? t(profile.stage) : profile.name} · {profile.id}
          </option>)}
        </select>
      </label>}
      <label className={css.field}>{t('roleProfileId')}
        <input value={value.id} disabled={!creating || disabled} maxLength={80}
          onChange={(event) => { change({ id: event.currentTarget.value }) }} />
      </label>
      <label className={css.field}>{t('roleProfileName')}
        <input value={value.name} disabled={disabled} maxLength={100}
          onChange={(event) => { change({ name: event.currentTarget.value }) }} />
      </label>
      <label className={css.field}>{t('flowRole')}
        <select value={value.stage} disabled={!creating || disabled} onChange={(event) => {
          const stage = roles.find(role => role === event.currentTarget.value)
          if (stage) change({ stage, calls: structuredClone(state.roles[stage].calls) })
        }}>{roles.map(role => <option key={role} value={role}>{t(role)}</option>)}</select>
      </label>
      {triggers.map((trigger) => {
        const binding = value.calls[trigger]
        if (!binding) return null
        return <label key={trigger} className={css.field}>{t(trigger)}
          <select value={versions.findIndex(entry => entry.template === binding.template && entry.version === binding.version)}
            disabled={disabled} onChange={(event) => {
              const next = versions[Number(event.currentTarget.value)]
              if (next) change({ calls: { ...value.calls, [trigger]: next } })
            }}>
            {versions.map((entry, index) => <option key={index} value={index}>{t('templateVersion', entry)}</option>)}
          </select>
        </label>
      })}
    </div>
    <ModelPicker commands={commands} t={t} value={value.model} change={(model) => { change({ model }) }} />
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
