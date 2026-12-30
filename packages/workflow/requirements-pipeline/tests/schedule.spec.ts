import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.ts'
import { executeRole } from '../src/execute.ts'
import RequirementsPipeline from '../src/index.ts'
import { addScheduleRule, applyDueSchedules, skipMissedSchedules } from '../src/schedule.ts'
import { stateSchema } from '../src/storage.ts'
import type { PipelineScheduleRequest, PipelineState, RepositoryId, Requirement, RequirementId, RunId } from '../src/types.ts'
import { beginWorkflow, nodeFor, routeInputs, simulateWorkflow } from '../src/graph.ts'
import { nodeDocuments } from '../src/workflow-files.ts'
import { initialWorkflowDiagram } from '../src/workflow-diagram.ts'
import { archivedDocuments } from '../src/workflow-documents.ts'
import { initialState, nextAutomatic, queueInitialAnalysisRetry, reserve } from '../src/workflow.ts'

vi.mock(import('../src/models.ts'), async original => ({ ...await original(), pinExecution: vi.fn(async () => {}) }))
vi.mock('../src/delivery.ts', () => ({ collectDelivery: vi.fn(async () => []) }))
vi.mock('../src/execute.ts', () => ({ executeRole: vi.fn() }))
vi.mock(import('../src/git.ts'), async original => ({ ...await original(), checkoutCommit: vi.fn(async () => null), checkoutIdentities: vi.fn(async () => []) }))

const unitName = 'requirements_pipeline'
const clock = Date.parse('2026-12-04T05:59:30Z')
const daily: PipelineScheduleRequest = { stage: 'analysis', action: 'start', frequency: 'daily', time: '06:00', timeZone: 'UTC' }
const once: PipelineScheduleRequest = { ...daily, frequency: 'once', date: '2026-12-04' }
const success: Awaited<ReturnType<typeof executeRole>> = {
  status: 'success', outcome: 'completed', result: 'Analysis complete',
  stageResult: { verdict: 'pass', summary: 'Completed', criteria: [{ index: 1, verdict: 'pass', evidence: 'Observed' }], tests: [] },
}
const cleanup: (() => Promise<unknown>)[] = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(clock)
  vi.mocked(executeRole).mockResolvedValue(success)
})

afterEach(async () => {
  try {
    for (const close of cleanup.splice(0).reverse()) await close()
  } finally {
    vi.unstubAllEnvs()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.mocked(executeRole).mockReset()
  }
})

async function mount(pool = new MemoryMediaPool()) {
  const ctx = new Context()
  ctx.provide('dshHomePath', () => process.env.DSH_HOME ?? tmpdir())
  ctx.provide('agentPresets', { register: async () => () => {} })
  cleanup.push(() => ctx.fiber.dispose())
  await ctx.plugin(Storage)
  const backend = new MemoryStorageBackend(pool)
  const unregister = ctx.storage.backend.register('json', backend)
  cleanup.push(async () => { unregister(); await backend.close() })
  const fiber = await ctx.plugin({ inject: ['storage', 'agentPresets'], apply: (owner) => { new RequirementsPipeline(owner) } })
  cleanup.push(() => fiber.dispose())
  return { ctx, service: ctx.requirementsPipeline, close: () => fiber.dispose(), pool }
}

function addRequirement(state: PipelineState, settings: Partial<Requirement> = {}): Requirement {
  const repo = randomUUID() as RepositoryId
  state.repositories.push({ id: repo, path: process.cwd() })
  const item: Requirement = {
    id: randomUUID() as RequirementId, repo, stage: 'analysis', automaticMilestones: [], visit: 1,
    title: 'Analyze requirement', description: '', tasks: [{ title: 'Find behavior', criteria: 'Document behavior' }], block: '', feedback: '',
    ...settings,
  }
  if (state.version !== 1) {
    const graph = state.workflows![0]!.versions[0]!.definition
    item.workflow = beginWorkflow(graph, state.defaultWorkflow!, routeInputs(item), item.stage, item.visit - 1)
  }
  state.requirements.push(item)
  return item
}

function queueInitial(state: PipelineState): Requirement {
  return addRequirement(state, {
    analysis: { status: 'queued', workspace: { kind: 'repository', path: process.cwd(), repositories: [process.cwd()] } },
  })
}

async function poolWithState(state: PipelineState): Promise<MemoryMediaPool> {
  const pool = new MemoryMediaPool()
  const backend = new MemoryStorageBackend(pool)
  const unit = await backend.kv.open({ name: unitName, version: state.version, tables: [], hasGlobal: true })
  await unit.setGlobal(state)
  await unit.close()
  await backend.close()
  return pool
}

