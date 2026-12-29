// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { en } from '../src/client/locale.ts'
import { Workflows } from '../src/client/workflows.tsx'
import { ModelPicker } from '../src/client/role-settings.tsx'
import { connect } from '../src/client/workflow-editor.ts'
import { nodeWidth, outputPoint, placeNodes } from '../src/client/workflow-layout.ts'
import { initialState } from './profile.client.ts'
import { simulateWorkflow, standardWorkflow } from '../src/graph.ts'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { Commands, T } from '../src/client/view.ts'
import type { PipelineModel, PipelineState, WorkflowDefinition, WorkflowEdit, WorkflowId } from '../src/types.ts'

afterEach(cleanup)

const t: T = (key, params) => en[key].replace(/\{(\w+)\}/gu, (token, name: string) => String(params?.[name] ?? token))
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const input = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name })
const select = (label: string) => screen.getByRole<HTMLButtonElement>('button', {
  name: name => name.startsWith(label + ' '),
})
const choose = (label: string, name: string) => {
  fireEvent.click(select(label))
  fireEvent.click(screen.getByRole('menuitem', { name }))
}
const node = (id: string) => within(screen.getByRole('region', { name: en.flowCanvas })).getByRole('button', { name: new RegExp(', ' + id + '$', 'u') })
const trace = () => within(screen.getByRole('region', { name: en.flowPreview })).queryAllByRole('listitem').map(value => value.textContent)
const check = (name: string) => screen.getByRole('checkbox', { name })
const change = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } })
const unexpected = async (): Promise<never> => { throw new Error('Unexpected workflow command') }

function editor(state: PipelineState = initialState(), readOnly = false) {
  const save = vi.fn<(edit: WorkflowEdit) => Promise<RemoteResult<WorkflowId>>>()
    .mockResolvedValue({ ok: true, value: standardWorkflow })
  const commands = { saveWorkflow: save, setDefaultWorkflow: unexpected, disableWorkflow: unexpected, modelCatalog: unexpected }
  const view = render(<Workflows t={t} commands={commands} state={state} readOnly={readOnly} />)
  return { ...view, save, commands }
}

it('switches templates and versions through the shared menu without altering the default', () => {
  const state = initialState()
  const standard = state.workflows![0]!
  const quick = state.workflows![1]!
  standard.versions.push({ ...standard.versions[0]!, version: 2, definition: quick.versions[0]!.definition })
  standard.draft = state.workflows![3]!.versions[0]!.definition
  quick.disabled = true
  const { container } = editor(state)
  expect(container.querySelector('select')).toBeNull()
  expect(select(en.flowVersion).textContent).toBe(en.flowDraftVersion)
  choose(en.flowVersion, 'v1 · ' + en.flowDefaultMark)
  expect(trace()[0]).toBe(en.analysis)
  choose(en.flowVersion, 'v2')
  expect(trace()[0]).toBe(en.development)
  choose(en.flowSelect, en.flowQuick + ' · ' + en.flowDisabled)
  expect(select(en.flowKind).matches(':disabled')).toBe(true)
  expect(select(en.flowSelect).disabled).toBe(false)
  choose(en.flowSelect, en.flowStandard + ' · ' + en.flowDefaultMark)
  fireEvent.click(button(en.flowClone))
  expect(select(en.flowSelect).disabled).toBe(true)
  expect(select(en.flowVersion).textContent).toBe(en.flowUnsaved)
  expect(state.defaultWorkflow).toEqual({ template: standard.id, version: 1 })
})

