import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { beginWorkflow, previewDecision, routeDecision, simulateWorkflow, starterWorkflows, validateGraph } from '../src/graph.ts'
import { archivedDocuments } from '../src/workflow-documents.ts'
import { roleSettingsSchema, stateSchema } from '../src/storage.ts'
import { storeRoleProfile } from '../src/models.ts'
import { definitionSchema } from '../src/graph-storage.ts'
import { advance, automaticTrigger, canAutoReturn, nextAutomatic, decide, decisionFor, initialState, openReview, reserve, reviewHuman } from '../src/workflow.ts'
import { atVisit, pinWorkflow, predecessors, reopenVisit, saveWorkflow, selectedWorkflow } from '../src/workflows.ts'
import type { RepositoryId, Requirement, RequirementId, RoleProfile, SimulationInput } from '../src/types.ts'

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

it('follows a changed role default only for nodes that did not pin the original default', () => {
  const state = initialState()
  const first = state.roles.analysis.calls.run!
  const second = { template: 'audit', version: 1 }
  const profile: RoleProfile = { id: 'analysis', name: 'Analyst', stage: 'analysis', revision: 0,
    calls: { run: first }, alternatives: { run: [second] }, deniedTools: [] }
  storeRoleProfile(state, profile)
  const definition = graph('research')
  const follow = sampleItem()
  const pinned = sampleItem()
  pinWorkflow(state, follow, { template: template('research').id, version: 1 })
  definition.nodes[1]!.promptBindings = { run: first }
  const id = saveWorkflow(state, { name: 'Pinned', template: null, revision: 0, definition, publish: true })
  pinWorkflow(state, pinned, { template: id, version: 1 })
  storeRoleProfile(state, { ...profile, revision: 1, calls: { run: second }, alternatives: { run: [first] } })
  const inherited = reserve(state, follow, 'run', '', null).run
  expect(inherited).toMatchObject(second)
  inherited.status = 'success'
  expect(reserve(state, pinned, 'run', '', null).run).toMatchObject(first)
})

it('selects one bound prompt per parallel node and preserves the published choice after removal and restart', () => {
  const state = initialState()
  const definition = graph('multi-repo')
  const item = sampleItem()
  const related = randomUUID() as RepositoryId
  item.relatedRepos = [related]
  state.repositories = [{ id: item.repo!, path: '/primary' }, { id: related, path: '/secondary' }]
  state.requirements.push(item)
  state.stageAutomation = ['development']
  state.concurrency = { ...state.concurrency!, development: 2 }
  const first = { template: 'write-code', version: 1 }
  const second = { template: 'write-tests', version: 1 }
  for (const choice of [first, second]) state.templates.push({ id: choice.template, versions: [{ version: 1, prompt: choice.template }] })
  const profile: RoleProfile = { id: 'development', stage: 'development', name: 'Builder', revision: 0,
    calls: state.roles.development.calls, alternatives: { run: [first, second] }, deniedTools: [] }
  storeRoleProfile(state, profile)
  definition.nodes.find(node => node.id === 'development')!.promptBindings = { run: first }
  definition.nodes.find(node => node.id === 'related')!.promptBindings = { run: second }
  const edit = { name: 'Two assignments', definition, template: null, revision: 0, publish: true }
  const id = saveWorkflow(state, edit)
  pinWorkflow(state, item, { template: id, version: 1 })
  const design = reserve(state, item, 'finalize', '', null).run
  design.status = 'success'
  design.stageResult = { verdict: 'pass', summary: 'Approved', tests: [], criteria: [{ index: 1, verdict: 'pass', evidence: 'Design' }] }
  openReview(design)
  advance(state, item)
  state.templates.at(-1)!.versions.push({ version: 2, prompt: 'Newer tests' })
  expect(() => saveWorkflow(state, { ...edit, name: 'Outdated choice' })).toThrow('binding')
  expect(validateGraph(definition, { state, source: 'published' })).toBeUndefined()
  storeRoleProfile(state, { ...profile, revision: 1, alternatives: { run: [first] } })
  expect(() => saveWorkflow(state, { ...edit, name: 'Removed choice' })).toThrow('binding')
  expect(simulateWorkflow(definition, input, { state, source: 'draft' }).issue).toEqual({ reason: 'binding', nodeId: 'related' })
  const restored = stateSchema.parse(JSON.parse(JSON.stringify(state)))
  const left = nextAutomatic(restored)!
  const work = reserve(restored, left, 'run', '', null)
  expect(work.prompt).toBe('write-code')
  expect(work.run).toMatchObject({ ...first, nodeId: 'development' })
  const right = nextAutomatic(restored)!
  const test = reserve(restored, right, 'run', 'Original', null)
  expect(test.prompt).toBe('write-tests')
  expect(test.run).toMatchObject({ ...second, nodeId: 'related' })
  test.run.status = 'failed'
  const retry = reserve(restored, right, 'run', 'Changed', test.run.id)
  expect(retry.run).toMatchObject({ ...second, input: 'Original', retryOf: test.run.id })
  expect(retry.prompt).toBe('write-tests')
  expect(restored.runs).toHaveLength(4)
  restored.templates.at(-1)!.versions.shift()
  expect(stateSchema.safeParse(restored).success).toBe(false)
})