it('allows a design discussion before adding criteria, while finalization still requires them', () => {
  const state = initialState()
  const item = addRequirement(state, { stage: 'design', repo: null, tasks: [] })
  expect(() => reserve(state, item, 'finalize', '', null)).toThrow('acceptance criterion')
  const { run } = reserve(state, item, 'chat', '', null)
  expect(run).toMatchObject({ item: item.id, stage: 'design', repo: null, trigger: 'chat' })
})

it('saves Markdown files, rejects a stale draft, and keeps legacy chat summaries out of the archive', async (test) => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-pipeline-doc-'))
  test.onTestFinished(() => rm(home, { recursive: true, force: true }))
  vi.stubEnv('DSH_HOME', home)
  const state = initialState()
  const item = addRequirement(state, { stage: 'design', visit: 2 })
  const runId = randomUUID() as RunId
  state.runs.push({ id: runId, sessionId: 'session-archived', item: item.id, repo: item.repo, stage: 'analysis', visit: 1,
    template: 'technical-analysis', version: 1, trigger: 'run', status: 'success', started: 0, ended: 1, input: '',
    outcome: 'completed', result: '# Original', retryOf: null,
    documents: [{ nodeId: 'analysis', name: 'Technical analysis', fileName: 'analysis.md' }] })
  const { service, pool, close } = await mount(await poolWithState(state))
  await expect(service.readDocument(item.id, 'analysis', runId)).resolves.toBeNull()
  await service.saveDocument(item.id, 'analysis', runId, null, '# Owner edit\n')
  await expect(service.saveDocument(item.id, 'analysis', runId, '# Original', '# Stale')).rejects.toMatchObject({
    details: { reason: 'documentChanged' },
  })
  await close()
  const reloaded = await mount(pool)
  const snapshot = await reloaded.service.snapshot()
  expect(snapshot.runs[0]?.result).toBe('# Original')
  await expect(reloaded.service.readDocument(item.id, 'analysis', runId)).resolves.toBe('# Owner edit\n')
})

it('commits simultaneous daily start and once drain before dispatch and consumes the one-time rule', async () => {
  const state = initialState()
  addRequirement(state)
  const { service, pool } = await mount(await poolWithState(state))
  await service.addSchedule({ ...once, action: 'drain' })
  await service.addSchedule(daily)
  await vi.advanceTimersByTimeAsync(30_000)
  const drained = await service.snapshot()
  expect(drained).toMatchObject({
    stageAutomation: ['analysis'], drainedStages: ['analysis'], runs: [],
    schedules: [{ ...daily, nextAt: Date.parse('2026-12-05T06:00:00Z') }],
  })
  expect(drained.schedules).toHaveLength(1)
  expect(executeRole).not.toHaveBeenCalled()
  expect(pool.media.get(unitName)?.global).toEqual(drained)
  vi.setSystemTime(new Date('2026-12-05T05:59:00Z'))
  await vi.advanceTimersByTimeAsync(60_000)
  expect(await service.snapshot()).toMatchObject({ drainedStages: [], runs: [{ stage: 'analysis', status: 'success' }] })
})

it('reopens future rules, records missed one-time actions, and drops elapsed daily occurrences', async () => {
  const { service, close, pool } = await mount()
  await service.addSchedule(once)
  await service.addSchedule({ ...daily, stage: 'development' })
  await service.addSchedule({ ...once, stage: 'audit', time: '06:02' })
  const before = await service.snapshot()
  await vi.advanceTimersByTimeAsync(0)
  await close()
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(pool.media.get(unitName)?.global).toEqual(before)
  const restarted = await mount(pool)
  const resumed = await restarted.service.snapshot()
  expect(resumed).toEqual({
    ...before, revision: before.revision + 1, events: [...before.events ?? [], expect.objectContaining({ operation: 'recovery' })],
    schedules: [
      { ...before.schedules?.[0], nextAt: null, status: 'missed' },
      { ...before.schedules?.[1], nextAt: Date.parse('2026-12-05T06:00:00Z') },
      before.schedules?.[2],
    ],
  })
  expect(pool.media.get(unitName)?.global).toEqual(resumed)
  await vi.advanceTimersByTimeAsync(90_000)
  expect(await restarted.service.snapshot()).toMatchObject({ stageAutomation: ['audit'] })
  await restarted.service.removeSchedule(resumed.schedules![0]!.id)
  expect((await restarted.service.snapshot()).schedules).toHaveLength(1)
})

