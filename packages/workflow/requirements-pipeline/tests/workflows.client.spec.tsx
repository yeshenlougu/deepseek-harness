// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { en } from '../src/client/locale.ts'
import { Workflows } from '../src/client/workflows.tsx'
import { connect } from '../src/client/workflow-editor.ts'
import { nodeWidth, outputPoint, placeNodes } from '../src/client/workflow-layout.ts'
import { initialState } from './profile.client.ts'
import { simulateWorkflow, standardWorkflow } from '../src/graph.ts'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { T } from '../src/client/view.ts'
import type { PipelineState, WorkflowDefinition, WorkflowEdit, WorkflowId } from '../src/types.ts'

afterEach(cleanup)

const t: T = (key, params) => en[key].replace(/\{(\w+)\}/gu, (token, name: string) => String(params?.[name] ?? token))
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const input = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name })
const select = (name: string) => screen.getByRole<HTMLSelectElement>('combobox', { name })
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
  expect(select(en.flowSelectNode).value).toBe('design')
  expect(input(en.flowOutput).value).toBe('design.md')
  change(input(en.flowOutput), 'handoff.md')
  expect(screen.queryByLabelText(en.flowStartAuto)).toBeNull()
  expect(screen.getByText(en.flowDesignHelp)).toBeTruthy()
  fireEvent.click(check(en.flowApproveAuto))
  change(select(en.flowReturn), 'analysis')
  change(select(en.flowFail), 'design')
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

it('validates routing and filenames, retains rejected edits and discards them only on request', async () => {
  const { save } = editor()
  save.mockResolvedValueOnce({ ok: false, error: new RemoteError('requirementsPipeline/refused', 'Stale', { reason: 'documentChanged' }) })
  fireEvent.click(node('analysis'))
  change(select(en.flowPass), '')
  expect(button(en.flowPublish).disabled).toBe(true)
  expect(trace()).toEqual([])
  expect(screen.getByRole('alert').textContent).toContain(en.flowRouteError)
  change(select(en.flowPass), 'design')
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
  expect(select(en.flowCompletion).value).toBe('')
  change(select(en.flowCompletion), 'acceptance')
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

it('keeps inspection and simulation available on a stale profile while blocking all edits', () => {
  const { save } = editor(initialState(), true)
  fireEvent.click(node('audit'))
  expect(select(en.flowSelectNode).value).toBe('audit')
  expect(input(en.flowOutput).matches(':disabled')).toBe(true)
  expect(button(en.flowAdd).disabled).toBe(true)
  expect(button(en.flowPublish).disabled).toBe(true)
  change(select(en.flowFail), 'audit')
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
  change(select(en.flowSelect), 'multi-repo')
  fireEvent.click(node('split'))
  expect(select(en.flowPair).value).toBe('join')
  expect(select(en.flowBranch + ' 2').value).toBe('related')
  change(select(en.flowBranch + ' 2'), '')
  expect(button(en.flowPublish).disabled).toBe(true)
  change(select(en.flowBranch + ' 2'), 'related')
  expect(button(en.flowPublish).disabled).toBe(false)
})
