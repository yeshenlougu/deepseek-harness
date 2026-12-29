/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Each field targets its current template, node or route. */
/** Published workflow selection and node editor for the owner's profile. */
import { useState } from 'react'
import { Button, Checkbox } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { SelectField } from './select-field.tsx'
import { ModelPicker } from './role-settings.tsx'
import { simulateWorkflow, starterWorkflows, workNode } from '../graph.ts'
import { approvalPolicy } from '../results.ts'
import { defaultNames, isWorkflowDocumentName, workflowLimits } from '../workflow-files.ts'
import { designNode, workflowEntry } from '../workflow-policy.ts'
import { WorkflowCanvas } from './workflow-canvas.tsx'
import { canConnect, connect, kinds, nodeTitle, outputPorts, ports, predicates } from './workflow-editor.ts'
import type {
  ActiveStage, EvidenceKind, PipelineState, SimulationInput, WorkflowDefinition, WorkflowEdit, WorkflowId, WorkflowNode,
  WorkflowReference, WorkflowRoute, WorkflowTemplate,
} from '../types.ts'
import { stages, usePipelineAction } from './view.ts'
import type { Commands, T } from './view.ts'
import type { Key } from './locale.ts'
import css from './workflows.module.css'

type WorkflowCommands = Pick<Commands, 'saveWorkflow' | 'setDefaultWorkflow' | 'disableWorkflow' | 'modelCatalog'>

const checks = { tests: 'flowTest', commit: 'flowCommit', 'pull-request': 'flowPR', checks: 'flowCI' } as const
const workspaces = { none: 'flowNone', primary: 'repository', all: 'flowAll', related: 'flowOne' } as const
const errors = {
  position: 'flowPosition', identity: 'flowIdentity', endpoints: 'flowEndpoints', binding: 'flowBinding', workspace: 'flowWorkspace', document: 'flowFiles',
  routing: 'flowRouteError', cycle: 'flowCycle', unreachable: 'flowMissing', pair: 'flowPair', delivery: 'flowDelivery', rework: 'flowRework',
} as const
const roles = stages.filter((stage): stage is ActiveStage => stage !== 'done')
const starterNames = new Map<string, Key>([
  ['standard', 'flowStandard'], ['quick-fix', 'flowQuick'], ['multi-repo', 'flowParallel'], ['research', 'flowResearch'],
])

/** Display localized starter names while preserving owner-defined names.
 * @param workflow - Saved template.
 * @param t - Pipeline translation function.
 * @returns Owner name or localized starter title.
 */
export function workflowTitle(workflow: WorkflowTemplate, t: T): string {
  const key = starterNames.get(workflow.id)
  return key && workflow.name === workflow.id ? t(key) : workflow.name
}

type WorkflowCatalog = Pick<PipelineState, 'workflows' | 'defaultWorkflow'>

/** Keep the version shown when the form opened, even if the profile default changes.
 * @param state - Published workflows and default selection.
 * @returns The enabled selection and its setter. A disabled workflow requires a new choice.
 */
export function useWorkflowSelection(state: WorkflowCatalog) {
  const [selected, change] = useState(state.defaultWorkflow)
  const available = state.workflows?.some(workflow => !workflow.disabled && workflow.id === selected?.template
    && workflow.versions.some(entry => entry.version === selected.version))
  return [available ? selected : undefined, change] as const
}

/** Offer each enabled workflow once and expose a version choice only when needed.
 * @param props - Profile, selected workflow, labels and form controls.
 * @returns Workflow menu and optional published version menu.
 */