it('lets reserved automatic work advance and manual work run while an analysis stage drains', async () => {
  const state = initialState()
  state.stageAutomation = ['analysis']
  const active = addRequirement(state)
  const waiting = addRequirement(state, { automaticMilestones: ['analysis'], block: 'Waiting for approval' })
  const settle = Promise.withResolvers<typeof success>()
  const entered = Promise.withResolvers<undefined>()
  vi.mocked(executeRole).mockImplementationOnce(async () => { entered.resolve(undefined); return settle.promise })
  const { service } = await mount(await poolWithState(state))
  try {
    await entered.promise
    await service.addSchedule({ ...once, action: 'drain' })
    await vi.advanceTimersByTimeAsync(30_000)
    await service.block(waiting.id, null)
    expect((await service.snapshot()).runs).toMatchObject([{ item: active.id, status: 'running' }])
    expect(vi.mocked(executeRole).mock.calls[0]?.[6].aborted).toBe(false)
    settle.resolve(success)
    await vi.advanceTimersByTimeAsync(0)
    expect(await service.snapshot()).toMatchObject({ requirements: [{ stage: 'design' }, { stage: 'analysis' }] })
    await service.invoke(waiting.id, 'run', 'Manual analysis', null)
    await vi.advanceTimersByTimeAsync(0)
    expect((await service.snapshot()).runs).toMatchObject([
      { item: active.id, status: 'success' }, { item: waiting.id, input: 'Manual analysis', status: 'success' },
    ])
  } finally {
    settle.resolve(success)
  }
})

it('holds unclaimed initial analysis and admits both manual initial claims and requested retries', () => {
  const state = initialState()
  state.drainedStages = ['analysis']
  const waiting = queueInitial(state)
  expect(nextAutomatic(state)).toBeUndefined()
  const attempt = reserve(state, waiting, 'run', '', null).run
  expect(attempt.initialAnalysis).toBe(true)
  attempt.status = 'failed'
  attempt.ended = clock
  waiting.analysis!.status = 'failed'
  queueInitialAnalysisRetry(state, waiting, 'run', attempt.id)
  expect(() => reserve(state, waiting, 'run', '', null)).toThrow('already queued')
  expect(nextAutomatic(state)).toBe(waiting)
  const retry = reserve(state, waiting, 'run', '', attempt.id, true).run
  expect(retry.retryOf).toBe(attempt.id)
  expect(retry.sessionId).not.toBe(attempt.sessionId)
})

it('keeps first analysis available for manual execution when its node is disabled', () => {
  const state = initialState()
  const waiting = queueInitial(state)
  state.stageAutomation = ['analysis']
  nodeFor(state, waiting)!.automatic = false
  expect(nextAutomatic(state)).toBeUndefined()
  const { run } = reserve(state, waiting, 'run', 'Analyze now', null)
  expect(run).toMatchObject({ initialAnalysis: true, input: 'Analyze now' })
  expect(() => reserve(state, waiting, 'run', '', null)).toThrow('active invocation')
})

it('keeps the pinned opt-out after publishing and selecting an automatic version', async () => {
  const state = initialState()
  state.stageAutomation = ['analysis']
  const item = addRequirement(state)
  nodeFor(state, item)!.automatic = false
  const { service, close, pool } = await mount(await poolWithState(state))
  const template = state.workflows![0]!
  const definition = structuredClone(template.versions[0]!.definition)
  definition.nodes.find(node => node.id === 'analysis')!.automatic = true
  const edit = { template: template.id, revision: template.revision, name: template.name, definition, publish: true }
  await service.saveWorkflow(edit)
  await service.setDefaultWorkflow({ template: template.id, version: 2 })
  await vi.advanceTimersByTimeAsync(0)
  expect(nextAutomatic(await service.snapshot())).toBeUndefined()
  await close()
  const reopened = await mount(pool)
  const snapshot = await reopened.service.snapshot()
  expect(snapshot.defaultWorkflow?.version).toBe(2)
  expect(snapshot.requirements[0]?.workflow?.version).toBe(1)
  expect(nodeFor(snapshot, snapshot.requirements[0]!)?.automatic).toBe(false)
  expect(executeRole).not.toHaveBeenCalled()
  await reopened.service.invoke(item.id, 'run', '', null)
  await vi.advanceTimersByTimeAsync(0)
  expect((await reopened.service.snapshot()).runs).toMatchObject([{ item: item.id, status: 'success' }])
})