it('keeps discussion and finalization choices independent for a custom role and rejects incompatible selections', () => {
  const state = initialState()
  const definition = graph('multi-repo')
  const design = definition.nodes.find(node => node.id === 'design')!
  const chat = { template: 'acceptance-chat', version: 1 }
  const finalize = { template: 'acceptance-finalize', version: 1 }
  const custom: RoleProfile = { id: 'design-review', name: 'Design review', stage: 'design', revision: 0, deniedTools: [],
    calls: state.roles.design.calls, alternatives: { chat: [chat], finalize: [finalize] } }
  storeRoleProfile(state, custom)
  const full = { chat, finalize }
  const edit = { name: 'Review design', definition, template: null, revision: 0, publish: true }
  design.promptBindings = full
  expect(() => saveWorkflow(state, edit)).toThrow('binding')
  design.role = custom.id
  const context = { state, source: 'draft' } as const
  for (const invalid of [{ chat: finalize }, { run: chat }, { finalize: { ...finalize, version: 2 } }, {}]) {
    design.promptBindings = invalid
    expect(validateGraph(definition, context)).toEqual({ reason: 'binding', nodeId: 'design' })
    expect(() => saveWorkflow(state, edit)).toThrow('binding')
  }
  design.promptBindings = full
  const id = saveWorkflow(state, edit)
  const item = sampleItem()
  pinWorkflow(state, item, { template: id, version: 1 })
  const discussion = reserve(state, item, 'chat', '', null)
  expect(discussion.run).toMatchObject(chat)
  expect(discussion.prompt).toBe(state.templates.find(entry => entry.id === chat.template)!.versions[0]!.prompt)
  discussion.run.status = 'success'
  discussion.run.discussionOpen = false
  expect(automaticTrigger(state, item)).toBe('finalize')
  const report = reserve(state, item, 'finalize', '', null)
  expect(report.run).toMatchObject(finalize)
  expect(report.prompt).toBe(state.templates.find(entry => entry.id === finalize.template)!.versions[0]!.prompt)
  expect(state.runs).toHaveLength(2)
})