export function WorkflowPicker({ state, t, selected, change, disabled }: {
  state: WorkflowCatalog
  t: T
  selected: WorkflowReference | undefined
  change: (value: WorkflowReference) => void
  disabled: boolean
}) {
  const workflows = state.workflows?.flatMap((workflow) => {
    const latest = workflow.versions.at(-1)
    if (workflow.disabled || !latest) return []
    const version = state.defaultWorkflow?.template === workflow.id ? state.defaultWorkflow.version : latest.version
    return [{ id: workflow.id, label: workflowTitle(workflow, t), value: { template: workflow.id, version } }]
  }) ?? []
  const current = state.workflows?.find(workflow => workflow.id === selected?.template)
  const versions = current?.versions.toReversed().map(({ version }) => {
    const isDefault = current.id === state.defaultWorkflow?.template && version === state.defaultWorkflow.version
    const label = t('roleVersion', { version }) + (isDefault ? ' · ' + t('flowDefaultMark') : '')
    return { id: String(version), label, value: { template: current.id, version } }
  }) ?? []
  return <div className={css.picker}>
    <SelectField label={t('flowChoose')} items={workflows} selectedId={selected?.template} placeholder={t('select')}
      disabled={disabled} change={change} />
    {!selected && <span role="alert" className={css.error}>{t('flowChooseAgain')}</span>}
    {versions.length > 1 && <SelectField label={t('flowVersion')} items={versions} selectedId={String(selected?.version)}
      placeholder={t('select')} disabled={disabled} change={change} />}
  </div>
}

function Choice<Value extends string>({ caption, options, value, change, t, disabled }: {
  disabled?: boolean
  caption: Key
  options: Readonly<Record<Value, Key>>
  value: Value
  change: (value: Value) => void
  t: T
}) {
  const keys = Object.keys(options) as Value[]
  return <label className={css.field}>{t(caption)}
    <select value={value} disabled={disabled} onChange={(event) => {
      const selected = keys.find(key => key === event.currentTarget.value)
      if (selected) change(selected)
    }}>{keys.map(key => <option key={key} value={key}>{t(options[key])}</option>)}</select>
  </label>
}

function Documents({ node, t, update }: {
  node: WorkflowNode
  t: T
  update: (fields: Partial<WorkflowNode>) => void
}) {
  const documents = node.documents ?? []
  const initial = defaultNames[node.stage ?? 'done']
  const name = node.kind === 'end' || node.id === node.stage ? initial : node.id + '.md'
  return <div className={css.summary}>
    <header className={css.top}>
      <h3>{t('flowDocNames')}</h3>
      <Button variant="outline" size="sm" disabled={documents.length >= workflowLimits.maxNodes}
        onClick={() => { update({ documents: [...documents, ''] }) }}>{t('flowAddOutput')}</Button>
    </header>
    {documents.map((entry, index) => {
      const file = typeof entry === 'string' ? entry : entry.fileName
      const valid = isWorkflowDocumentName(file)
      const number = index + 1
      const rename = (fileName: string) => {
        const value = typeof entry === 'string' ? fileName : { ...entry, fileName }
        update({ documents: documents.with(index, value) })
      }
      return <div key={index} className={css.summary}>
        {typeof entry !== 'string' && <span className={css.subtle}>{entry.name || nodeTitle(node, t)} · {entry.nodeId}</span>}
        <div className={css.route}>
          <label className={css.field}>{documents.length === 1 ? t('flowOutput') : t('flowOutputIndex', { number })}
            <input value={file} maxLength={workflowLimits.maxDocumentNameLength} aria-invalid={!valid}
              onChange={(event) => { rename(event.currentTarget.value) }} />
          </label>
          {documents.length > 1 && <Button variant="ghost" size="sm" aria-label={t('flowDropOutput', { number })}
            onClick={() => { update({ documents: documents.toSpliced(index, 1) }) }}>−</Button>}
        </div>
        {!valid && <span className={css.error}>{t('flowInvalidOutput')}</span>}
        {documents.length === 1 && name !== file && <div className={css.buttons}>
          <Button size="sm" variant="ghost" onClick={() => { rename(name) }}>{t('flowResetOutput')}</Button>
        </div>}
      </div>
    })}
  </div>
}

