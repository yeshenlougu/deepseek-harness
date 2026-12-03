/** Role catalog and settings backed by the committed pipeline snapshot. */
import { useId, useRef, useState } from 'react'
import { Button, Input, Modal, SegmentedTabs, Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import { automaticMilestones } from '../milestones.ts'
import type { ActiveStage, AutomaticMilestone, Binding, PipelineState, Stage, Template, Trigger } from '../types.ts'
import type { Key } from './locale.ts'
import { field, stages, submit, triggers, usePipelineAction } from './view.ts'
import type { T, View } from './view.ts'
import css from './roles.module.css'

const nodeStages = stages.filter((stage): stage is ActiveStage => stage !== 'done')
const nodeNames = {
  analysis: 'roleAnalysisName', design: 'roleDesignName', development: 'roleDevelopmentName',
  rework: 'roleReworkName', audit: 'roleAuditName', acceptance: 'roleAcceptanceName',
} as const satisfies Record<ActiveStage, Key>
const starterNames = new Map<string, Key>([
  ['technical-analysis', 'roleAnalysisName'], ['design-chat', 'roleDesignChatName'], ['design-finalize', 'roleDesignFinalizeName'],
  ['development', 'roleDevelopmentName'], ['rework', 'roleReworkName'], ['audit', 'roleAuditName'],
  ['acceptance-chat', 'roleAcceptanceChatName'], ['acceptance-finalize', 'roleAcceptanceFinalizeName'],
])

type Draft = { version: number; prompt: string }
type RoleDialog = { kind: 'new' } | { kind: 'bindings'; stage: ActiveStage } | { kind: 'models' }

function autoEligible(stage: Stage): stage is AutomaticMilestone {
  return automaticMilestones.some(entry => entry === stage)
}

function templateName(t: T, id: string): string {
  const key = starterNames.get(id)
  return key ? t(key) : id
}

function stageBindings(state: PipelineState, stage: ActiveStage): { trigger: Trigger; binding: Binding }[] {
  return triggers.flatMap((trigger) => {
    const binding = state.roles[stage].calls[trigger]
    return binding ? [{ trigger, binding }] : []
  })
}

function bindingValue(binding: Binding): string {
  return `${binding.template}:${binding.version}`
}

function BindingForm({ stage, trigger, binding, state, t, commands, busy, pending, action }:
  Pick<View, 'state' | 't' | 'commands' | 'busy' | 'action'> & {
    stage: ActiveStage
    trigger: Trigger
    binding: Binding
    pending: boolean
  }) {
  const [choice, setChoice] = useState<string>()
  const picked = choice ?? bindingValue(binding)
  const selected = state.templates.flatMap(template =>
    template.versions.map(version => ({ template: template.id, version: version.version })),
  )
  const target = selected.find(option => bindingValue(option) === picked)
  return <form className={css.bindingRow} onSubmit={(event) => {
    event.preventDefault()
    if (!busy && !pending && target && picked !== bindingValue(binding)) action(() => commands.bindRole(stage, trigger, target))
  }}>
    <label className={css.field}>
      {t(trigger)}
      <select className={css.control} value={picked} disabled={busy || pending}
        onChange={(event) => { setChoice(event.currentTarget.value) }}>
        {selected.map(option => <option key={bindingValue(option)} value={bindingValue(option)}>{t('templateVersion', option)}</option>)}
      </select>
    </label>
    <Button variant="outline" type="submit" disabled={busy || pending || !target || picked === bindingValue(binding)}>{t('bind')}</Button>
  </form>
}

function BindingDialog({ stage, close, ...view }: View & { stage: ActiveStage; close: () => void }) {
  const { state, t } = view
  const { action, busy, failure } = usePipelineAction(t)
  const [saved, setSaved] = useState(false)
  const save: View['action'] = (call) => {
    setSaved(false)
    action(call, () => { setSaved(true) })
  }
  const bindings = stageBindings(state, stage)
  return <Modal open onClose={() => { if (!busy) close() }} title={t('roleBindingTitle', { stage: t(nodeNames[stage]) })}
    closeLabel={t('close')} className={css.dialog ?? ''} contentClassName={css.dialogContent ?? ''}>
    <div className={css.dialogBody} aria-busy={busy}>
      {bindings.length ? bindings.map(({ trigger, binding }) => <BindingForm {...view} key={trigger}
        stage={stage} trigger={trigger} binding={binding} pending={busy} action={save} />) : <p>{t('roleNoBindings')}</p>}
      {failure && <p className={css.error} role="alert">{failure}</p>}
      {saved && <p className={css.meta} role="status">{t('roleSavedBinding')}</p>}
    </div>
  </Modal>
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
        const invalid = !/^[a-z][a-z0-9-]{0,79}$/u.test(id) ? 'roleIdInvalid'
          : state.templates.some(entry => entry.id === id) ? 'roleIdInUse'
            : !prompt ? 'rolePromptRequired'
              : prompt.length > 16_000 ? 'rolePromptLimit' : undefined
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

function ModelConfiguration({ state, t, onReference }: Pick<View, 'state' | 't'> & { onReference: () => void }) {
  const id = useId()
  return <section className={css.modelPanel} aria-labelledby={id}>
    <header className={css.toolbar}>
      <h3 id={id}>{t('roleModels')}</h3>
      <div className={css.actions}>
        <span className={css.actions}><Switch checked={false} disabled onChange={() => { /* The host does not support tiers. */ }} label={t('roleModelEnable')} describedBy={`${id}-limit`} />{t('roleModelEnable')}</span>
        <Button size="sm" variant="outline" onClick={onReference}>{t('roleModelReference')}</Button>
        <Button size="sm" variant="primary" disabled aria-describedby={`${id}-limit`}>{t('roleModelSave')}</Button>
      </div>
    </header>
    <p className={css.meta} id={`${id}-limit`}>{t('roleModelUnavailable')}</p>
    <dl className={css.modelFields} aria-label={t('roleModelTiers')}>
      {state.templates.map(template => <div key={template.id} className={css.modelField}>
        <dt>{templateName(t, template.id)}</dt><dd>{t('roleModelDefault')}</dd>
      </div>)}
    </dl>
  </section>
}

function ModelReference({ t, close }: { t: T; close: () => void }) {
  return <Modal open onClose={close} title={t('roleModelReference')} description={t('roleModelReferenceNote')}
    closeLabel={t('close')} className={css.dialog ?? ''} footer={<Button variant="outline" onClick={close}>{t('close')}</Button>}>
    <dl className={css.modelFields}>
      <div className={css.modelField}><dt>{t('roleModelHeavy')}</dt><dd><code>{t('roleModelHeavyExample')}</code></dd></div>
      <div className={css.modelField}><dt>{t('roleModelLight')}</dt><dd><code>{t('roleModelLightExample')}</code></dd></div>
    </dl>
  </Modal>
}

function PromptEditor({ template, draft, setDraft, panelId, state, t, commands, action, busy }: View & {
  template: Template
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
  const pinned = nodeStages.flatMap(stage => stageBindings(state, stage).flatMap(({ trigger, binding }) =>
    binding.template === template.id ? [{ stage, trigger, version: binding.version }] : [],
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
          {pinned.length ? <div className={css.chips}>{t('rolePinned')}{pinned.map(entry => <Tag key={`${entry.stage}:${entry.trigger}`} tone="neutral">
            {t('rolePinnedEntry', { stage: t(nodeNames[entry.stage]), trigger: t(entry.trigger), version: entry.version })}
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
      <label className={css.versionField}>
        {t('roleVersionChoice')}
        <select className={css.control} value={source.version}
          onChange={(event) => { setSourceVersion(Number(event.currentTarget.value)) }}>
          {template.versions.slice().reverse().map(version => <option key={version.version} value={version.version}>
            {t('roleVersion', { version: version.version })}
          </option>)}
        </select>
      </label>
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
 * @returns Role cards, model capability information, and any selected prompt editor.
 */
export function Roles({ active = true, ...view }: View & { active?: boolean }) {
  const { state, t, busy, refresh } = view
  const id = useId()
  const editorHeading = useRef<HTMLHeadingElement>(null)
  const [selection, setSelection] = useState<string>()
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>())
  const [dialog, setDialog] = useState<RoleDialog>()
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
        <h3 id={`${id}-nodes`}>{t('roleNodesCount', { count: nodeStages.length })}</h3>
        <Button className={css.touchAction} size="sm" variant="outline" disabled aria-describedby={`${id}-fixed`}>{t('roleAddNode')}</Button>
      </header>
      <p className={css.meta} id={`${id}-fixed`}>{t('roleFixedNodes')}</p>
      <ul className={css.grid}>
        {nodeStages.map((stage) => {
          const bindings = stageBindings(state, stage)
          const automatic = autoEligible(stage)
          const enabled = automatic && state.stageAutomation?.includes(stage)
          return <li className={css.node} key={stage}>
            <div className={css.identity}><span>{t(nodeNames[stage])}</span><code>{stage}</code></div>
            <div className={css.chips}>
              <Tag tone={enabled ? 'success' : 'neutral'}>{t(enabled ? 'roleAutoEnabled' : automatic ? 'roleAutoOptional' : 'roleManual')}</Tag>
            </div>
            <div className={css.chips}><span className={css.meta}>{t('roleNodeBindingLabel')}</span>
              {bindings.length ? bindings.map(({ trigger, binding }) => <Tag key={trigger} tone="neutral">
                {t('templateVersion', { template: templateName(t, binding.template), version: binding.version })}
              </Tag>) : <span className={css.meta}>{t('roleNoBindings')}</span>}
            </div>
            <Button className={css.nodeAction} variant="outline" size="sm" disabled={busy || !bindings.length}
              aria-label={t('roleBindingTitle', { stage: t(nodeNames[stage]) })}
              onClick={() => { setDialog({ kind: 'bindings', stage }) }}>{t('roleEditBindings')}</Button>
          </li>
        })}
      </ul>
    </section>
    <section className={css.catalog} aria-labelledby={`${id}-templates`}>
      <header className={css.toolbar}>
        <h3 id={`${id}-templates`}>{t('roleTemplatesCount', { count: state.templates.length })}</h3>
        <Button className={css.touchAction} size="sm" variant="primary" disabled={busy} onClick={() => { setDialog({ kind: 'new' }) }}>{t('roleAddTemplate')}</Button>
      </header>
      {state.templates.length ? <ul className={css.grid}>
        {state.templates.map((template) => {
          const version = template.versions.at(-1)
          return <li key={template.id}>
            <button type="button" className={css.template} aria-pressed={template.id === selected?.id} aria-controls={`${id}-prompt`}
              disabled={busy} onClick={() => { setSelection(template.id); editorHeading.current?.focus() }}>
              <span className={css.identity}>
                <span>{templateName(t, template.id)}</span>
                {starterNames.has(template.id) && <code>{template.id}</code>}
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
    <ModelConfiguration state={state} t={t} onReference={() => { setDialog({ kind: 'models' }) }} />
    <div id={`${id}-prompt`} className={css.promptAnchor}>
      <h3 className={css.promptLabel} ref={editorHeading} tabIndex={-1}>{t('roleMarkdown')}</h3>
      {selected ? <PromptEditor key={selected.id} {...view} template={selected} panelId={`${id}-editor`} draft={drafts.get(selected.id)}
        setDraft={(value) => { updateDraft(selected.id, value) }} /> : selection && <p role="status">{t('roleVersionLoading')}</p>}
    </div>
    {active && dialog?.kind === 'bindings' && <BindingDialog {...view} stage={dialog.stage} close={close} />}
    {active && dialog?.kind === 'new' && <CreateDialog {...view} close={close} created={(template) => { setSelection(template); close() }} />}
    {active && dialog?.kind === 'models' && <ModelReference t={t} close={close} />}
  </div>
}

/** Render the fixed milestone map and persisted board-wide automation settings.
 * @param props - current profile snapshot and commands.
 * @returns One row per milestone, with an automation toggle for eligible stages.
 */
export function Settings({ state, t, commands, action, busy }: View) {
  const id = useId()
  return <div className={css.settings}>
    <h2>{t('roleSettings')}</h2>
    <section className={css.catalog} aria-labelledby={`${id}-milestones`}>
      <header className={css.toolbar}>
        <h3 id={`${id}-milestones`}>{t('roleMilestoneNodesCount', { count: stages.length })}</h3>
        <Button className={css.touchAction} size="sm" variant="outline" disabled aria-describedby={`${id}-fixed`}>{t('roleAddMilestone')}</Button>
      </header>
      <p className={css.meta} id={`${id}-fixed`}>{t('roleFixedMilestones')}</p>
      <ul className={css.milestones}>
        {stages.map((stage) => {
          const automatic = autoEligible(stage)
          const enabled = automatic && !!state.stageAutomation?.includes(stage)
          return <li className={css.milestone} key={stage}>
            <div className={css.identity}><span>{t(stage)}</span><code>{stage}</code></div>
            <div className={css.chips}><span className={css.meta}>{t('roleMilestoneBindingLabel')}</span>
              {stage === 'done' ? <span className={css.meta}>{t('roleNoBindings')}</span> : <Tag tone="neutral">{t(nodeNames[stage])}</Tag>}
            </div>
            {automatic && <div className={css.milestoneToggle}>
              <span className={css.meta}>{t('automaticLabel')}</span>
              <Switch checked={enabled} disabled={busy} label={t('stageAutomatic', { stage: t(stage) })}
                onChange={(checked) => { action(() => commands.setStageAutomatic(stage, checked)) }} />
            </div>}
          </li>
        })}
      </ul>
    </section>
  </div>
}