it('rejects duplicate, unsupported and missing role alternatives and invalid end or human selections', () => {
  const state = initialState()
  const primary = state.roles.analysis.calls.run!
  const extra = { template: 'audit', version: 1 }
  const role: RoleProfile = { id: 'analysis', name: 'Analyst', stage: 'analysis', revision: 0, deniedTools: [],
    calls: { run: primary }, alternatives: { run: [extra] } }
  for (const alternatives of [{ run: [primary] }, { run: [extra, extra] }, { chat: [extra] }, { run: [] }]) {
    expect(roleSettingsSchema.safeParse({ ...role, alternatives }).success).toBe(false)
  }
  expect(() => {
    storeRoleProfile(state, { ...role, alternatives: { run: [{ ...extra, template: 'missing' }] } })
  }).toThrow('available prompt')
  storeRoleProfile(state, role)
  const definition = graph('research')
  const end = definition.nodes.at(-1)!
  const context = { state, source: 'draft' } as const
  const human = definition.nodes.find(node => node.kind === 'human')!
  human.promptBindings = { run: extra }
  expect(validateGraph(definition, context)?.reason).toBe('binding')
  delete human.promptBindings
  end.promptBindings = { run: extra }
  expect(validateGraph(definition, context)?.reason).toBe('binding')
  end.completionRole = 'analysis'
  end.documents = ['completion.md']
  expect(validateGraph(definition, context)).toBeUndefined()
  end.completionRole = 'design'
  end.promptBindings = { chat: state.roles.design.calls.chat! }
  expect(validateGraph(definition, context)?.reason).toBe('binding')
  end.promptBindings = { finalize: state.roles.design.calls.finalize! }
  expect(validateGraph(definition, context)).toBeUndefined()
  state.templates = state.templates.filter(entry => entry.id !== extra.template)
  expect(stateSchema.safeParse(state).success).toBe(false)
})

it('selects the terminal prompt of a custom completion role and ignores the discussion prompt', () => {
  const state = initialState()
  const definition = graph('research')
  const end = definition.nodes.at(-1)!
  const final = { template: 'design-finalize', version: 1 }
  const custom: RoleProfile = { id: 'delivery-report', name: 'Delivery report', stage: 'acceptance', revision: 0, deniedTools: [],
    calls: state.roles.acceptance.calls, alternatives: { finalize: [final] } }
  storeRoleProfile(state, custom)
  end.completionRole = custom.stage
  end.role = custom.id
  end.documents = ['report.md']
  end.promptBindings = { finalize: final }
  const id = saveWorkflow(state, { name: 'Completion report', definition, template: null, revision: 0, publish: true })
  const item = sampleItem()
  item.stage = 'done'
  item.workflow = beginWorkflow(definition, { template: id, version: 1 }, input, 'done')
  expect(automaticTrigger(state, item)).toBe('finalize')
  expect(() => reserve(state, item, 'chat', '', null)).toThrow('trigger')
  expect(reserve(state, item, 'finalize', '', null).run).toMatchObject({ ...final, stage: 'done' })
  end.completionRole = 'design'
  expect(validateGraph(definition, { state, source: 'draft' })?.reason).toBe('binding')
})

it('uses the published canvas routes for pass and return while preserving older requirements', () => {
  const state = initialState()
  const original = sampleItem()
  const next = { ...sampleItem(), repo: original.repo }
  state.repositories = [{ id: original.repo!, path: '/fixture' }]
  state.requirements.push(original, next)
  pinWorkflow(state, original)
  const standard = state.workflows![0]!
  const definition = graph('standard')
  definition.nodes = definition.nodes.filter(node => node.id !== 'development')
  definition.routes = definition.routes.filter(route => route.source !== 'development')
  definition.routes.find(route => route.source === 'design')!.target = 'audit'
  definition.routes.find(route => route.source === 'audit' && route.port === 'return')!.target = 'design'
  const design = definition.nodes.find(node => node.id === 'design')!
  design.position = { x: 120, y: -50 }
  design.documents = ['architecture.md']
  const edit = { name: standard.name, template: standard.id, revision: standard.revision, definition, publish: false }
  saveWorkflow(state, edit)
  expect(standard.versions).toHaveLength(1)
  expect(standard.draft).toEqual(definition)
  saveWorkflow(state, { ...edit, revision: standard.revision, publish: true })
  state.defaultWorkflow = { template: standard.id, version: 2 }
  pinWorkflow(state, next)
  for (const item of [original, next]) {
    for (const trigger of ['run', 'finalize'] as const) {
      const run = reserve(state, item, trigger, '', null).run
      run.status = 'success'
      openReview(run)
      if (trigger === 'finalize') {
        const fileName = item === original ? 'design.md' : 'architecture.md'
        expect(run.archiveTargets?.[0]?.fileName).toBe(fileName)
      }
      decide(state, item, decisionFor(run, 'waive', 'Reviewed the example'), 'owner')
    }
  }
  expect(original.stage).toBe('development')
  expect(next.stage).toBe('audit')
  expect(previewDecision(definition, next, 'return').map(node => node.id)).toEqual(['design'])
  expect(previewDecision(definition, next, 'pass').map(node => node.id)).toEqual(['acceptance'])
  expect(next.workflow?.lastVisit).toBe(3)
  const audit = reserve(state, next, 'run', '', null).run
  audit.status = 'success'
  openReview(audit)
  decide(state, next, decisionFor(audit, 'return', 'Revise design'), 'owner')
  const preview = simulateWorkflow(definition, { ...input, fail: ['audit'] })
  expect(next.workflow?.nodes.map(node => node.nodeId)).toEqual(preview.steps.slice(0, 4))
  expect(next.stage).toBe('design')
  expect(stateSchema.parse(state)).toEqual(state)
})