function NodeFields({ node, graph, update, t, state, commands }: {
  state: PipelineState
  commands: WorkflowCommands
  node: WorkflowNode
  graph: WorkflowDefinition
  update: (fields: Partial<WorkflowNode>) => void
  t: T
}) {
  const executable = node.kind === 'agent' || node.kind === 'discussion'
  const evidence = node.evidence ?? []
  const changeKind = (kind: WorkflowNode['kind']) => {
    const next: Partial<WorkflowNode> = {
      kind, stage: undefined, completionRole: undefined, workspace: undefined, condition: undefined, pair: undefined,
      documents: undefined, approval: undefined,
      role: undefined, model: undefined, deniedTools: undefined, evidence: undefined, automatic: false,
      autoRework: false, relatedIndex: undefined, reworkLimit: undefined,
    }
    if (kind === 'condition') next.condition = 'has-repository'
    if (kind === 'agent' || kind === 'discussion') {
      next.stage = kind === 'agent' ? 'development' : 'design'
      next.workspace = 'primary'
      next.documents = [`${node.id}.md`]
    }
    if (kind === 'human') next.stage = 'acceptance'
    update(next)
  }
  return <>
    <div className={css.fields}>
      <label className={css.field}>{t('flowNodeName')}
        <input value={node.name} maxLength={100} onChange={(event) => { update({ name: event.currentTarget.value }) }} />
      </label>
      <Choice caption="flowKind" options={kinds} value={node.kind} change={changeKind} t={t} />
      {workNode(node) && <label className={css.field}>{t('flowRole')}
        <select value={node.stage} onChange={(event) => {
          update({ stage: roles.find(value => value === event.currentTarget.value), role: undefined })
        }}>
          {roles.filter(role => node.kind === 'human' || (node.kind === 'discussion') === (role === 'design' || role === 'acceptance'))
            .map(role => <option value={role} key={role}>{t(role)}</option>)}
        </select>
      </label>}
      {designNode(node) && <p className={css.designHelp}>{t('flowDesignHelp')}</p>}
      {node.kind === 'end' && <label className={css.field}>{t('flowCompletion')}
        <select value={node.completionRole ?? ''} onChange={(event) => {
          const completionRole = roles.find(value => value === event.currentTarget.value)
          update({ completionRole, automatic: !!completionRole && !!node.automatic,
            documents: completionRole ? node.documents ?? [defaultNames.done] : undefined })
        }}>
          <option value="">{t('flowUnbound')}</option>
          {roles.map(role => <option value={role} key={role}>{t(role)}</option>)}
        </select>
      </label>}
      {node.kind === 'condition' && <Choice caption="flowPredicate" options={predicates} value={node.condition ?? 'has-repository'}
        change={(condition) => { update({ condition }) }} t={t} />}
      {(node.kind === 'split' || node.kind === 'join') && <label className={css.field}>{t('flowPair')}
        <select value={node.pair ?? ''} onChange={(event) => { update({ pair: event.currentTarget.value || undefined }) }}>
          <option value="">{t('select')}</option>
          {graph.nodes.filter(value => value.kind === (node.kind === 'split' ? 'join' : 'split')).map(value =>
            <option key={value.id} value={value.id}>{nodeTitle(value, t)}</option>)}
        </select>
      </label>}
      {executable && <Choice caption="flowWorkspace" options={workspaces} value={node.workspace ?? 'primary'} t={t}
        change={(workspace) => { update({ workspace, relatedIndex: workspace === 'related' ? 0 : undefined }) }} />}
      {executable && node.workspace === 'related' && <label className={css.field}>{t('flowIndex')}
        <input type="number" min={1} max={50} value={(node.relatedIndex ?? 0) + 1}
          onChange={(event) => { update({ relatedIndex: Number(event.currentTarget.value) - 1 }) }} />
      </label>}
    </div>
    {node.kind === 'end' && node.completionRole && <>
      <Checkbox label={t('flowStartAuto')} checked={!!node.automatic} onChange={(automatic) => { update({ automatic }) }} />
      <Documents node={node} t={t} update={update} />
    </>}
    {executable && <>
      <label className={css.field}>{t('roleProfileSelect')}
        <select value={node.role ?? ''} onChange={(event) => { update({ role: event.currentTarget.value || undefined }) }}>
          <option value="">{t('flowBuiltIn')}</option>
          {state.roleProfiles?.filter(profile => profile.stage === node.stage && profile.id !== profile.stage).map(profile =>
            <option key={profile.id} value={profile.id}>{profile.name}</option>)}
        </select>
      </label>
      <Documents node={node} t={t} update={update} />
      <ModelPicker commands={commands} t={t} value={node.model} node change={(model) => { update({ model }) }} />
      <label className={css.field}>{t('roleDeny')}
        <textarea rows={2} value={node.deniedTools?.join('\n') ?? ''} onChange={(event) => {
          update({ deniedTools: event.currentTarget.value.split('\n') })
        }} />
      </label>
      <div className={css.checks}>
        {!designNode(node) && <Checkbox label={t('flowStartAuto')} checked={!!node.automatic} onChange={(automatic) => { update({ automatic }) }} />}
        <Checkbox label={t('flowApproveAuto')} checked={approvalPolicy(node) === 'automatic'}
          onChange={(checked) => { update({ approval: checked ? 'automatic' : 'manual' }) }} />
        <Checkbox label={t('flowReturnAuto')} checked={!!node.autoRework} onChange={(autoRework) => { update({ autoRework }) }} />
        {node.autoRework && <label className={css.field}>{t('flowLimit')}
          <input type="number" min={1} max={10} value={node.reworkLimit ?? 2} onChange={(event) => { update({ reworkLimit: Number(event.currentTarget.value) }) }} />
        </label>}
      </div>
      <strong>{t('flowEvidence')}</strong>
      <div className={css.buttons}>{(Object.keys(checks) as EvidenceKind[]).map(kind =>
        <Checkbox label={t(checks[kind])} key={kind} checked={evidence.includes(kind)}
          onChange={(enabled) => { update({ evidence: enabled ? [...evidence, kind] : evidence.filter(value => value !== kind) }) }} />)}
      </div>
    </>}
  </>
}