it('queues only AI design for the same workflow and keeps approval independent', async () => {
  const state = initialState()
  state.defaults = { analysis: false, audit: true }
  const repo = randomUUID() as RepositoryId
  state.repositories.push({ id: repo, path: process.cwd() })
  const { service } = await mount(await poolWithState(state))
  const request = {
    description: '', repo, relatedRepos: [], priority: 'normal' as const, tasks: [{ title: 'Plan', criteria: 'Document the design' }],
  }
  const signal = new AbortController().signal
  const chat = await service.createWithAnalysis({ ...request, title: 'Chat first' }, signal)
  const ai = await service.createWithAnalysis({ ...request, title: 'Generate design', designMode: 'automatic' }, signal)
  expect((await service.board()).requirements).toMatchObject([
    { id: chat, stage: 'design', flow: { designMode: 'interactive' }, waiting: 'manual' },
    { id: ai, stage: 'design', flow: { designMode: 'automatic' }, waiting: 'board' },
  ])
  await service.pauseAutomation(true)
  await service.setStageAutomatic('design', true)
  await vi.advanceTimersByTimeAsync(0)
  expect(executeRole).not.toHaveBeenCalled()
  await service.pauseAutomation(false)
  await vi.advanceTimersByTimeAsync(0)
  const result = await service.snapshot()
  expect(result.runs).toMatchObject([
    { item: ai, stage: 'design', trigger: 'finalize', template: 'design-finalize', approval: 'pending' },
  ])
  expect(result.requirements.map(item => item.stage)).toEqual(['design', 'design'])
  const restored = stateSchema.parse(result)
  expect(restored.requirements[1]?.flow?.designMode).toBe('automatic')
  nodeFor(restored, restored.requirements[0]!)!.automatic = true
  expect(nextAutomatic(restored)).toBeUndefined()
  expect(reserve(restored, restored.requirements[0]!, 'chat', '', null).run.template).toBe('design-chat')
})

it('keeps existing design visits on their published start policy when loading an old preference', () => {
  const state = initialState()
  state.stageAutomation = ['design']
  const item = addRequirement(state, { stage: 'design' })
  const defaults = { analysis: true, audit: true, design: 'automatic' }
  const restored = stateSchema.parse({ ...state, defaults, requirements: [{ ...item, flow: defaults }] })
  expect(restored.defaults).toEqual({ analysis: true, audit: true })
  expect(nextAutomatic(restored)).toBeUndefined()
  nodeFor(restored, restored.requirements[0]!)!.automatic = true
  expect(nextAutomatic(restored)?.id).toBe(item.id)
})

it('accepts only current prompt selections and preserves unchanged older pins on role edits', async () => {
  const { service } = await mount()
  const previous = { template: 'technical-analysis', version: 1 }
  await service.saveTemplate(previous.template, 'Revised analysis')
  const profile = { id: 'analysis', name: 'Analyst', stage: 'analysis' as const, revision: 0, calls: { run: previous }, deniedTools: [] }
  await service.saveRole(profile)
  const stale = { details: { reason: 'documentChanged' } }
  await expect(service.saveRole({ ...profile, id: 'custom' })).rejects.toMatchObject(stale)
  await expect(service.bindRole('analysis', 'run', previous)).rejects.toMatchObject(stale)
  expect((await service.snapshot()).roles.analysis.calls.run).toEqual(previous)
  const current = { ...previous, version: 2 }
  await service.bindRole('analysis', 'run', current)
  const snapshot = await service.snapshot()
  expect(snapshot.roles.analysis.calls.run).toEqual(current)
  expect(snapshot.roleProfiles?.[0]?.calls.run).toEqual(current)
  await expect(service.saveRole({ ...profile, revision: 2 })).rejects.toMatchObject(stale)
})

it('changes defaults without duplicating alternatives and keeps existing candidates at their chosen versions', async () => {
  const { service } = await mount()
  const first = { template: 'technical-analysis', version: 1 }
  const extra = { template: 'audit', version: 1 }
  const profile = { id: 'analysis', stage: 'analysis' as const, name: 'Analysis', revision: 0,
    calls: { run: first }, alternatives: { run: [extra] }, deniedTools: [] }
  await service.saveRole(profile)
  await service.saveTemplate('audit', 'New audit prompt')
  await expect(service.saveRole({ ...profile, id: 'another' })).rejects.toMatchObject({ details: { reason: 'documentChanged' } })
  await expect(service.saveRole({ ...profile, revision: 1, calls: { run: extra }, alternatives: { run: [first] } }))
    .rejects.toMatchObject({ details: { reason: 'documentChanged' } })
  await service.saveRole({ ...profile, revision: 1, name: 'Renamed' })
  expect((await service.snapshot()).roleProfiles?.[0]).toMatchObject({ revision: 2, alternatives: { run: [extra] } })
  const revised = { ...extra, version: 2 }
  await service.bindRole('analysis', 'run', revised)
  const snapshot = await service.snapshot()
  expect(snapshot.roleProfiles?.[0]).toMatchObject({ revision: 3, calls: { run: revised }, alternatives: { run: [first] } })
  expect(snapshot.roles.analysis.calls.run).toEqual(revised)
  expect(stateSchema.safeParse(snapshot).success).toBe(true)
})

