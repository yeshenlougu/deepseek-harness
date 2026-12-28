import { expect, it } from 'vitest'
import { automaticMilestones } from '../src/milestones.ts'
import { stateSchema, workflowDiagramSchema } from '../src/storage.ts'
import type { WorkflowDiagram } from '../src/types.ts'
import { initialState } from '../src/workflow.ts'
import { workflowLimits } from '../src/workflow-files.ts'
import { allowsStageAutomation, initialWorkflowDiagram, validateWorkflowDiagram, type WorkflowDiagramIssue } from '../src/workflow-diagram.ts'

function namedDiagram(): WorkflowDiagram {
  const diagram = initialWorkflowDiagram()
  return { ...diagram, nodes: diagram.nodes.map(node => ({ ...node, name: node.id })) }
}

it('derives a fresh seven-milestone starter from the production routes', () => {
  const diagram = initialWorkflowDiagram()
  expect(diagram.nodes.map(node => node.id)).toEqual(['analysis', 'design', 'development', 'audit', 'acceptance', 'done', 'rework'])
  expect(diagram).toMatchObject({ start: 'analysis', end: 'done' })
  expect(diagram.nodes.map(node => node.roleStages)).toEqual([
    ['analysis'], ['design'], ['development'], ['audit'], ['acceptance'], [], ['rework'],
  ])
  expect(diagram.nodes.every(node => node.name === '')).toBe(true)
  expect(diagram.nodes.find(node => node.id === 'rework')!.y).toBeGreaterThan(diagram.nodes[0]!.y)
  const destinations = (outcome: 'pass' | 'return') => Object.fromEntries(diagram.routes.filter(route => route.outcome === outcome)
    .map(({ source, target }) => [source, target]))
  expect(destinations('pass')).toEqual({ analysis: 'design', design: 'development', development: 'audit', rework: 'audit',
    audit: 'acceptance', acceptance: 'done' })
  expect(destinations('return')).toEqual({ audit: 'rework', acceptance: 'rework' })
  diagram.nodes[0]!.roleStages.pop()
  diagram.routes.pop()
  expect(initialWorkflowDiagram().nodes[0]!.roleStages).toEqual(['analysis'])
  expect(initialWorkflowDiagram().routes).toHaveLength(8)
})