function RouteFields({ graph, node, update, t }: {
  graph: WorkflowDefinition
  node: WorkflowNode
  update: (routes: WorkflowRoute[]) => void
  t: T
}) {
  if (node.kind === 'end') return null
  const outgoing = graph.routes.filter(value => value.source === node.id)
  const options = outputPorts(node)
  if (node.kind === 'split') for (const _route of outgoing) options.push('branch')
  return <>
    <h3>{t('flowRoutes')}</h3>
    {options.map((port, index) => {
      const current = port === 'branch' ? outgoing[index] : outgoing.find(value => value.port === port)
      return <label key={index} className={css.field}>{t(ports[port])}{port === 'branch' && ` ${index + 1}`}
        <select value={current?.target ?? ''} onChange={(event) => {
          const target = event.currentTarget.value
          const routes = connect(graph, { source: node.id, target, port }, current?.target)
          if (routes !== graph.routes) update(routes)
        }}>
          <option value="">{t('select')}</option>
          {graph.nodes.filter(value => canConnect(value, node.id, port)
            && (port !== 'branch' || value.id === current?.target || !outgoing.some(route => route.target === value.id))).map(value =>
            <option key={value.id} value={value.id}>{nodeTitle(value, t)} · {value.id}</option>)}
        </select>
      </label>
    })}
  </>
}

function editorValue(template: WorkflowTemplate, version?: number): WorkflowEdit {
  const latest = template.versions.at(-1)
  const definition = version ? template.versions.find(value => value.version === version)?.definition : template.draft ?? latest?.definition
  return { template: template.id, revision: template.revision, name: template.name, publish: false,
    definition: definition ?? { purpose: 'research', nodes: [], routes: [] } }
}