it('starts design and acceptance after opt-in and holds both reports for manual review', async () => {
  const state = initialState()
  const design = addRequirement(state, { stage: 'design' })
  const acceptance = addRequirement(state, { stage: 'acceptance' })
  state.stageAutomation = ['design', 'acceptance']
  expect(nextAutomatic(state)).toBeUndefined()
  nodeFor(state, design)!.automatic = true
  nodeFor(state, acceptance)!.automatic = true
  const { service } = await mount(await poolWithState(state))
  await vi.advanceTimersByTimeAsync(0)
  const finished = await service.snapshot()
  expect(finished.runs).toMatchObject([
    { item: design.id, stage: 'design', trigger: 'finalize', status: 'success' },
    { item: acceptance.id, stage: 'acceptance', trigger: 'finalize', status: 'success' },
  ])
  expect(finished.requirements.map(item => item.stage)).toEqual(['design', 'acceptance'])
  expect(finished.runs.map(run => run.approval)).toEqual(['pending', 'pending'])
})

it('runs a bound completion role once and retains the completed stage across restart', async () => {
  const state = initialState()
  const item = addRequirement(state, { stage: 'done' })
  state.stageAutomation = ['done']
  expect(nextAutomatic(state)).toBeUndefined()
  const node = nodeFor(state, item)!
  node.completionRole = 'acceptance'
  node.documents = ['completion.md']
  node.automatic = true
  const { close, pool } = await mount(await poolWithState(state))
  await vi.advanceTimersByTimeAsync(0)
  await close()
  const reopened = await mount(pool)
  await vi.advanceTimersByTimeAsync(0)
  const finished = await reopened.service.snapshot()
  expect(finished.requirements).toMatchObject([{ id: item.id, stage: 'done' }])
  expect(finished.runs).toMatchObject([
    { item: item.id, stage: 'done', trigger: 'finalize', template: 'acceptance-finalize', status: 'success',
      documents: [{ nodeId: 'done', name: 'done', fileName: 'completion.md' }] },
  ])
  expect(archivedDocuments(item, finished.runs)).toMatchObject([
    { stage: 'done', fileName: 'completion.md' },
  ])
})

it('applies DST gaps and overlaps consistently using the rule zone', () => {
  const state = initialState()
  const eastern = { ...daily, timeZone: 'America/New_York' }
  const beforeGap = Date.parse('2026-03-07T09:00:00Z')
  expect(() => {
    addScheduleRule(state, { ...eastern, frequency: 'once', date: '2026-03-08', time: '02:30' }, beforeGap)
  }).toThrow('exists')
  addScheduleRule(state, { ...eastern, time: '02:30' }, beforeGap)
  expect(state.schedules?.[0]?.nextAt).toBe(Date.parse('2026-03-09T06:30:00Z'))
  addScheduleRule(state, { ...eastern, time: '01:30' }, Date.parse('2026-11-01T00:00:00Z'))
  const first = Date.parse('2026-11-01T05:30:00Z')
  expect(state.schedules?.[1]?.nextAt).toBe(first)
  expect(applyDueSchedules(state, first)).toBe(true)
  expect(state.schedules?.[1]?.nextAt).toBe(Date.parse('2026-11-02T06:30:00Z'))
  expect(applyDueSchedules(state, Date.parse('2026-11-01T06:30:00Z'))).toBe(false)
  expect(stateSchema.parse(state)).toEqual(state)
})

