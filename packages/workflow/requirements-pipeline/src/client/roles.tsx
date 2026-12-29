/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** Role catalog and versioned prompt editor backed by the committed pipeline snapshot. */
import { useId, useRef, useState } from 'react'
import { Button, Input, Modal, SegmentedTabs, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ActiveStage, PipelineState, RoleProfile, Template } from '../types.ts'
import { SelectField, selectItem } from './select-field.tsx'
import { RoleSettingsDialog, roleIdPattern } from './role-settings.tsx'
import { promptChoices } from '../role-bindings.ts'
import { configurableStage } from '../workflow-policy.ts'
import type { Key } from './locale.ts'
import { field, stages, submit, triggers, usePipelineAction } from './view.ts'
import { promptLabel, templateName } from './prompt-select.tsx'
import type { T, View } from './view.ts'
import css from './roles.module.css'

const nodeStages = stages.filter((stage): stage is ActiveStage => stage !== 'done')
const nodeNames = {
  analysis: 'roleAnalysisName', design: 'roleDesignName', development: 'roleDevelopmentName',
  rework: 'roleReworkName', audit: 'roleAuditName', acceptance: 'roleAcceptanceName',
} as const satisfies Record<ActiveStage, Key>
type Draft = { version: number; prompt: string }
type RoleDialog = { kind: 'template' } | { kind: 'profile'; profile?: RoleProfile }

function executionRoles(state: PipelineState): RoleProfile[] {
  const profiles = new Map<string, RoleProfile>()
  for (const stage of nodeStages) {
    profiles.set(stage, { id: stage, stage, name: stage, calls: state.roles[stage].calls, deniedTools: [], revision: 0 })
  }
  for (const profile of state.roleProfiles ?? []) profiles.set(profile.id, profile)
  return [...profiles.values()]
}

function roleName(t: T, profile: RoleProfile): string {
  return profile.id === profile.stage && profile.name === profile.stage ? t(nodeNames[profile.stage]) : profile.name
}

function roleBindings(profile: RoleProfile) {
  return triggers.flatMap(trigger => promptChoices(profile, trigger).map((binding, index) => ({
    trigger, binding, primary: index === 0,
  })))
}

function CreateDialog({ state, t, commands, busy: unavailable, close, created }: View & {
  close: () => void
  created: (id: string) => void
}) {
  const formId = useId()
  const { action, busy, failure, clearFailure } = usePipelineAction(t)
  const [validation, setValidation] = useState<Key>()
  const closeWhenIdle = () => { if (!busy) close() }
  return <Modal open onClose={closeWhenIdle} title={t('roleAddTemplate')} closeLabel={t('close')} className={css.dialog ?? ''}
    contentClassName={css.dialogContent ?? ''} footer={<>
      <Button variant="outline" disabled={busy} onClick={closeWhenIdle}>{t('cancel')}</Button>
      <Button type="submit" form={formId} variant="primary" disabled={busy || unavailable}>{t('roleCreate')}</Button>
    </>}>
    <form id={formId} className={css.dialogBody} noValidate aria-busy={busy} onChange={() => { setValidation(undefined); clearFailure() }}
      onSubmit={(event) => { submit(event, (data) => {
        if (busy || unavailable) return
        const id = field(data, 'template').trim()
        const prompt = field(data, 'prompt').trim()
        let invalid: Key | undefined
        if (!roleIdPattern.test(id)) invalid = 'roleIdInvalid'
        else if (state.templates.some(entry => entry.id === id)) invalid = 'roleIdInUse'
        else if (!prompt) invalid = 'rolePromptRequired'
        else if (prompt.length > 16_000) invalid = 'rolePromptLimit'
        if (invalid) {
          setValidation(invalid)
          return
        }
        action(() => commands.saveTemplate(id, prompt), () => { created(id) })
      }) }}>
      <label className={css.field}>{t('template')}
        <Input name="template" required maxLength={80} placeholder={t('roleIdExample')} spellCheck={false} autoComplete="off"
          disabled={busy || unavailable} aria-invalid={validation === 'roleIdInvalid' || validation === 'roleIdInUse'} />
      </label>
      <label className={css.field}>{t('roleNewPrompt')}
        <textarea className={css.control} name="prompt" required rows={6} maxLength={16_000} spellCheck={false}
          disabled={busy || unavailable} aria-invalid={validation === 'rolePromptRequired' || validation === 'rolePromptLimit'} />
      </label>
      {(validation || failure) && <p role="alert" className={css.error}>{validation ? t(validation) : failure}</p>}
    </form>
  </Modal>
}