it('round-trips profile layouts and accepts legacy profiles without a saved diagram', () => {
  const initial = initialState()
  expect(stateSchema.parse(initial)).not.toHaveProperty('workflowDiagram')
  const workflowDiagram = namedDiagram()
  workflowDiagram.nodes[0]!.name = ' Summary '
  workflowDiagram.nodes[0]!.x = -workflowLimits.maxCoordinate
  workflowDiagram.nodes[0]!.y = 0.5
  expect(stateSchema.safeParse({ ...initial, workflowDiagram }).success).toBe(false)
  const state = stateSchema.parse({ ...initial, version: 2, workflowDiagram })
  expect(state.workflowDiagram).toEqual({ ...workflowDiagram, nodes: [
    { ...workflowDiagram.nodes[0], name: 'Summary' }, ...workflowDiagram.nodes.slice(1),
  ] })
  expect(stateSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(state)
  expect(workflowDiagramSchema.safeParse({ ...workflowDiagram, routes: [{ source: 'analysis', target: 'done', outcome: 'retry' }] }).success).toBe(false)
  expect(workflowDiagramSchema.safeParse({ ...workflowDiagram, nodes: [
    { ...workflowDiagram.nodes[0], roleStages: ['done'] }, ...workflowDiagram.nodes.slice(1),
  ] }).success).toBe(false)
})

it('uses the built-in automation policy for legacy layouts and persists explicit overrides', () => {
  const legacy = namedDiagram()
  expect(automaticMilestones.filter(stage => allowsStageAutomation(legacy, stage))).toEqual(['analysis', 'development', 'audit', 'rework'])
  legacy.nodes[0]!.automatic = false
  const state = stateSchema.parse({ ...initialState(), version: 2, workflowDiagram: legacy })
  expect(state.workflowDiagram?.nodes[0]?.automatic).toBe(false)
  expect(allowsStageAutomation(state.workflowDiagram, 'analysis')).toBe(false)
  expect(allowsStageAutomation(state.workflowDiagram, 'audit')).toBe(true)
  const malformed = { ...legacy, nodes: [{ ...legacy.nodes[0], automatic: 'off' }, ...legacy.nodes.slice(1)] }
  expect(workflowDiagramSchema.safeParse(malformed).success).toBe(false)
})

it('applies a custom node setting to its bound stage unless the built-in node has an explicit setting', () => {
  const diagram = namedDiagram()
  diagram.nodes.push({ id: 'release-review', name: 'Release review', roleStages: ['acceptance'], x: 10, y: 200, automatic: true })
  expect(workflowDiagramSchema.safeParse(diagram).success).toBe(true)
  expect(allowsStageAutomation(diagram, 'acceptance')).toBe(true)
  diagram.nodes.find(node => node.id === 'acceptance')!.automatic = false
  expect(allowsStageAutomation(diagram, 'acceptance')).toBe(false)
})

it('allows disconnected milestones and return loops that can still finish via pass routes', () => {
  const diagram = namedDiagram()
  diagram.nodes.push({ id: 'backup', name: '备用节点', roleStages: ['analysis'], x: 10, y: 200 })
  expect(validateWorkflowDiagram(diagram)).toBeUndefined()
  expect(workflowDiagramSchema.safeParse(diagram).success).toBe(true)
})

const invalidDrafts: [string, WorkflowDiagramIssue, (draft: WorkflowDiagram) => void][] = [
  ['oversized node set', { reason: 'nodes' }, (draft) => { draft.nodes = Array.from({ length: workflowLimits.maxNodes + 1 }, () => draft.nodes[0]!) }],
  ['oversized route set', { reason: 'routes' }, (draft) => { draft.routes = Array.from({ length: workflowLimits.maxRoutes + 1 }, () => draft.routes[0]!) }],
  ['duplicate node IDs', { reason: 'nodeId', nodeId: 'analysis' }, (draft) => { draft.nodes[1]!.id = 'analysis' }],
  ['unsafe node ID', { reason: 'nodeId', nodeId: 'a b' }, (draft) => { draft.nodes[0]!.id = 'a b' }],
  ['blank milestone name', { reason: 'nodeName', nodeId: 'analysis' }, (draft) => { draft.nodes[0]!.name = ' ' }],
  ['overlong milestone name', { reason: 'nodeName', nodeId: 'analysis' }, (draft) => { draft.nodes[0]!.name = '长'.repeat(workflowLimits.maxNameLength + 1) }],
  ['duplicate role reference', { reason: 'roleStages', nodeId: 'analysis' }, (draft) => { draft.nodes[0]!.roleStages.push('analysis') }],
  ['nonfinite coordinates', { reason: 'position', nodeId: 'analysis' }, (draft) => { draft.nodes[0]!.y = Infinity }],
  ['out-of-range coordinates', { reason: 'position', nodeId: 'analysis' }, (draft) => { draft.nodes[0]!.x = workflowLimits.maxCoordinate + 1 }],
  ['same start and end', { reason: 'endpoints' }, (draft) => { draft.start = draft.end }],
  ['missing end node', { reason: 'endpoints' }, (draft) => { draft.end = 'missing' }],
  ['missing route destination', { reason: 'route', nodeId: 'analysis' }, (draft) => { draft.routes[0]!.target = 'missing' }],
  ['route from the terminal milestone', { reason: 'route', nodeId: 'done' }, (draft) => { draft.routes.push({ source: 'done', target: 'analysis', outcome: 'return' }) }],
  ['return to the same milestone', { reason: 'route', nodeId: 'analysis' }, (draft) => { draft.routes.push({ source: 'analysis', target: 'analysis', outcome: 'return' }) }],
  ['two connections for one outcome', { reason: 'duplicateRoute', nodeId: 'audit' }, (draft) => { draft.routes.push({ source: 'audit', target: 'design', outcome: 'return' }) }],
  ['a pass cycle', { reason: 'passCycle', nodeId: 'analysis' }, (draft) => { draft.routes.find(route => route.source === 'design')!.target = 'analysis' }],
  ['a blocked branch reachable only by return', { reason: 'missingPass', nodeId: 'rework' }, (draft) => { draft.routes = draft.routes.filter(route => route.source !== 'rework') }],
]

it.each(invalidDrafts)('refuses %s in legacy profile records', (_label, issue, mutate) => {
  const diagram = namedDiagram()
  mutate(diagram)
  expect(validateWorkflowDiagram(diagram)).toEqual(issue)
  expect(stateSchema.safeParse({ ...initialState(), version: 2, workflowDiagram: diagram }).success).toBe(false)
})

it('refuses pass cycles even among disconnected milestones', () => {
  const diagram = namedDiagram()
  for (const id of ['first', 'second']) diagram.nodes.push({ id, name: id, roleStages: [], x: 0, y: 0 })
  diagram.routes.push({ source: 'first', target: 'second', outcome: 'pass' }, { source: 'second', target: 'first', outcome: 'pass' })
  expect(validateWorkflowDiagram(diagram)).toEqual({ reason: 'passCycle', nodeId: 'first' })
})