it('validates rule limits, duplicates and consistency without committing invalid edits', async () => {
  const { service } = await mount()
  const invalid = { code: 'requirementsPipeline/refused', details: { reason: 'invalid' } }
  const missing = { code: 'requirementsPipeline/refused', details: { reason: 'missing' } }
  await service.addSchedule(daily)
  const before = await service.snapshot()
  await expect(service.addSchedule({ ...daily, timeZone: 'Etc/UTC' })).rejects.toMatchObject(invalid)
  await expect(service.addSchedule({ ...daily, timeZone: '+08:00' })).rejects.toMatchObject(invalid)
  await expect(service.addSchedule({ ...daily, timeZone: 'Mars/Olympus' })).rejects.toMatchObject(invalid)
  await expect(service.addSchedule({ ...daily, time: '24:00' })).rejects.toMatchObject(invalid)
  await expect(service.addSchedule({ ...daily, date: '2026-12-04' })).rejects.toMatchObject(invalid)
  await expect(service.addSchedule({ ...once, time: '05:59' })).rejects.toMatchObject(invalid)
  await expect(service.addSchedule({ ...once, date: '2026-12-32' })).rejects.toMatchObject(invalid)
  await expect(service.addSchedule({ ...once, date: '2028-12-04' })).rejects.toMatchObject(invalid)
  await expect(service.removeSchedule('invalid id')).rejects.toMatchObject(invalid)
  await expect(service.removeSchedule(randomUUID())).rejects.toMatchObject(missing)
  expect(await service.snapshot()).toEqual(before)
  const rule = before.schedules![0]!
  const invalidRecords = [
    [rule, rule], [{ ...rule, nextAt: rule.nextAt! + 60_000 }], [{ ...rule, status: 'missed', nextAt: null }],
    [{ ...rule, time: '25:99' }], [{ ...rule, frequency: 'once', date: '2026-12-32' }],
  ]
  for (const schedules of invalidRecords) {
    expect(stateSchema.safeParse({ ...before, schedules }).success).toBe(false)
  }
  const full = { ...before, schedules: Array.from({ length: 100 }, (_, index) => ({
    ...rule, id: randomUUID(), time: `${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}`,
    nextAt: Date.parse('2026-12-05T00:00:00Z') + index * 60_000,
  })) }
  expect(stateSchema.safeParse(full).success).toBe(true)
  expect(() => { addScheduleRule(full, once, clock) }).toThrow('100 rules')
  expect(stateSchema.safeParse({ ...full, schedules: [...full.schedules, rule] }).success).toBe(false)
  await service.removeSchedule(rule.id)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await service.snapshot()).toMatchObject({ schedules: [] })
  expect((await service.snapshot()).stageAutomation).toBeUndefined()
})

it('stops dispatch if committing the due action fails', async () => {
  const state = initialState()
  addRequirement(state)
  const { ctx, service, pool } = await mount(await poolWithState(state))
  const error = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
  await service.addSchedule(once)
  const before = await service.snapshot()
  pool.failNextWrites = 1
  await vi.advanceTimersByTimeAsync(30_000)
  await expect(service.snapshot()).rejects.toMatchObject({ code: 'requirementsPipeline/refused', details: { reason: 'storage' } })
  expect(executeRole).not.toHaveBeenCalled()
  expect(pool.media.get(unitName)?.global).toEqual(before)
  expect(error).toHaveBeenCalledWith('requirements-pipeline: storage commit failed', expect.any(Error))
})

it('recovers overnight windows before dispatch, including overlapping periods and an equal-time drain', () => {
  const state = initialState()
  const item = queueInitial(state)
  const period = { ...daily, action: 'window', time: '22:00', endTime: '06:00' } as const
  const evening = Date.parse('2026-12-04T21:00:00Z')
  addScheduleRule(state, period, evening)
  expect(nextAutomatic(state)).toBeUndefined()
  expect(skipMissedSchedules(state, Date.parse('2026-12-05T03:00:00Z'))).toBe(true)
  expect(nextAutomatic(state)).toBe(item)
  addScheduleRule(state, { ...period, time: '04:00', endTime: '08:00' }, Date.parse('2026-12-05T03:00:00Z'))
  applyDueSchedules(state, Date.parse('2026-12-05T06:00:00Z'))
  expect(nextAutomatic(state)).toBe(item)
  expect(stateSchema.parse(state)).toEqual(state)
  skipMissedSchedules(state, Date.parse('2026-12-05T09:00:00Z'))
  expect(nextAutomatic(state)).toBeUndefined()
  addScheduleRule(state, { ...daily, action: 'drain', time: '22:00' }, Date.parse('2026-12-05T09:00:00Z'))
  applyDueSchedules(state, Date.parse('2026-12-05T22:00:00Z'))
  expect(nextAutomatic(state)).toBeUndefined()
})

it('rejects nonexistent one-time window endpoints and skips an incomplete daily window across DST', () => {
  const state = initialState()
  const now = Date.parse('2026-03-07T19:00:00Z')
  const period = { ...daily, action: 'window', time: '01:30', endTime: '02:30', timeZone: 'America/New_York' } as const
  expect(() => { addScheduleRule(state, { ...period, frequency: 'once', date: '2026-03-08' }, now) }).toThrow('exists')
  expect(() => { addScheduleRule(state, { ...period, time: '02:30' }, now) }).toThrow('different')
  addScheduleRule(state, period, now)
  expect(state.schedules?.[0]?.nextAt).toBe(Date.parse('2026-03-09T05:30:00Z'))
})