it('rejects invalid positions, output collisions and completion settings on executable nodes', () => {
  const definition = graph('research')
  const task = definition.nodes[1]!
  task.position = { x: Number.POSITIVE_INFINITY, y: 0 }
  expect(validateGraph(definition)?.reason).toBe('position')
  expect(definitionSchema.safeParse(definition).success).toBe(false)
  delete task.position
  task.completionRole = 'design'
  expect(validateGraph(definition)?.reason).toBe('binding')
  delete task.completionRole
  task.documents = [{ nodeId: 'duplicate', name: 'First', fileName: 'first.md' },
    { nodeId: 'duplicate', name: 'Second', fileName: 'second.md' }]
  expect(validateGraph(definition)?.reason).toBe('document')
  task.documents = [{ nodeId: 'legacy', name: 'Notes', fileName: '../outside.md' }]
  expect(validateGraph(definition)?.reason).toBe('document')
  task.documents = ['result.md', 'RESULT.md']
  expect(validateGraph(definition)?.reason).toBe('document')
  task.documents = ['analysis.md']
  const end = definition.nodes.at(-1)!
  end.automatic = true
  expect(validateGraph(definition)?.reason).toBe('binding')
  end.completionRole = 'acceptance'
  expect(validateGraph(definition)?.reason).toBe('document')
  end.documents = ['completion.md']
  expect(validateGraph(definition)).toBeUndefined()
})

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
  expect(previewDecision(definition, item, 'return').map(node => node.id)).toEqual(['analysis'])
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

function parallelItem(same = false) {
  const state = initialState()
  const item = sampleItem()
  const primary = item.repo!
  const secondary = randomUUID() as RepositoryId
  item.relatedRepos = [secondary]
  state.repositories = [{ id: primary, path: '/checkout/one' }, { id: secondary, path: same ? '/checkout/one' : '/checkout/two' }]
  state.requirements.push(item)
  state.concurrency = { ...state.concurrency!, development: 2 }
  state.stageAutomation = ['development', 'audit']
  pinWorkflow(state, item, { template: template('multi-repo').id, version: 1 })
  const design = reserve(state, item, 'finalize', '', null).run
  design.status = 'success'
  design.stageResult = { verdict: 'pass', summary: 'Approved design', tests: [], criteria: [{ index: 1, verdict: 'pass', evidence: 'Design' }] }
  openReview(design)
  advance(state, item)
  return { state, item, design, primary, secondary }
}

it('holds the complete checkout set and dispatches different workspaces independently', () => {
  for (const same of [true, false]) {
    const { state, item, primary, secondary } = parallelItem(same)
    const first = nextAutomatic(state)!
    const published = graph('multi-repo')
    expect(previewDecision(published, first, 'pass')).toEqual([])
    expect(item.workflow?.groups[0]?.arrivals).toEqual([])
    const work = reserve(state, first, 'run', '', null).run
    expect(work.repo).toBe(primary)
    const second = atVisit(state, item, 3)
    if (same) {
      expect(nextAutomatic(state)).toBeUndefined()
      expect(() => reserve(state, second, 'run', '', null)).toThrow('repository has an active invocation')
    } else {
      expect(nextAutomatic(state)?.visit).toBe(second.visit)
      const other = reserve(state, second, 'run', '', null).run
      expect(other.repo).toBe(secondary)
      expect(other.sessionId).not.toBe(work.sessionId)
    }
    expect(nextAutomatic(state)).toBeUndefined()
  }
})

