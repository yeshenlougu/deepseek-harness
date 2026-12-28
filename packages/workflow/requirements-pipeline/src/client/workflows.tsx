/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Each field targets its current template, node or route. */
/** Published workflow selection and node editor for the owner's profile. */
import { useState } from 'react'
import { Button, Checkbox } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ModelPicker } from './role-settings.tsx'
import { simulateWorkflow, starterWorkflows, validateGraph, workNode } from '../graph.ts'
import type {
  ActiveStage, EvidenceKind, PipelineState, SimulationInput, WorkflowDefinition, WorkflowEdit, WorkflowId, WorkflowNode,
  WorkflowReference, WorkflowRoute, WorkflowTemplate,
} from '../types.ts'
import { stages, usePipelineAction } from './view.ts'
import type { Commands, T, View } from './view.ts'
import type { Key } from './locale.ts'
import css from './workflows.module.css'

const kinds = {
  start: 'flowStart', agent: 'flowAgent', discussion: 'flowChat', human: 'flowHuman', condition: 'flowCondition',
  split: 'flowSplit', join: 'flowJoin', end: 'flowEnd',
} as const
const ports = { pass: 'flowPass', return: 'flowReturn', yes: 'flowYes', no: 'flowNo', branch: 'flowBranch' } as const
const checks = { tests: 'flowTest', commit: 'flowCommit', 'pull-request': 'flowPR', checks: 'flowCI' } as const
const conditions = {
  'has-repository': 'flowRepo', 'has-related': 'flowRelated', 'has-criteria': 'flowCriteria', 'high-priority': 'flowPriority',
} as const
const workspaces = { none: 'flowNone', primary: 'repository', all: 'flowAll', related: 'flowOne' } as const
const errors = {
  identity: 'flowIdentity', endpoints: 'flowEndpoints', binding: 'flowBinding', workspace: 'flowWorkspace', document: 'flowFiles',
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

function nodeTitle(node: WorkflowNode, t: T): string {
  if (node.id !== node.name) return node.name
  if (node.id === 'related') return t('flowOne')
  if (node.stage && node.stage === node.id) return t(node.stage)
  return t(kinds[node.kind])
}

/** Pick an enabled version without altering the profile default.
 * @param props - Current selection, update action, profile and labels.
 * @returns Versioned workflow selector.
 */
export function WorkflowPicker({ state, t, selected, change }: {
  state: Pick<PipelineState, 'workflows' | 'defaultWorkflow'>
  t: T
  selected: WorkflowReference | undefined
  change: (value: WorkflowReference) => void
}) {
  const versions = state.workflows?.filter(workflow => !workflow.disabled).flatMap(workflow =>
    workflow.versions.toReversed().map(({ version }) => ({ template: workflow.id, version, name: workflowTitle(workflow, t) }))) ?? []
  if (!versions.length) return null
  const value = selected ?? state.defaultWorkflow
  return <label className={css.field}>{t('flowChoose')}
    <select value={versions.findIndex(entry => value?.template === entry.template && value.version === entry.version)}
      onChange={(event) => {
        const entry = versions[Number(event.currentTarget.value)]
        if (entry) change({ template: entry.template, version: entry.version })
      }}>
      {versions.map((entry, index) => <option key={index} value={index}>
        {t('flowShownVersion', { name: entry.name, version: entry.version })}
      </option>)}
    </select>
  </label>
}

function Choice<Value extends string>({ caption, options, value, change, t }: {
  caption: Key
  options: Readonly<Record<Value, Key>>
  value: Value
  change: (value: Value) => void
  t: T
}) {
  const keys = Object.keys(options) as Value[]
  return <label className={css.field}>{t(caption)}
    <select value={value} onChange={(event) => {
      const selected = keys.find(key => key === event.currentTarget.value)
      if (selected) change(selected)
    }}>{keys.map(key => <option key={key} value={key}>{t(options[key])}</option>)}</select>
  </label>
}

function NodeFields({ node, graph, update, t, state, commands }: {
  state: PipelineState
  commands: Commands
  node: WorkflowNode
  graph: WorkflowDefinition
  update: (fields: Partial<WorkflowNode>) => void
  t: T
}) {
  const executable = node.kind === 'agent' || node.kind === 'discussion'
  const evidence = node.evidence ?? []
  const changeKind = (kind: WorkflowNode['kind']) => {
    const next: Partial<WorkflowNode> = {
      kind, stage: undefined, workspace: undefined, condition: undefined, pair: undefined, documents: undefined, approval: undefined,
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
      {node.kind === 'condition' && <Choice caption="flowPredicate" options={conditions} value={node.condition ?? 'has-repository'}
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
    {executable && <>
      <label className={css.field}>{t('roleProfileSelect')}
        <select value={node.role ?? ''} onChange={(event) => { update({ role: event.currentTarget.value || undefined }) }}>
          <option value="">{t('flowBuiltIn')}</option>
          {state.roleProfiles?.filter(profile => profile.stage === node.stage && profile.id !== profile.stage).map(profile =>
            <option key={profile.id} value={profile.id}>{profile.name}</option>)}
        </select>
      </label>
      <ModelPicker commands={commands} t={t} value={node.model} node change={(model) => { update({ model }) }} />
      <label className={css.field}>{t('roleDeny')}
        <textarea rows={2} value={node.deniedTools?.join('\n') ?? ''} onChange={(event) => {
          update({ deniedTools: event.currentTarget.value.split('\n') })
        }} />
      </label>
      <label className={css.field}>{t('flowDocNames')}
        <textarea rows={2} value={node.documents?.join('\n') ?? ''} onChange={(event) => { update({ documents: event.currentTarget.value.split('\n') }) }} />
      </label>
      <div className={css.checks}>
        <Checkbox label={t('flowStartAuto')} checked={!!node.automatic} onChange={(automatic) => { update({ automatic }) }} />
        <Checkbox label={t('flowApproveAuto')} checked={node.approval === 'automatic'}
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
  const others = graph.routes.filter(value => value.source !== node.id)
  const outgoing = graph.routes.filter(value => value.source === node.id)
  const options: WorkflowRoute['port'][] = []
  if (node.kind === 'condition') options.push('yes', 'no')
  else if (node.kind === 'split') for (let i = 0; i <= outgoing.length; i++) options.push('branch')
  else {
    options.push('pass')
    if (workNode(node)) options.push('return')
  }
  return <>
    <h3>{t('flowRoutes')}</h3>
    {options.map((port, index) => {
      const current = port === 'branch' ? outgoing[index] : outgoing.find(value => value.port === port)
      return <label key={index} className={css.field}>{t(ports[port])}{port === 'branch' && ` ${index + 1}`}
        <select value={current?.target ?? ''} onChange={(event) => {
          const target = event.currentTarget.value
          const next = outgoing.filter(value => value !== current)
          if (target) next.splice(index, 0, { source: node.id, port, target })
          update([...others, ...next])
        }}>
          <option value="">{t('select')}</option>
          {graph.nodes.filter(value => value !== node && value.kind !== 'start').map(value =>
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
    definition: structuredClone(definition ?? { purpose: 'research', nodes: [], routes: [] }) }
}

/** Edit a selected draft, preview deterministic routes and publish a new immutable version.
 * @param props - Profile workflow catalog, commands and locale.
 * @returns The workflow manager for the profile.
 */
export function Workflows({ state, commands, t, readOnly }: Pick<View, 'state' | 'commands' | 't'> & { readOnly: boolean }) {
  const catalog = state.workflows ?? []
  const [selected, setSelected] = useState<WorkflowId>()
  const current = catalog.find(value => value.id === (selected ?? state.defaultWorkflow?.template)) ?? catalog[0]
  const [draft, setDraft] = useState<WorkflowEdit>()
  const [focus, setFocus] = useState('')
  const [input, setInput] = useState<SimulationInput>({ repository: true, related: true, criteria: true, priority: 'normal', fail: [] })
  const [version, setVersion] = useState<number>()
  const [saved, setSaved] = useState(false)
  const { action, busy, failure, clearFailure } = usePipelineAction(t)
  if (!current) return null
  const edit = draft ?? editorValue(current, version)
  const graph = edit.definition
  const node = graph.nodes.find(value => value.id === focus) ?? graph.nodes[0]
  const disabled = busy || readOnly
  const roleIds = state.roleProfiles?.map(role => role.id) ?? []
  const issue = validateGraph(graph, roleIds)
  const simulation = simulateWorkflow(graph, input, roleIds)
  const selectedVersion = version ?? current.versions.at(-1)?.version
  const isDefault = selectedVersion === state.defaultWorkflow?.version && current.id === state.defaultWorkflow?.template
  const change = (value: Partial<WorkflowEdit>) => {
    if (disabled || (current.disabled && value.template !== null && edit.template !== null)) return
    setDraft({ ...edit, ...value })
    setSaved(false)
    clearFailure()
  }
  const changeGraph = (updates: Partial<WorkflowDefinition>) => { change({ definition: { ...graph, ...updates } }) }
  const open = (id: WorkflowId) => {
    setSelected(id)
    setFocus('')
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
  }
  const save = (publish: boolean) => {
    const nodes = graph.nodes.map(node => ({ ...node, deniedTools: node.deniedTools?.map(name => name.trim()).filter(Boolean) }))
    action(() => commands.saveWorkflow({ ...edit, definition: { ...graph, nodes }, publish }), (id) => {
      open(id)
      setSaved(true)
    })
  }
  const insert = () => {
    let count = graph.nodes.length + 1
    while (graph.nodes.some(value => value.id === `task-${count}`)) count++
    const id = `task-${count}`
    const added: WorkflowNode = { id, name: t('flowNode') + ' ' + count, kind: 'agent', stage: 'development',
      documents: [`${id}.md`], workspace: 'primary', approval: 'manual' }
    const next = graph.routes.find(value => value.source === node?.id && value.port === 'pass')
    const routes = graph.routes.filter(value => value !== next)
    if (next) routes.push({ ...next, target: id }, { ...next, source: id })
    changeGraph({ routes, nodes: [...graph.nodes, added] })
    setFocus(id)
  }
  return <div className={css.view}>
    <header className={css.top}>
      <div className={css.summary}><h2>{t('flowTab')}</h2><p className={css.subtle}>{t('flowHint')}</p></div>
      <div className={css.buttons}>
        <Button variant="outline" disabled={disabled || !!draft} onClick={() => { create(false) }}>{t('flowNew')}</Button>
        <Button variant="outline" disabled={disabled || !!draft} onClick={() => { create(true) }}>{t('flowClone')}</Button>
      </div>
    </header>
    <div className={css.bar}>
      <label className={css.field}>{t('flowSelect')}
        <select value={current.id} disabled={!!draft || busy} onChange={(event) => { open(event.currentTarget.value as WorkflowId) }}>
          {catalog.map(value => <option key={value.id} value={value.id}>
            {workflowTitle(value, t)}{value.disabled && ` · ${t('flowDisabled')}`}{value.id === state.defaultWorkflow?.template && ` · ${t('flowDefaultMark')}`}
          </option>)}
        </select>
      </label>
      <label className={css.field}>{t('flowVersion')}
        <select disabled={!!draft || busy} value={version ?? (current.draft ? 0 : selectedVersion)} onChange={(event) => {
          setVersion(Number(event.currentTarget.value) || undefined)
          setFocus('')
        }}>
          {current.draft && <option value={0}>{t('pipelineDraft')}</option>}
          {current.versions.toReversed().map(entry => <option key={entry.version} value={entry.version}>{t('roleVersion', { version: entry.version })}</option>)}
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
        <input value={edit.name} maxLength={100} onChange={(event) => { change({ name: event.currentTarget.value }) }} />
      </label>
      <Choice value={graph.purpose} options={{ code: 'flowCode', research: 'flowDocs' }} caption="flowPurpose" t={t}
        change={(purpose) => { changeGraph({ purpose }) }} />
      {draft && <Button variant="outline" disabled={busy} onClick={() => { open(current.id) }}>{t('flowDiscard')}</Button>}
      <Button variant="outline" disabled={disabled || !edit.name.trim() || !draft} onClick={() => { save(false) }}>{t('flowSave')}</Button>
      <Button variant="primary" disabled={disabled || !edit.name.trim() || !!issue || (!draft && !current.draft)}
        onClick={() => { save(true) }}>{t('flowPublish')}</Button>
    </div>
    {issue && <p role="alert" className={css.error}>{t('flowCheck', { issue: t(errors[issue.reason]), node: issue.nodeId || t('flowTab') })}</p>}
    {failure && <p className={css.error} role="alert">{failure}</p>}
    {saved && <p role="status">{t('flowSaved')}</p>}
    <div className={css.editor}>
      <div className={css.panel}>
        <h3>{t('flowNodes')}</h3>
        <div className={css.list}>
          {graph.nodes.map(value => <button className={css.node} key={value.id} aria-pressed={node === value}
            onClick={() => { setFocus(value.id) }}>
            <strong>{nodeTitle(value, t)}</strong><small>{value.id} · {t(kinds[value.kind])}</small>
          </button>)}
        </div>
        <Button variant="outline" disabled={disabled || graph.nodes.length >= 50} onClick={insert}>{t('flowAdd')}</Button>
      </div>
      {node && <div className={css.panel}>
        <header className={css.top}><h3>{nodeTitle(node, t)}</h3>
          <Button size="sm" variant="outline" disabled={disabled || node.kind === 'start' || node.kind === 'end'} onClick={() => {
            changeGraph({ nodes: graph.nodes.filter(value => value !== node),
              routes: graph.routes.filter(value => value.source !== node.id && value.target !== node.id) })
            setFocus('')
          }}>{t('flowRemove')}</Button>
        </header>
        <NodeFields node={node} graph={graph} state={state} commands={commands} t={t} update={(fields) => {
          const nodes = graph.nodes.map(value => value === node ? { ...node, ...fields } : value)
          const routes = fields.kind ? graph.routes.filter(value => value.source !== node.id) : graph.routes
          changeGraph({ nodes, routes })
        }} />
        <RouteFields node={node} graph={graph} t={t} update={(routes) => { changeGraph({ routes }) }} />
      </div>}
      <aside className={css.panel}>
        <h3>{t('flowPreview')}</h3>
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
        <ol>{simulation.steps.map((id, index) => {
          const entry = graph.nodes.find(value => value.id === id)
          return <li key={index}>{entry ? nodeTitle(entry, t) : id}</li>
        })}</ol>
        <strong>{t(simulation.completed ? 'flowComplete' : 'flowStopped')}</strong>
      </aside>
    </div>
  </div>
}
