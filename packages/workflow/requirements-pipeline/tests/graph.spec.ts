import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { beginWorkflow, routeDecision, simulateWorkflow, starterWorkflows, validateGraph } from '../src/graph.ts'
import { definitionSchema } from '../src/graph-storage.ts'
import { initialState } from '../src/workflow.ts'
import { pinWorkflow, saveWorkflow, selectedWorkflow } from '../src/workflows.ts'
import type { Requirement, RequirementId, SimulationInput } from '../src/types.ts'

const input: SimulationInput = { repository: true, related: true, criteria: true, priority: 'normal', fail: [] }
const template = (id: string) => starterWorkflows().find(value => value.id === id)!
const graph = (id: string) => template(id).versions[0]!.definition

it.each(['standard', 'quick-fix', 'multi-repo', 'research'])('executes every starter path to the configured terminal in %s', (id) => {
  const definition = graph(id)
  expect(validateGraph(definition)).toBeUndefined()
  const result = simulateWorkflow(definition, input)
  expect(result.completed).toBe(true)
  expect(result.steps.at(-1)).toBe('done')
  if (id !== 'research') expect(result.steps.slice(-3)).toEqual(['audit', 'acceptance', 'done'])
})

it('rejects unreachable nodes, arbitrary conditions, invalid scopes, missing roles and incomplete delivery paths', () => {
  const skip = graph('quick-fix')
  skip.routes.find(route => route.source === 'development')!.target = 'acceptance'
  expect(validateGraph(skip)?.reason).toBe('delivery')
  const nested = graph('multi-repo')
  nested.routes.find(route => route.source === 'related')!.target = 'audit'
  expect(validateGraph(nested)?.reason).toBe('pair')
  const unknown = graph('research')
  unknown.nodes[1]!.role = 'missing'
  expect(validateGraph(unknown)?.reason).toBe('binding')
  const disconnected = graph('research')
  disconnected.nodes.push({ kind: 'human', stage: 'design', id: 'extra', name: 'Extra' })
  disconnected.routes.push({ source: 'extra', target: 'done', port: 'pass' })
  expect(validateGraph(disconnected)?.reason).toBe('unreachable')
  const cycle = graph('research')
  cycle.routes.find(edge => edge.source === 'review' && edge.port === 'pass')!.target = 'analysis'
  expect(validateGraph(cycle)?.reason).toBe('cycle')
  expect(definitionSchema.safeParse({ ...cycle, nodes: [...cycle.nodes, { id: 'script', name: 'Script', kind: 'script' }] }).success).toBe(false)
  expect(definitionSchema.safeParse({ ...cycle, nodes: [...cycle.nodes,
    { id: 'choice', name: 'Choice', kind: 'condition', condition: 'return true' }] }).success).toBe(false)
})

it('pins a workflow version on creation and refuses stale editors and disabled templates', () => {
  const state = initialState()
  const definition = graph('quick-fix')
  const id = saveWorkflow(state, { name: 'Local', template: null, revision: 0, definition, publish: true })
  const item: Requirement = { id: randomUUID() as RequirementId, title: 'First', description: '', repo: null,
    stage: 'analysis', automaticMilestones: [], visit: 1, tasks: [], block: '', feedback: '' }
  pinWorkflow(state, item, { template: id, version: 1 })
  expect(item.stage).toBe('development')
  const edit = { template: id, name: 'Local', revision: 1, definition: graph('research'), publish: true }
  saveWorkflow(state, edit)
  expect(() => saveWorkflow(state, edit)).toThrow('latest')
  expect(selectedWorkflow(state, item.workflow).graph).toEqual(definition)
  state.workflows!.at(-1)!.disabled = true
  expect(() => selectedWorkflow(state, item.workflow)).toThrow('unavailable')
})

it('routes a bounded branch once and never opens the join after just one arrival', () => {
  const flow = graph('multi-repo')
  const cursor = beginWorkflow(flow, { template: template('multi-repo').id, version: 1 }, input)
  const [first, second] = routeDecision(flow, cursor, cursor.nodes[0]!, input, 'pass')
  expect(routeDecision(flow, cursor, second!, input, 'pass')).toEqual([])
  expect(routeDecision(flow, cursor, second!, input, 'pass')).toEqual([])
  expect(cursor.groups[0]?.arrivals).toHaveLength(1)
  expect(routeDecision(flow, cursor, first!, input, 'pass')).toMatchObject([{ nodeId: 'audit', parents: [2, 3] }])
  expect(cursor.groups[0]?.closed).toBe(true)
})