it('retains a successful sibling through restart, retry and a later rollback through the all-join', () => {
  const { state, item, design } = parallelItem()
  const left = reserve(state, item, 'run', '', null).run
  const rightItem = atVisit(state, item, 3)
  const right = reserve(state, rightItem, 'run', '', null).run
  left.status = 'success'
  left.stageResult = design.stageResult
  openReview(left)
  advance(state, item, true)
  expect(item.visit).toBe(3)
  expect(archivedDocuments(item, state.runs, true).map(doc => doc.nodeId)).toEqual(['design'])
  right.status = 'failed'
  const resumed = stateSchema.parse(JSON.parse(JSON.stringify(state)))
  const restored = resumed.requirements[0]!
  expect(nextAutomatic(resumed)).toBeUndefined()
  const retry = reserve(resumed, restored, 'run', '', right.id).run
  retry.status = 'success'
  retry.stageResult = design.stageResult
  openReview(retry)
  advance(resumed, restored, true)
  expect(restored.stage).toBe('audit')
  expect(predecessors(resumed, restored).map(node => node.visit)).toEqual([2, 3])
  expect(archivedDocuments(restored, resumed.runs, true).map(doc => doc.nodeId)).toEqual(['design', 'development', 'related'])
  const reopened = reopenVisit(resumed, restored, 3, 'Revise related repository')
  expect(restored.workflow?.groups[0]?.arrivals).toEqual([{ branch: 0, parents: [2] }])
  expect(nextAutomatic(resumed)).toBeUndefined()
  const revised = reserve(resumed, restored, 'run', '', null).run
  revised.status = 'success'
  revised.stageResult = design.stageResult
  openReview(revised)
  advance(resumed, restored, true)
  expect(restored.workflow?.nodes.at(-1)?.parents).toEqual([2, reopened])
  expect(restored.workflow?.nodes.filter(value => value.status === 'active')).toHaveLength(1)
  expect(stateSchema.parse(resumed)).toEqual(resumed)
})

it('joins nested branches from the inside out exactly once', () => {
  const flow = graph('multi-repo')
  flow.nodes.push({ id: 'inner', name: 'Inner', kind: 'split', pair: 'finish' },
    { id: 'finish', name: 'Finish', kind: 'join', pair: 'inner' },
    { id: 'third', name: 'Third', kind: 'human', stage: 'development' })
  flow.routes.find(value => value.source === 'split' && value.target === 'related')!.target = 'inner'
  flow.routes.find(value => value.source === 'related')!.target = 'finish'
  flow.routes.push({ source: 'inner', target: 'related', port: 'branch' }, { source: 'inner', target: 'third', port: 'branch' },
    { source: 'third', target: 'finish', port: 'pass' }, { source: 'finish', target: 'join', port: 'pass' })
  expect(validateGraph(flow)).toBeUndefined()
  expect(simulateWorkflow(flow, input).steps).toEqual(['design', 'development', 'related', 'third', 'audit', 'acceptance', 'done'])
})

it('rejects damaged active nodes, missing checkout references and incomplete joins on reload', () => {
  const { state, item } = parallelItem()
  expect(stateSchema.safeParse(state).success).toBe(true)
  const missing = structuredClone(state)
  missing.repositories.pop()
  expect(stateSchema.safeParse(missing).success).toBe(false)
  const wrong = structuredClone(state)
  wrong.requirements[0]!.stage = 'acceptance'
  expect(stateSchema.safeParse(wrong).success).toBe(false)
  item.workflow!.groups[0]!.closed = true
  expect(stateSchema.safeParse(state).success).toBe(false)
})

it('holds invalid workflow references rather than selecting a fallback version', () => {
  const { state, item } = parallelItem()
  item.workflow!.version = 400
  expect(stateSchema.safeParse(state).success).toBe(false)
})