it('filters a long model catalog and keeps saved unavailable selections visible until replaced', async () => {
  const current = { provider: 'local', model: 'standard' }
  const options = Array.from({ length: 10 }, (_, index) => ({
    provider: `demo-${index}`, model: 'shared', name: 'Writer', efforts: [{ id: 'low', name: 'Low' }],
  }))
  const modelCatalog = vi.fn<Commands['modelCatalog']>().mockResolvedValue({
    ok: true, value: { current, options, unavailable: [] },
  })
  const change = vi.fn<(value: PipelineModel | undefined) => void>()
  const props = { commands: { modelCatalog }, change, t, disabled: false }
  const previous = { provider: 'archived', model: 'saved', reasoningEffort: 'custom' }
  const view = render(<ModelPicker {...props} value={previous} />)
  await act(async () => { fireEvent.click(button(en.roleCatalog)) })
  expect(select(en.roleSelectModel).textContent).toBe('archived / saved')
  expect(select(en.roleEffort).textContent).toBe('custom')
  fireEvent.keyDown(select(en.roleSelectModel), { key: 'ArrowDown' })
  const search = await screen.findByRole('searchbox', { name: en.searchOptions })
  fireEvent.change(search, { target: { value: 'missing' } })
  expect(screen.getByText(en.noOptions)).toBeTruthy()
  fireEvent.change(search, { target: { value: 'DEMO-8' } })
  expect(screen.getAllByRole('menuitem')).toHaveLength(1)
  fireEvent.click(screen.getByRole('menuitem', { name: 'demo-8 / Writer · shared' }))
  const next = { provider: 'demo-8', model: 'shared' }
  expect(change).toHaveBeenCalledWith(next)
  view.rerender(<ModelPicker {...props} value={next} />)
  choose(en.roleEffort, 'Low')
  expect(change).toHaveBeenLastCalledWith({ ...next, reasoningEffort: 'low' })
  choose(en.roleSelectModel, en.roleModelDefault + ' · ' + current.model)
  expect(change).toHaveBeenLastCalledWith(undefined)
})

it('uses one draft for keyboard movement, form connections, simulation and publication', async () => {
  const state = initialState()
  const original = structuredClone(state)
  const { save } = editor(state)
  fireEvent.click(button(en.flowExpand))
  const design = node('design')
  const box = design.closest('[data-workflow-node]')!
  const x = Number(box.getAttribute('x'))
  fireEvent.keyDown(design, { key: 'ArrowRight', shiftKey: true })
  expect(Number(box.getAttribute('x'))).toBe(x + 40)
  expect(select(en.flowSelectNode).textContent).toBe(en.design + ' · design')
  expect(input(en.flowOutput).value).toBe('design.md')
  change(input(en.flowOutput), 'handoff.md')
  expect(screen.queryByLabelText(en.flowStartAuto)).toBeNull()
  expect(screen.getByText(en.flowDesignHelp)).toBeTruthy()
  fireEvent.click(check(en.flowApproveAuto))
  choose(en.flowReturn, en.analysis + ' · analysis')
  choose(en.flowFail, en.design)
  expect(trace()).toEqual([en.analysis, en.design, en.analysis, en.design, en.development, en.audit, en.acceptance, en.flowEnd])
  fireEvent.click(button(en.flowCollapse))
  expect(node('design').getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('[data-from="design"][data-to="analysis"][data-outcome="return"]')).toBeTruthy()
  expect(save).not.toHaveBeenCalled()
  fireEvent.click(button(en.flowPublish))
  await screen.findByText(en.flowSaved)
  const edit = save.mock.calls[0]![0]
  expect(edit).toMatchObject({ template: 'standard', revision: 1, publish: true })
  expect(edit.definition.nodes.find(entry => entry.id === 'design')).toMatchObject({
    automatic: false, approval: 'automatic', documents: ['handoff.md'], position: { x: x + 40 },
  })
  expect(simulateWorkflow(edit.definition, { priority: 'normal', repository: true, related: true, criteria: true, fail: ['design'] }).steps)
    .toEqual(['analysis', 'design', 'analysis', 'design', 'development', 'audit', 'acceptance', 'done'])
  expect(state).toEqual(original)
})