/** Edit a selected draft, preview deterministic routes and publish a new immutable version.
 * @param props - Profile workflow catalog, commands and locale.
 * @returns The workflow manager for the profile.
 */
export function Workflows({ state, commands, t, readOnly }: {
  state: PipelineState
  commands: WorkflowCommands
  t: T
  readOnly: boolean
}) {
  const catalog = state.workflows ?? []
  const [selected, setSelected] = useState<WorkflowId>()
  const [expanded, setExpanded] = useState(false)
  const [draft, setDraft] = useState<WorkflowEdit>()
  const current = catalog.find(value => value.id === (draft?.template ?? selected ?? state.defaultWorkflow?.template)) ?? catalog[0]
  const [focus, setFocus] = useState('')
  const [input, setInput] = useState<SimulationInput>({ repository: true, related: true, criteria: true, priority: 'normal', fail: [] })
  const [version, setVersion] = useState<number>()
  const [saved, setSaved] = useState(false)
  const { action, busy, failure, clearFailure } = usePipelineAction(t, { documentChanged: 'flowConflict' })
  if (!current) return null
  const edit = draft ?? editorValue(current, version)
  const graph = edit.definition
  const node = graph.nodes.find(value => value.id === focus) ?? graph.nodes.find(workNode) ?? graph.nodes[0]
  const disabled = busy || readOnly
  const locked = disabled || (current.disabled && edit.template !== null)
  const roleIds = state.roleProfiles?.map(role => role.id) ?? []
  const selectedVersion = version ?? current.versions.at(-1)?.version
  const viewingDraft = !!draft || (!!current.draft && !version)
  const reference = viewingDraft || !selectedVersion ? undefined : { template: current.id, version: selectedVersion }
  const start = workflowEntry(reference, state.defaults)
  const simulation = simulateWorkflow(graph, input, roleIds, start)
  const issue = simulation.issue
  const isDefault = selectedVersion === state.defaultWorkflow?.version && current.id === state.defaultWorkflow?.template
  const change = (value: Partial<WorkflowEdit>) => {
    if (disabled || (current.disabled && value.template !== null && edit.template !== null)) return
    setSelected(current.id)
    setDraft({ ...edit, ...value })
    setSaved(false)
    clearFailure()
  }
  const changeGraph = (updates: Partial<WorkflowDefinition>) => { change({ definition: { ...graph, ...updates } }) }
  const open = (id: WorkflowId, keepFocus = false) => {
    setSelected(id)
    if (!keepFocus) {
      setFocus('')
      setInput({ ...input, fail: [] })
    }
    setDraft(undefined)
    setVersion(undefined)
    clearFailure()
    setSaved(false)
  }
  const create = (clone: boolean) => {
    const sample = starterWorkflows().find(value => value.id === 'research')
    const definition = clone ? graph : sample?.versions[0]?.definition ?? graph
    change({ template: null, revision: 0, name: '', definition: structuredClone(definition) })
    setFocus('')
    setInput({ ...input, fail: [] })
  }
  const save = (publish: boolean) => {
    const nodes = graph.nodes.map(node => ({ ...node, deniedTools: node.deniedTools?.map(name => name.trim()).filter(Boolean) }))
    action(() => commands.saveWorkflow({ ...edit, definition: { ...graph, nodes }, publish }), (id) => {
      open(id, true)
      setSaved(true)
    })
  }
  const insert = () => {
    let count = graph.nodes.length + 1
    while (graph.nodes.some(value => value.id === `task-${count}`)) count++
    const id = `task-${count}`
    const added: WorkflowNode = { id, name: `${t('flowNode')} ${count}`, kind: 'agent', stage: 'development',
      documents: [`${id}.md`], workspace: 'primary', approval: 'manual' }
    const next = graph.routes.find(value => value.source === node?.id && value.port === 'pass')
    const routes = graph.routes.filter(value => value !== next)
    if (next) routes.push({ ...next, target: id }, { ...next, source: id })
    changeGraph({ routes, nodes: [...graph.nodes, added] })
    setFocus(id)
  }
  return <div className={css.view} data-expanded={expanded}>
    <header className={css.top}>
      <div className={css.summary}><h2>{t('flowTab')}</h2><p className={css.subtle}>{t('flowHint')}</p></div>
      <div className={css.buttons}>
        <Button variant="outline" disabled={disabled || !!draft} onClick={() => { create(false) }}>{t('flowNew')}</Button>
        <Button variant="outline" disabled={disabled || !!draft} onClick={() => { create(true) }}>{t('flowClone')}</Button>
      </div>
    </header>
    <div className={css.bar}>
      <label className={css.field}>{t('flowSelect')}
        <select value={edit.template ?? ''} disabled={!!draft || busy} onChange={(event) => { open(event.currentTarget.value as WorkflowId) }}>
          {edit.template === null && <option value="">{t('flowNew')}</option>}
          {catalog.map(value => <option key={value.id} value={value.id}>
            {workflowTitle(value, t)}{value.disabled && ` · ${t('flowDisabled')}`}{value.id === state.defaultWorkflow?.template && ` · ${t('flowDefaultMark')}`}
          </option>)}
        </select>
      </label>
      <label className={css.field}>{t('flowVersion')}
        <select disabled={!!draft || busy} value={viewingDraft ? 0 : selectedVersion} onChange={(event) => {
          setVersion(Number(event.currentTarget.value) || undefined)
          setInput({ ...input, fail: [] })
          clearFailure()
          setSaved(false)
          setFocus('')
        }}>
          {(draft || current.draft) && <option value={0}>{t(draft ? 'flowUnsaved' : 'flowDraftVersion')}</option>}
          {current.versions.toReversed().map(entry => <option key={entry.version} value={entry.version}>
            {t('roleVersion', { version: entry.version })}
            {current.id === state.defaultWorkflow?.template && entry.version === state.defaultWorkflow.version && ` · ${t('flowDefaultMark')}`}
          </option>)}
        </select>
      </label>
      <Button variant="outline" disabled={disabled || !!draft || isDefault || !selectedVersion || current.disabled || (!!current.draft && !version)}
        onClick={() => {
          if (selectedVersion) action(() => commands.setDefaultWorkflow({ template: current.id, version: selectedVersion }))
        }}>
        {t('flowDefault')}
      </Button>
      <Button variant="outline" disabled={disabled || !!draft || state.defaultWorkflow?.template === current.id}
        onClick={() => { action(() => commands.disableWorkflow(current.id, !current.disabled)) }}>
        {t(current.disabled ? 'flowEnable' : 'flowDisable')}
      </Button>
    </div>
    <div className={css.bar}>
      <label className={css.field}>{t('flowName')}
        <input value={edit.name} disabled={locked} maxLength={100} onChange={(event) => { change({ name: event.currentTarget.value }) }} />
      </label>
      <Choice value={graph.purpose} disabled={locked} options={{ code: 'flowCode', research: 'flowDocs' }} caption="flowPurpose" t={t}
        change={(purpose) => { changeGraph({ purpose }) }} />
      {draft && <Button variant="outline" disabled={busy} onClick={() => { open(current.id) }}>{t('flowDiscard')}</Button>}
      <Button variant="outline" disabled={locked || !edit.name.trim() || !draft} onClick={() => { save(false) }}>{t('flowSave')}</Button>
      <Button variant="primary" disabled={locked || !edit.name.trim() || !!issue || !viewingDraft}
        onClick={() => { save(true) }}>{t('flowPublish')}</Button>
    </div>
    {issue && <p role="alert" className={css.error}>{t('flowCheck', { issue: t(errors[issue.reason]), node: issue.nodeId || t('flowTab') })}</p>}
    {failure && <p className={css.error} role="alert">{failure}</p>}
    {saved && <p role="status">{t('flowSaved')}</p>}
    <div className={css.editor}>
      {node && <WorkflowCanvas key={`${current.id}-${version ?? 'latest'}-${edit.template ?? 'new'}`}
        graph={graph} selected={node.id} select={setFocus} disabled={locked} expanded={expanded}
        expand={() => { setExpanded(!expanded) }} change={changeGraph} add={insert} t={t} />}
      {node && <aside className={css.inspector} aria-label={t('flowInspector')}>
        <header className={css.top}>
          <h3>{t('flowInspector')}</h3>
          <Button size="sm" variant="outline" disabled={locked || node.kind === 'start' || node.kind === 'end'} onClick={() => {
            changeGraph({ nodes: graph.nodes.filter(value => value !== node).map(value =>
              value.pair === node.id ? { ...value, pair: undefined } : value),
            routes: graph.routes.filter(value => value.source !== node.id && value.target !== node.id) })
            if (input.fail.includes(node.id)) setInput({ ...input, fail: [] })
            setFocus('')
          }}>{t('flowRemove')}</Button>
        </header>
        <label className={css.field}>{t('flowSelectNode')}
          <select value={node.id} onChange={(event) => { setFocus(event.currentTarget.value) }}>
            {graph.nodes.map(value => <option value={value.id} key={value.id}>{nodeTitle(value, t)} · {value.id}</option>)}
          </select>
        </label>
        <fieldset disabled={locked} className={css.properties}>
          <RouteFields node={node} graph={graph} t={t} update={(routes) => { changeGraph({ routes }) }} />
          <NodeFields node={node} graph={graph} state={state} commands={commands} t={t} update={(fields) => {
            const nodes = graph.nodes.map(value => value === node ? { ...node, ...fields } : value)
            const routes = fields.kind ? graph.routes.filter(value => value.source !== node.id) : graph.routes
            changeGraph({ nodes, routes })
          }} />
        </fieldset>
      </aside>}
      <section className={css.simulation} aria-label={t('flowPreview')}>
        <header className={css.top}>
          <h3>{t('flowPreview')}</h3>
          {!issue && <span className={css.outcome} data-complete={simulation.completed}>
            {t(simulation.completed ? 'flowComplete' : 'flowStopped')}
          </span>}
        </header>
        <p className={css.subtle}>{t('flowPreviewHint')}</p>
        {start && <p className={css.subtle}>{t('flowSkipAnalysis')}</p>}
        <div className={css.checks}>
          <Checkbox label={t('flowRepo')} checked={input.repository} onChange={(repository) => { setInput({ ...input, repository }) }} />
          <Checkbox label={t('flowRelated')} checked={input.related} onChange={(related) => { setInput({ ...input, related }) }} />
          <Checkbox label={t('flowCriteria')} checked={input.criteria} onChange={(criteria) => { setInput({ ...input, criteria }) }} />
          <Checkbox label={t('flowPriority')} checked={input.priority === 'high'}
            onChange={(high) => { setInput({ ...input, priority: high ? 'high' : 'normal' }) }} />
        </div>
        <label className={css.field}>{t('flowFail')}
          <select value={input.fail[0] ?? ''} onChange={(event) => { setInput({ ...input, fail: [event.currentTarget.value].filter(Boolean) }) }}>
            <option value="">{t('select')}</option>
            {graph.nodes.filter(workNode).map(value => <option key={value.id} value={value.id}>{nodeTitle(value, t)}</option>)}
          </select>
        </label>
        {issue ? <p className={css.subtle}>{t('flowInvalidPreview')}</p> :
          <ol className={css.trace}>{simulation.steps.map((id, index) => {
            const entry = graph.nodes.find(value => value.id === id)
            return <li className={css.traceStep} key={index}>
              <button type="button" aria-pressed={id === node?.id} onClick={() => { setFocus(id) }}>
                {entry ? nodeTitle(entry, t) : id}
              </button>
            </li>
          })}</ol>}
      </section>
    </div>
  </div>
}