it('holds first analysis for the board, profile pause, registration and per-item exclusions', () => {
  const state = initialState()
  const item = queueInitial(state)
  expect(nextAutomatic(state)).toBeUndefined()
  state.stageAutomation = ['analysis']
  state.paused = true
  expect(nextAutomatic(state)).toBeUndefined()
  state.paused = false
  item.registered = true
  expect(nextAutomatic(state)).toBeUndefined()
  delete item.registered
  item.autoExcluded = true
  expect(nextAutomatic(state)).toBeUndefined()
  item.autoExcluded = false
  expect(nextAutomatic(state)).toBe(item)
})

it('previews duplicate rows, commits valid registrations once and rechecks the board revision', async () => {
  const state = initialState()
  state.defaults = { analysis: false, audit: true }
  const { service } = await mount(await poolWithState(state))
  const requests = ['First', ' FIRST ', ' ', 'Last'].map(title => ({
    title, designMode: 'automatic' as const, repo: null, relatedRepos: [], tasks: [], description: '', priority: 'normal' as const,
  }))
  const preview = await service.previewCreation(requests)
  expect(preview.rows.map(row => row.status)).toEqual(['ready', 'duplicate', 'invalid', 'ready'])
  expect((await service.snapshot()).requirements).toEqual([])
  const rows = await service.importRequirements(requests, preview.revision)
  expect(rows.map(row => row.status)).toEqual(['created', 'duplicate', 'invalid', 'created'])
  expect((await service.board()).requirements).toMatchObject([
    { stage: 'design', registered: true, waiting: 'manual', flow: { designMode: 'automatic' } },
    { stage: 'design', registered: true, waiting: 'manual', flow: { designMode: 'automatic' } },
  ])
  await expect(service.importRequirements(requests, preview.revision)).rejects.toMatchObject({ details: { reason: 'documentChanged' } })
  await service.pauseAutomation(true)
  await service.startRegistered(rows[0]!.id!)
  expect((await service.board()).requirements[0]?.waiting).toBe('paused')
  expect(executeRole).not.toHaveBeenCalled()
})

it('preserves the untouched first-generation profile before migration without triggering queued work', async () => {
  const legacy = initialState()
  legacy.version = 1
  delete legacy.workflows
  delete legacy.defaultWorkflow
  const item = queueInitial(legacy)
  legacy.stageAutomation = ['analysis']
  const pool = await poolWithState(legacy)
  const { service, close } = await mount(pool)
  await vi.advanceTimersByTimeAsync(0)
  const migrated = await service.snapshot()
  expect(migrated.version).toBe(3)
  expect(migrated.requirements[0]).toMatchObject({ id: item.id, manualResume: true, workflow: { template: 'standard', version: 1 } })
  expect(pool.media.get('requirements_pipeline_v1_backup')?.global).toEqual(legacy)
  expect(pool.versions.get(unitName)).toBe(3)
  expect(executeRole).not.toHaveBeenCalled()
  await close()
  const reopened = await mount(pool)
  expect(await reopened.service.snapshot()).toEqual(migrated)
})