it('offers only role-specific bindings, drops incompatible choices and publishes one prompt per operation', async () => {
  const state = initialState()
  state.templates = ['technical-analysis', 'design-chat', 'design-finalize', 'chat-notes', 'report', 'another'].map(id => ({
    id, versions: [{ version: 1, prompt: id }],
  }))
  const chat = { template: 'chat-notes', version: 1 }
  const finalize = { template: 'report', version: 1 }
  state.roleProfiles = [{
    id: 'custom', stage: 'design', name: 'Custom', calls: state.roles.design.calls,
    alternatives: { chat: [chat], finalize: [finalize] }, revision: 1, deniedTools: [],
  }]
  const { save } = editor(state)
  fireEvent.click(node('design'))
  choose(en.roleProfileSelect, 'Custom')
  fireEvent.click(select(en.flowChatPrompt))
  expect(screen.getAllByRole('menuitem').map(entry => entry.textContent)).toEqual([
    t('flowRoleDefault', { template: en.roleDesignChatName }), en.roleDesignChatName + ' · v1', 'chat-notes · v1',
  ])
  fireEvent.click(screen.getByRole('menuitem', { name: 'chat-notes · v1' }))
  choose(en.flowFinalizePrompt, 'report · v1')
  choose(en.roleProfileSelect, en.flowBuiltIn)
  expect(select(en.flowChatPrompt).textContent).toBe(t('flowRoleDefault', { template: en.roleDesignChatName }))
  expect(select(en.flowFinalizePrompt).textContent).toBe(t('flowRoleDefault', { template: en.roleDesignFinalizeName }))
  choose(en.roleProfileSelect, 'Custom')
  choose(en.flowChatPrompt, 'chat-notes · v1')
  choose(en.flowFinalizePrompt, 'report · v1')
  fireEvent.click(node('analysis'))
  choose(en.flowRunPrompt, en.roleAnalysisName + ' · v1')
  choose(en.flowRunPrompt, t('flowRoleDefault', { template: en.roleAnalysisName }))
  fireEvent.click(button(en.flowPublish))
  await screen.findByText(en.flowSaved)
  const nodes = save.mock.calls[0]![0].definition.nodes
  expect(nodes.find(entry => entry.id === 'design')).toMatchObject({ role: 'custom', promptBindings: { chat, finalize } })
  expect(nodes.find(entry => entry.id === 'analysis')?.promptBindings).toBeUndefined()
})

it('offers the role default but excludes older bindings from new node selections', () => {
  const state = initialState()
  state.templates = ['technical-analysis', 'older', 'current'].map(id => ({
    id, versions: [{ version: 1, prompt: id }, { version: 2, prompt: id + ' updated' }],
  }))
  state.roleProfiles = [{ id: 'analysis', stage: 'analysis', name: 'Analysis', revision: 1, deniedTools: [],
    calls: state.roles.analysis.calls, alternatives: { run: [{ template: 'older', version: 1 }, { template: 'current', version: 2 }] } }]
  editor(state)
  fireEvent.click(select(en.flowRunPrompt))
  expect(screen.getAllByRole('menuitem').map(entry => entry.textContent)).toEqual([
    t('flowRoleDefault', { template: en.roleAnalysisName }), 'current · v2',
  ])
})

it('retains a published selection after removal but requires a new choice to republish it', () => {
  const state = initialState()
  const entry = { template: 'removed', version: 1 }
  state.templates = ['technical-analysis', 'removed'].map(id => ({ id, versions: [{ version: 1, prompt: id }] }))
  state.workflows![0]!.versions[0]!.definition.nodes[1]!.promptBindings = { run: entry }
  editor(state)
  expect(select(en.flowRunPrompt).textContent).toBe(t('flowPinnedPrompt', { prompt: 'removed · v1' }))
  expect(screen.queryByRole('alert')).toBeNull()
  change(input(en.flowName), 'Revised')
  expect(screen.getByRole('alert').textContent).toContain(en.flowBinding)
  expect(screen.getByText(en.flowPromptUnavailable)).toBeTruthy()
  expect(button(en.flowPublish).disabled).toBe(true)
  choose(en.flowRunPrompt, t('flowRoleDefault', { template: en.roleAnalysisName }))
  expect(screen.queryByText(en.flowPromptUnavailable)).toBeNull()
  expect(button(en.flowPublish).disabled).toBe(false)
  choose(en.flowRunPrompt, en.roleAnalysisName + ' · v1')
  choose(en.flowRole, en.audit)
  expect(button(en.flowPublish).disabled).toBe(false)
  expect(select(en.flowRunPrompt).textContent).toBe(t('flowRoleDefault', { template: en.roleAnalysisName }))
})

