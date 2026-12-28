import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { beginWorkflow, routeDecision, simulateWorkflow, starterWorkflows, validateGraph } from '../src/graph.ts'
import { definitionSchema } from '../src/graph-storage.ts'
import { advance, canAutoReturn, decide, decisionFor, initialState, openReview, reserve, reviewHuman } from '../src/workflow.ts'
import { pinWorkflow, saveWorkflow, selectedWorkflow } from '../src/workflows.ts'
import type { RepositoryId, Requirement, RequirementId, SimulationInput } from '../src/types.ts'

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

function sampleItem(): Requirement {
  return { id: randomUUID() as RequirementId, title: 'Graph', description: '', repo: randomUUID() as RepositoryId,
    tasks: [{ title: 'Build', criteria: 'Compiles' }], stage: 'analysis', visit: 1, automaticMilestones: [], block: '', feedback: '' }
}

it('executes a conditional node and stops at a human decision with no fabricated Agent run', () => {
  const state = initialState()
  const definition = graph('research')
  definition.nodes.push({ id: 'choose', kind: 'condition', condition: 'has-repository', name: 'Select' })
  definition.routes[0]!.target = 'choose'
  definition.routes.push({ source: 'choose', port: 'yes', target: 'review' }, { source: 'choose', port: 'no', target: 'analysis' })
  const id = saveWorkflow(state, { name: 'Conditional', revision: 0, template: null, definition, publish: true })
  const item = sampleItem()
  state.requirements.push(item)
  pinWorkflow(state, item, { template: id, version: 1 })
  expect(item.stage).toBe('acceptance')
  expect(() => reserve(state, item, 'chat', '', null)).toThrow('owner review')
  reviewHuman(state, item, true, 'Read the findings')
  expect(item.stage).toBe('done')
  expect(state.runs).toEqual([])
  expect(item.workflow?.nodes[0]).toMatchObject({ actor: 'owner', reason: 'Read the findings', status: 'approved' })
  expect(simulateWorkflow(definition, input).steps).toEqual(['review', 'done'])
  expect(simulateWorkflow(definition, { ...input, repository: false }).steps).toEqual(['analysis', 'review', 'done'])
})

it('limits automatic returns to two explicit failures per node across new visits', () => {
  const state = initialState()
  const definition = graph('quick-fix')
  const audit = definition.nodes.find(node => node.id === 'audit')!
  audit.autoRework = true
  const id = saveWorkflow(state, { name: 'Repair', revision: 0, template: null, definition, publish: true })
  const item = sampleItem()
  state.requirements.push(item)
  pinWorkflow(state, item, { template: id, version: 1 })
  for (let attempt = 0; attempt < 3; attempt++) {
    const work = reserve(state, item, 'run', '', null).run
    work.status = 'success'
    work.stageResult = { verdict: 'pass', summary: 'Build passed', tests: [], criteria: [{ index: 1, verdict: 'pass', evidence: 'Build log' }] }
    openReview(work)
    advance(state, item, true)
    const run = reserve(state, item, 'run', '', null).run
    run.status = 'success'
    openReview(run)
    expect(canAutoReturn(state, item, run)).toBe(false)
    run.stageResult = { verdict: 'fail', summary: 'Build failed', tests: [], criteria: [] }
    expect(canAutoReturn(state, item, run)).toBe(attempt < 2)
    if (attempt < 2) decide(state, item, decisionFor(run, 'return', 'Fix build'), 'automatic')
  }
  expect(item.stage).toBe('audit')
  expect(item.workflow?.reworks).toEqual([{ nodeId: 'audit', count: 2 }])
  expect(state.runs.at(-1)?.approval).toBe('pending')
})