it.each([1, 2] as const)('freezes effective v%s settings without executing old simulation routes', async (version) => {
  const state = initialState()
  state.version = version
  const item = addRequirement(state, { stage: 'design', visit: 2 })
  const diagram = initialWorkflowDiagram()
  diagram.nodes = diagram.nodes.map(node => ({ ...node, name: node.id }))
  const design = diagram.nodes.find(node => node.id === 'design')!
  design.automatic = false
  design.approval = 'automatic'
  design.documentName = 'review-design.md'
  diagram.nodes.push({ id: 'shared', name: 'Shared notes', roleStages: ['design', 'audit'], automatic: true, x: 14, y: 60 })
  diagram.nodes.push({ id: 'other', name: 'Extra notes', roleStages: ['design'], x: 12, y: 200 })
  const done = diagram.nodes.find(node => node.id === 'done')!
  done.roleStages = ['acceptance', 'analysis']
  done.automatic = true
  diagram.routes.find(route => route.source === 'design')!.target = 'audit'
  const standard = state.workflows![0]!
  standard.draft = structuredClone(standard.versions[0]!.definition)
  standard.versions.push({ ...structuredClone(standard.versions[0]!), version: 2 })
  standard.revision++
  if (version === 1) {
    delete state.workflows
    delete state.defaultWorkflow
  } else {
    state.defaultWorkflow = { template: standard.id, version: 2 }
  }
  state.stageAutomation = ['design']
  state.runs.push({ id: randomUUID() as RunId, sessionId: 'previous', item: item.id, repo: item.repo,
    visit: 1, stage: 'analysis', trigger: 'run', template: 'technical-analysis', version: 1,
    status: 'success', outcome: 'completed', started: 0, ended: 1, input: '', result: 'Summary', retryOf: null })
  const old = { ...state, workflowDiagram: diagram }
  const { service, close, pool } = await mount(await poolWithState(old))
  await vi.advanceTimersByTimeAsync(0)
  const snapshot = await service.snapshot()
  expect(pool.media.get(`requirements_pipeline_v${version}_backup`)?.global).toEqual(old)
  expect(snapshot).not.toHaveProperty('workflowDiagram')
  expect(snapshot.version).toBe(3)
  expect(snapshot.runs[0]?.documents).toEqual([{ nodeId: 'analysis', name: 'analysis', fileName: 'analysis.md' }])
  const migrated = snapshot.requirements[0]!
  expect(migrated.workflow).toMatchObject({ template: standard.id, version: 1, lastVisit: 2 })
  if (version === 2) {
    expect(snapshot.defaultWorkflow).toEqual(state.defaultWorkflow)
    expect(snapshot.workflows![0]!.versions[1]).toEqual(standard.versions[1])
    expect(snapshot.workflows![0]!.draft).toEqual(standard.draft)
    expect(snapshot.workflows!.slice(1)).toEqual(state.workflows!.slice(1))
    expect(migrated).toEqual(item)
  }
  const graph = snapshot.workflows![0]!.versions[0]!.definition
  expect(simulateWorkflow(graph, { ...routeInputs(migrated), fail: [] }).steps).toEqual([
    'analysis', 'design', 'development', 'audit', 'acceptance', 'done',
  ])
  expect(graph.nodes.find(node => node.kind === 'end')).toMatchObject({
    completionRole: 'acceptance', automatic: true, documents: [{ fileName: 'completion.md' }],
  })
  const node = nodeFor(snapshot, migrated)!
  expect(node).toMatchObject({ automatic: false, approval: 'automatic' })
  expect(nodeDocuments(node)).toEqual([
    { nodeId: 'design', name: 'design', fileName: 'review-design.md' },
    { nodeId: 'shared', name: 'Shared notes', fileName: 'design.md' },
    { nodeId: 'other', name: 'Extra notes', fileName: 'design.md' },
  ])
  expect(executeRole).not.toHaveBeenCalled()
  await close()
  const reopened = await mount(pool)
  expect(await reopened.service.snapshot()).toEqual(snapshot)
})

it('leaves version one intact when its backup cannot be written', async () => {
  const legacy = initialState()
  legacy.version = 1
  delete legacy.workflows
  delete legacy.defaultWorkflow
  const pool = await poolWithState(legacy)
  pool.failNextWrites = 1
  const { service } = await mount(pool)
  await expect(service.snapshot()).rejects.toMatchObject({ details: { reason: 'storage' } })
  expect(pool.versions.get(unitName)).toBe(1)
  expect(pool.media.get(unitName)?.global).toEqual(legacy)
  expect(executeRole).not.toHaveBeenCalled()
})

it('restores upstream files from a profile with invocation records but no old transition list', async () => {
  const state = initialState()
  state.version = 1
  delete state.workflows
  delete state.defaultWorkflow
  const item = addRequirement(state, { stage: 'design', visit: 2 })
  state.runs.push({ id: randomUUID() as RunId, sessionId: 'before-versions', item: item.id, repo: item.repo,
    visit: 1, stage: 'analysis', trigger: 'run', template: 'technical-analysis', version: 1,
    status: 'success', outcome: 'completed', started: 0, ended: 1, input: '', result: 'Summary', retryOf: null,
    documents: [{ nodeId: 'analysis', name: 'Legacy report', fileName: 'analysis.md' }] })
  const { service } = await mount(await poolWithState(state))
  const updated = await service.snapshot()
  const restored = updated.requirements[0]!
  expect(archivedDocuments(restored, updated.runs, true)).toMatchObject([{ fileName: 'analysis.md' }])
  expect(restored.workflow?.nodes[0]?.status).toBe('historical')
  expect(updated.runs[0]?.decisions).toBeUndefined()
  expect(updated.runs[0]?.stageResult?.verdict).toBe('unverified')
  expect((await service.previewRollback(restored.id)).to).toBe('analysis')
})