it('validates routing and filenames, retains rejected edits and discards them only on request', async () => {
  const { save } = editor()
  save.mockResolvedValueOnce({ ok: false, error: new RemoteError('requirementsPipeline/refused', 'Stale', { reason: 'documentChanged' }) })
  fireEvent.click(node('analysis'))
  choose(en.flowPass, en.select)
  expect(button(en.flowPublish).disabled).toBe(true)
  expect(trace()).toEqual([])
  expect(screen.getByRole('alert').textContent).toContain(en.flowRouteError)
  choose(en.flowPass, en.design + ' · design')
  change(input(en.flowOutput), '../bad.md')
  expect(button(en.flowPublish).disabled).toBe(true)
  fireEvent.click(button(en.flowResetOutput))
  expect(input(en.flowOutput).value).toBe('analysis.md')
  change(input(en.flowOutput), 'notes.md')
  fireEvent.click(button(en.flowSave))
  expect((await screen.findByRole('alert')).textContent).toBe(en.flowConflict)
  expect(input(en.flowOutput).value).toBe('notes.md')
  expect(save.mock.calls[0]?.[0].publish).toBe(false)
  fireEvent.click(button(en.flowDiscard))
  expect(input(en.flowOutput).value).toBe('analysis.md')
  expect(button(en.flowPublish).disabled).toBe(true)
})

it('retains migrated document IDs and publishes a single optional completion role', async () => {
  const state = initialState()
  const graph = state.workflows![0]!.versions[0]!.definition
  graph.nodes.find(value => value.id === 'design')!.documents = [
    { nodeId: 'shared', name: 'Notes', fileName: 'notes.md' }, { nodeId: 'design', name: 'Handoff', fileName: 'handoff.md' },
  ]
  const { save } = editor(state)
  fireEvent.click(node('design'))
  change(input(t('flowOutputIndex', { number: 1 })), 'summary.md')
  fireEvent.click(node('done'))
  expect(select(en.flowCompletion).textContent).toBe(en.flowUnbound)
  choose(en.flowCompletion, en.acceptance)
  fireEvent.click(check(en.flowStartAuto))
  expect(input(en.flowOutput).value).toBe('completion.md')
  fireEvent.click(button(en.flowPublish))
  await screen.findByText(en.flowSaved)
  const nodes = save.mock.calls[0]![0].definition.nodes
  expect(nodes.find(value => value.id === 'done')).toMatchObject({ completionRole: 'acceptance', automatic: true, documents: ['completion.md'] })
  expect(nodes.find(value => value.id === 'design')?.documents).toEqual([
    { nodeId: 'shared', name: 'Notes', fileName: 'summary.md' }, { nodeId: 'design', name: 'Handoff', fileName: 'handoff.md' },
  ])
})

it('applies a custom completion binding only to the terminal operation and clears it when unbinding', () => {
  const state = initialState()
  const finalize = { template: 'report', version: 1 }
  state.templates.push({ id: finalize.template, versions: [{ version: 1, prompt: 'Report' }] })
  state.roleProfiles = [{ id: 'end-review', stage: 'acceptance', name: 'End review', revision: 1,
    calls: state.roles.acceptance.calls, deniedTools: [], alternatives: { finalize: [finalize] } }]
  editor(state)
  fireEvent.click(node('done'))
  choose(en.flowCompletion, en.acceptance)
  choose(en.roleProfileSelect, 'End review')
  expect(screen.queryByText(en.flowChatPrompt)).toBeNull()
  choose(en.flowFinalizePrompt, 'report · v1')
  expect(button(en.flowPublish).disabled).toBe(false)
  choose(en.flowCompletion, en.flowUnbound)
  expect(screen.queryByText(en.flowFinalizePrompt)).toBeNull()
  expect(button(en.flowPublish).disabled).toBe(false)
})