function PromptEditor({ template, draft, setDraft, panelId, profiles, t, commands, action, busy }: View & {
  template: Template
  profiles: RoleProfile[]
  draft: Draft | undefined
  setDraft: (draft: Draft | undefined) => void
  panelId: string
}) {
  const [mode, setMode] = useState<'effective' | 'source'>('effective')
  const [sourceVersion, setSourceVersion] = useState<number>()
  const [editingVersion, setEditingVersion] = useState<number>()
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<Key>()
  const latest = template.versions.at(-1)
  const pinned = profiles.flatMap(profile => roleBindings(profile).flatMap(({ trigger, binding, primary }) =>
    binding.template === template.id ? [{ profile, trigger, version: binding.version, primary }] : [],
  ))
  const basis = draft?.version ?? editingVersion ?? pinned[0]?.version
  const effective = template.versions.find(version => version.version === basis) ?? latest
  const source = template.versions.find(version => version.version === sourceVersion) ?? latest
  if (!effective || !source) return null

  const selected = mode === 'effective' ? effective : source
  const pane = (value: 'effective' | 'source') => ({ value, id: `${panelId}-${value}`, panelId: `${panelId}-${value}-view`,
    label: t(value === 'effective' ? 'roleEffective' : 'roleSource') })
  const helpId = `${panelId}-help`
  const save = () => {
    if (!draft || busy) return
    if (!draft.prompt.trim()) {  setError('rolePromptRequired'); return }
    if (draft.prompt.length > 16_000) {  setError('rolePromptLimit'); return }
    action(() => commands.saveTemplate(template.id, draft.prompt), () => {
      setDraft(undefined)
      setEditingVersion(undefined)
      setSaved(true)
    })
  }
  return <section className={css.editor} aria-labelledby={`${panelId}-heading`}>
    <div className={css.toolbar}>
      <h3 id={`${panelId}-heading`}>{t('templateVersion', { template: templateName(t, template.id), version: selected.version })}</h3>
      <SegmentedTabs className={css.promptTabs} size="sm" items={[pane('effective'), pane('source')]} value={mode} label={t('rolePromptModes')} onChange={setMode} />
    </div>
    <div id={`${panelId}-effective-view`} role="tabpanel" aria-labelledby={`${panelId}-effective`} hidden={mode !== 'effective'} className={css.editorPane}>
      <form className={css.editorPane} onSubmit={(event) => { event.preventDefault(); save() }}>
        <div id={helpId} className={css.meta}>
          {pinned.length ? <div className={css.chips}>{t('rolePinned')}{pinned.map(entry => <Tag key={`${entry.profile.id}:${entry.trigger}`} tone="neutral">
            {t(entry.primary ? 'rolePinnedEntry' : 'roleAlternativeEntry', {
              stage: roleName(t, entry.profile), trigger: t(entry.trigger), version: entry.version,
            })}
          </Tag>)}</div> : <p>{t('roleUnbound')}</p>}
          <p>{t('roleDraftBasis', { version: effective.version })}</p>
        </div>
        <textarea className={css.prompt} aria-label={t('roleMarkdown')} aria-describedby={helpId} aria-invalid={!!error}
          spellCheck={false} maxLength={16_000} rows={13} disabled={busy} value={draft?.prompt ?? effective.prompt}
          onChange={(event) => {
            const prompt = event.currentTarget.value
            setDraft(prompt === effective.prompt ? undefined : { version: effective.version, prompt })
            setError(undefined)
            setSaved(false)
          }} />
        {error && <p className={css.error} role="alert">{t(error)}</p>}
        <div className={css.actions}>
          <Button type="submit" variant="primary" disabled={busy || !draft}>{t('saveVersion')}</Button>
          {draft && <Button variant="outline" disabled={busy} onClick={() => { setDraft(undefined); setEditingVersion(undefined); setError(undefined) }}>{t('roleDiscardDraft')}</Button>}
          {saved && <span className={css.meta} role="status">{t('roleSavedVersion')}</span>}
        </div>
      </form>
    </div>
    <div id={`${panelId}-source-view`} role="tabpanel" aria-labelledby={`${panelId}-source`} hidden={mode !== 'source'} className={css.editorPane}>
      <SelectField t={t} className={css.versionField} label={t('roleVersionChoice')} selectedId={String(source.version)}
        items={template.versions.toReversed().map(({ version }) => selectItem(version, t('roleVersion', { version })))}
        change={setSourceVersion} />
      <textarea className={css.prompt} aria-label={t('roleMarkdown')} readOnly spellCheck={false} rows={13} value={source.prompt} />
      <Button variant="outline" className={css.startAction} disabled={busy} onClick={() => {
        if (!draft) setEditingVersion(source.version)
        setMode('effective')
      }}>{t(draft ? 'roleResumeDraft' : 'roleUseSource')}</Button>
    </div>
  </section>
}

/** Render the stage role catalog and versioned prompt editor.
 * @param props - current profile snapshot and commands; `active` gates portaled dialogs while the tab is hidden.
 * @returns Execution role cards, the selected prompt editor and any open dialog.
 */
export function Roles({ active = true, ...view }: View & { active?: boolean }) {
  const { state, t, busy, refresh } = view
  const id = useId()
  const editorHeading = useRef<HTMLHeadingElement>(null)
  const [selection, setSelection] = useState<string>()
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>())
  const [dialog, setDialog] = useState<RoleDialog>()
  const [saved, setSaved] = useState(false)
  const profiles = executionRoles(state)
  const openDialog = (next: RoleDialog) => {
    setSaved(false)
    setDialog(next)
  }
  const selected = selection === undefined ? state.templates[0] : state.templates.find(entry => entry.id === selection)
  const close = () => { setDialog(undefined) }
  const updateDraft = (template: string, value: Draft | undefined) => { setDrafts((current) => {
    const next = new Map(current)
    if (value) next.set(template, value)
    else next.delete(template)
    return next
  }) }
  return <div className={css.view}>
    <header className={css.toolbar}>
      <h2>{t('roleManagement')}</h2>
      <div className={css.actions}><Tag tone="neutral">{t('roleProfileTemplates')}</Tag>
        <Button variant="outline" onClick={refresh}>{t('roleRefresh')}</Button>
      </div>
    </header>
    <section className={css.catalog} aria-labelledby={`${id}-nodes`}>
      <header className={css.toolbar}>
        <h3 id={`${id}-nodes`}>{t('roleNodesCount', { count: profiles.length })}</h3>
        <div className={css.actions}>
          {saved && <span className={css.meta} role="status">{t('roleSaved')}</span>}
          <Button className={css.touchAction} size="sm" variant="outline" disabled={busy}
            onClick={() => { openDialog({ kind: 'profile' }) }}>{t('roleNewProfile')}</Button>
        </div>
      </header>
      <ul className={css.grid}>
        {profiles.map((profile) => {
          const { stage } = profile
          const name = roleName(t, profile)
          const bindings = roleBindings(profile)
          const automatic = configurableStage(state, stage)
          const enabled = automatic && !state.paused && state.stageAutomation?.includes(stage) && !state.drainedStages?.includes(stage)
          const manual = automatic ? 'roleAutoOptional' : 'roleManual'
          return <li className={css.node} key={profile.id}>
            <div className={css.identity}><span>{name}</span><code>{profile.id}</code></div>
            <div className={css.chips}>
              {profile.id !== stage && <Tag tone="neutral">{t(stage)}</Tag>}
              <Tag tone={enabled ? 'success' : 'neutral'}>{t(enabled ? 'roleAutoEnabled' : manual)}</Tag>
            </div>
            <div className={css.chips}><span className={css.meta}>{t('roleNodeBindingLabel')}</span>
              {bindings.length ? bindings.map(({ trigger, binding, primary }) => <Tag
                key={trigger + '/' + binding.template} tone="neutral">
                {t(primary ? 'rolePrimaryLabel' : 'roleCandidateLabel', { trigger: t(trigger), prompt: promptLabel(t, binding) })}
              </Tag>) : <span className={css.meta}>{t('roleNoBindings')}</span>}
            </div>
            <Button className={css.nodeAction} variant="outline" size="sm" disabled={busy || !bindings.length}
              aria-label={t('roleBindingTitle', { stage: name })}
              onClick={() => { openDialog({ kind: 'profile', profile }) }}>{t('roleEditBindings')}</Button>
          </li>
        })}
      </ul>
    </section>
    <section className={css.catalog} aria-labelledby={`${id}-templates`}>
      <header className={css.toolbar}>
        <h3 id={`${id}-templates`}>{t('roleTemplatesCount', { count: state.templates.length })}</h3>
        <Button className={css.touchAction} size="sm" variant="primary" disabled={busy} onClick={() => { openDialog({ kind: 'template' }) }}>{t('roleAddTemplate')}</Button>
      </header>
      {state.templates.length ? <ul className={css.grid}>
        {state.templates.map((template) => {
          const version = template.versions.at(-1)
          return <li key={template.id}>
            <button type="button" className={css.template} aria-pressed={template.id === selected?.id} aria-controls={`${id}-prompt`}
              disabled={busy} onClick={() => { setSelection(template.id); editorHeading.current?.focus() }}>
              <span className={css.identity}>
                <span>{templateName(t, template.id)}</span>
                {templateName(t, template.id) !== template.id && <code>{template.id}</code>}
              </span>
              <span className={css.chips}>
                {version && <Tag tone="neutral">{t('roleVersion', { version: version.version })}</Tag>}
                {drafts.has(template.id) && <Tag tone="warning">{t('roleDraft')}</Tag>}
              </span>
            </button>
          </li>
        })}
      </ul> : <p className={css.meta}>{t('roleNoTemplates')}</p>}
    </section>
    <div id={`${id}-prompt`} className={css.promptAnchor}>
      <h3 className={css.promptLabel} ref={editorHeading} tabIndex={-1}>{t('roleMarkdown')}</h3>
      {selected ? <PromptEditor key={selected.id} {...view} profiles={profiles} template={selected} panelId={`${id}-editor`} draft={drafts.get(selected.id)}
        setDraft={(value) => { updateDraft(selected.id, value) }} /> : selection && <p role="status">{t('roleVersionLoading')}</p>}
    </div>
    {active && dialog?.kind === 'profile' && <RoleSettingsDialog {...view} profile={dialog.profile}
      name={dialog.profile ? roleName(t, dialog.profile) : ''} close={close} saved={() => { setSaved(true); close() }} />}
    {active && dialog?.kind === 'template' && <CreateDialog {...view} close={close} created={(template) => { setSelection(template); close() }} />}
  </div>
}