it('keeps inspection and simulation available on a stale profile while blocking all edits', () => {
  const { save } = editor(initialState(), true)
  fireEvent.click(node('audit'))
  expect(select(en.flowSelectNode).textContent).toBe(en.audit + ' · audit')
  expect(input(en.flowOutput).matches(':disabled')).toBe(true)
  expect(button(en.flowAdd).disabled).toBe(true)
  expect(button(en.flowPublish).disabled).toBe(true)
  choose(en.flowFail, en.audit)
  expect(trace()).toContain(en.rework)
  fireEvent.keyDown(node('audit'), { key: 'ArrowLeft' })
  expect(screen.queryByText(en.flowUnsaved)).toBeNull()
  expect(save).not.toHaveBeenCalled()
})

it('previews the effective entry for a published standard version and the edited graph for a draft', () => {
  const state = initialState()
  state.defaults!.analysis = false
  editor(state)
  expect(trace()[0]).toBe(en.design)
  expect(screen.getByText(en.flowSkipAnalysis)).toBeTruthy()
  fireEvent.click(button(en.flowClone))
  expect(trace()[0]).toBe(en.analysis)
  fireEvent.click(button(en.flowAdd))
  expect(trace()[1]).toMatch(/Node/u)
  change(input(en.flowNodeName), 'Extra step')
  expect(trace()[1]).toBe('Extra step')
  fireEvent.click(button(en.flowDiscard))
  expect(trace()[0]).toBe(en.design)
})

it('places the return task beside the end on a two-column canvas without crossing the end card', () => {
  const graph = initialState().workflows![0]!.versions[0]!.definition
  const layout = placeNodes(graph, 2)
  const rework = layout.find(value => value.id === 'rework')!
  const end = layout.find(value => value.kind === 'end')!
  const audit = layout.find(value => value.id === 'audit')!
  expect(rework.y).toBe(end.y)
  expect(rework.x).toBe(audit.x)
  expect(rework.x).toBeLessThan(end.x)
})

it('pairs a split with its join and edits branches without changing the other branch order', () => {
  const state = initialState()
  const graph = state.workflows!.find(flow => flow.id === 'multi-repo')!.versions[0]!.definition
  const branches = (value: WorkflowDefinition) => value.routes.filter(route => route.port === 'branch').map(route => route.target)
  const route = { source: 'split', port: 'branch', target: 'audit' } as const
  const extra = { ...graph, routes: connect(graph, route) }
  expect(branches(extra)).toEqual(['development', 'related', 'audit'])
  expect(connect(extra, route)).toBe(extra.routes)
  expect(connect(graph, { ...route, target: 'start' })).toBe(graph.routes)
  expect(branches({ ...extra, routes: connect(extra, { ...route, target: 'design' }, 'related') })).toEqual(['development', 'design', 'audit'])
  expect(branches({ ...extra, routes: connect(extra, { ...route, target: '' }, 'audit') })).toEqual(['development', 'related'])
  const layout = placeNodes(graph)
  const slots = new Set(layout.map(value => `${value.x},${value.y}`))
  expect(slots.size).toBe(graph.nodes.length)
  const first = layout.find(value => value.id === 'development')!
  const join = layout.find(value => value.id === 'join')!
  expect(outputPoint(first, 'pass', join).x).toBe(first.x + nodeWidth)
  editor(state)
  choose(en.flowSelect, en.flowParallel)
  fireEvent.click(node('split'))
  expect(select(en.flowPair).textContent).toBe(en.flowJoin)
  expect(select(en.flowBranch + ' 2').textContent).toBe(en.flowOne + ' · related')
  choose(en.flowBranch + ' 2', en.select)
  expect(button(en.flowPublish).disabled).toBe(true)
  choose(en.flowBranch + ' 2', en.flowOne + ' · related')
  expect(button(en.flowPublish).disabled).toBe(false)
})
