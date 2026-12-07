import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { boot } from '../../../../boot/app-boot/lib/index.js'

const auditResult = 'The audit found a blocking defect.'

class FixtureAdapter extends LlmAdapter {
  holderStarted = Promise.withResolvers()
  releaseHolder = Promise.withResolvers()
  milestoneStarted = Promise.withResolvers()
  releaseMilestone = Promise.withResolvers()
  attempts = 0

  async *stream({ messages }) {
    const prompt = messages.find(message => message.role === 'user')?.content[0]?.text ?? ''
    if (prompt.includes('Queue holder')) {
      this.holderStarted.resolve()
      await this.releaseHolder.promise
    }
    if (prompt.includes('Paused milestone')) {
      this.milestoneStarted.resolve()
      await this.releaseMilestone.promise
    }
    if (prompt.includes('Failed milestone') && ++this.attempts === 1) {
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const text = prompt.startsWith('Report the audit findings.') ? auditResult : 'Role invocation completed.'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

const namespace = 'requirementsPipeline'
const packageName = '@deepseek-ai/dsh-requirements-pipeline'
const config = fileURLToPath(new URL('./cordis.yml', import.meta.url))
const workspace = await mkdtemp(join(process.argv[2] ?? tmpdir(), 'dsh-pipeline-composition-'))
try {
  process.env.DSH_PIPELINE_TEST_STORAGE = join(workspace, 'storage')
  const checkout = join(workspace, 'checkout')
  process.env.DSH_PIPELINE_TEST_DEFAULT_WORKSPACE = checkout
  process.env.DSH_PIPELINE_TEST_ANALYSIS_ROOT = join(workspace, 'analysis')
  await mkdir(process.env.DSH_PIPELINE_TEST_ANALYSIS_ROOT)
  await mkdir(checkout)
  execFileSync('git', ['init', '--initial-branch=main'], { cwd: checkout, stdio: 'pipe', timeout: 10_000 })
  const dirtyFile = join(checkout, 'local.txt')
  const localWork = 'Keep the untracked local changes.\n'
  await writeFile(dirtyFile, localWork)
  const start = () => boot('requirements-pipeline test', config)
  const control = new AbortController()
  const peer = (ctx, principal) => ({
    ctx, principal, id: randomUUID(), signal: control.signal, interactions: 'none',
    dispose: async () => { control.abort() },
  })
  const ctx = await start()
  let committed
  let iterator
  const adapter = new FixtureAdapter()
  try {
    assert.ok(ctx.typert.getPackage(packageName, 'host'))
    const owner = peer(ctx, { kind: 'owner' })
    const request = (method, args = {}) => ({ namespace, method, args, peer: owner })
    const stream = await ctx.typertGateway.stream({ ...request('follow'), signal: control.signal })
    iterator = stream[Symbol.asyncIterator]()
    assert.equal((await iterator.next()).value.revision, 0)
    const rpc = (method, args) => ctx.typertGateway.invoke(request(method, args))
    await rpc('saveTemplate', { template: 'review-checkout', prompt: 'Report the audit findings.' })
    const edited = (await iterator.next()).value
    assert.equal(edited.revision, 1)
    assert.deepEqual(edited.templates.at(-1), { id: 'review-checkout', versions: [{ version: 1, prompt: 'Report the audit findings.' }] })

    const invalid = { code: 'requirementsPipeline/refused', details: { reason: 'invalid' } }
    const diagram = {
      start: 'analysis', end: 'done',
      nodes: [
        { id: 'analysis', name: ' Alternate review ', roleStages: ['analysis'], x: 15, y: 30 },
        { id: 'done', name: 'Complete', roleStages: [], x: 250, y: 30 },
      ],
      routes: [{ source: 'analysis', target: 'done', outcome: 'pass' }],
    }
    assert.equal(Object.hasOwn(edited, 'workflowDiagram'), false)
    await assert.rejects(rpc('setWorkflowDiagram', { diagram: { ...diagram, routes: [] } }), invalid)
    assert.deepEqual(await rpc('snapshot'), edited)
    await rpc('setWorkflowDiagram', { diagram })
    const diagramRevision = (await iterator.next()).value
    const savedDiagram = { ...diagram, nodes: [{ ...diagram.nodes[0], name: 'Alternate review' }, diagram.nodes[1]] }
    assert.deepEqual(diagramRevision, { ...edited, revision: edited.revision + 1, workflowDiagram: savedDiagram })

    await rpc('register', { path: checkout })
    const beforeCreate = (await iterator.next()).value
    const [{ id: repo }] = beforeCreate.repositories
    const criterion = { title: ' Verify checkout ', criteria: ' Local changes remain untouched. ' }
    const form = { title: ' Prepared requirement ', description: ' Keep the checkout intact. ', repo }
    await assert.rejects(rpc('createPrepared', { ...form, tasks: [criterion, { title: 'Incomplete', criteria: ' ' }] }), invalid)
    await assert.rejects(rpc('createPrepared', { ...form, tasks: Array.from({ length: 51 }, () => criterion) }), invalid)
    await assert.rejects(rpc('createPrepared', { ...form, description: 'a'.repeat(16_001), tasks: [] }), invalid)
    assert.deepEqual(await rpc('snapshot'), beforeCreate)

    const id = await rpc('createPrepared', { ...form, tasks: [criterion] })
    const initial = (await iterator.next()).value
    assert.equal(initial.revision, beforeCreate.revision + 1)
    assert.deepEqual(initial.requirements, [{
      id, title: 'Prepared requirement', description: 'Keep the checkout intact.', repo,
      tasks: [{ title: 'Verify checkout', criteria: 'Local changes remain untouched.' }],
      automaticMilestones: [], stage: 'analysis', visit: 1, block: '', feedback: '',
    }])
    const draftId = await rpc('createPrepared', { title: 'Draft', description: ' ', repo, tasks: [] })
    const draft = (await rpc('snapshot')).requirements.find(item => item.id === draftId)
    assert.equal(draft.description, '')
    const invoke = (item, trigger) => rpc('invoke', { id: item, trigger, input: '', retryOf: null })
    await assert.rejects(invoke(draftId, 'run'), { code: 'requirementsPipeline/refused', details: { reason: 'criteria' } })
    assert.equal(await rpc('create', { title: 'Legacy requirement', description: '', repo }), undefined)

    const relatedCheckout = join(workspace, 'related-checkout')
    await mkdir(relatedCheckout)
    execFileSync('git', ['init', '--initial-branch=main'], { cwd: relatedCheckout, stdio: 'pipe', timeout: 10_000 })
    await rpc('register', { path: relatedCheckout })
    const beforeAssociation = await rpc('snapshot')
    const related = beforeAssociation.repositories[1].id
    const missingPrimary = { code: 'requirementsPipeline/refused', details: { reason: 'repositoryRequired' } }
    const missingRepository = { code: 'requirementsPipeline/refused', details: { reason: 'missing' } }
    const unassignedForm = { ...form, title: 'Unassigned requirement', repo: null, relatedRepos: [], tasks: [criterion] }
    await assert.rejects(rpc('createWithRepositories', { ...unassignedForm, relatedRepos: [related] }), missingPrimary)
    await assert.rejects(rpc('createWithRepositories', { ...unassignedForm, repo, relatedRepos: [repo] }), invalid)
    await assert.rejects(rpc('createWithRepositories', { ...unassignedForm, repo, relatedRepos: [related, related] }), invalid)
    await assert.rejects(rpc('createWithRepositories', { ...unassignedForm, repo, relatedRepos: [randomUUID()] }), missingRepository)
    assert.deepEqual(await rpc('snapshot'), beforeAssociation)

    const unassigned = await rpc('createWithRepositories', unassignedForm)
    const multi = await rpc('createWithRepositories', { ...unassignedForm, title: 'Cross-repository draft', repo, relatedRepos: [related], tasks: [] })
    assert.equal((await rpc('snapshot')).requirements.find(item => item.id === unassigned).repo, null)
    assert.deepEqual((await rpc('snapshot')).requirements.find(item => item.id === multi).relatedRepos, [related])
    await assert.rejects(invoke(unassigned, 'run'), missingPrimary)
    const setRepositories = (id, repo, relatedRepos) => rpc('setRepositories', { id, repo, relatedRepos })
    await assert.rejects(setRepositories(id, null, [related]), missingPrimary)
    await setRepositories(multi, null, [])
    const cleared = (await rpc('snapshot')).requirements.find(item => item.id === multi)
    assert.equal(cleared.repo, null)
    assert.equal(Object.hasOwn(cleared, 'relatedRepos'), false)
    await setRepositories(id, repo, [related])

    ctx.effect(() => ctx.llm.registerAdapter(['fixture'], adapter), 'fixture model')
    const waitForRun = async (stage, visit, item = id, status = 'success', retryOf = null) => {
      for (;;) {
        const { done, value } = await iterator.next()
        assert.equal(done, false, 'The pipeline stopped publishing revisions before the invocation completed.')
        const record = value.runs.find(run => run.item === item && run.stage === stage && run.visit === visit && run.retryOf === retryOf && run.status !== 'running')
        if (record) {
          assert.equal(record.status, status, JSON.stringify(record))
          return { state: value, record }
        }
      }
    }
    const setAutomatic = (stage, enabled) => rpc('setStageAutomatic', { stage, enabled })
    const setMilestone = (id, stage, enabled) => rpc('setMilestoneAutomation', { id, stage, enabled })
    const bindAuto = async (stage, template) => {
      await rpc('bindRole', { stage, trigger: 'run', binding: { template, version: 1 } })
      await setMilestone(id, stage, true)
    }
    const stageOf = state => state.requirements.find(item => item.id === id).stage
    await bindAuto('analysis', 'technical-analysis')
    const analysis = await waitForRun('analysis', 1)
    assert.equal(stageOf(analysis.state), 'design')
    assert.equal(analysis.record.repo, repo)
    assert.equal(analysis.state.runs.some(run => run.item === unassigned), false)
    await assert.rejects(setRepositories(id, related, []), invalid)
    assert.deepEqual((await rpc('snapshot')).requirements.find(item => item.id === id).relatedRepos, [related])
    await invoke(id, 'finalize')
    await waitForRun('design', 2)
    await bindAuto('audit', 'review-checkout')
    await bindAuto('development', 'development')
    await rpc('confirm', { id })
    assert.equal(stageOf((await waitForRun('development', 3)).state), 'audit')
    const audit = await waitForRun('audit', 4)
    assert.equal(audit.record.result, auditResult)
    assert.equal(stageOf(audit.state), 'audit')
    await rpc('sendBack', { id, reason: 'Fix the audit finding.' })
    assert.equal(stageOf(await rpc('snapshot')), 'rework')
    await bindAuto('rework', 'rework')
    assert.equal(stageOf((await waitForRun('rework', 5)).state), 'audit')
    assert.equal(stageOf((await waitForRun('audit', 6)).state), 'audit')
    await rpc('confirm', { id })
    assert.equal(stageOf(await rpc('snapshot')), 'acceptance')
    assert.equal(await readFile(dirtyFile, 'utf8'), localWork)

    const setPriority = (id, priority) => rpc('setPriority', { id, priority })
    const exclude = (id, excluded) => rpc('setAutoExcluded', { id, excluded })
    await assert.rejects(setAutomatic('design', true), {
      code: 'gateway/input-invalid', details: { endpoint: 'requirementsPipeline/setStageAutomatic', field: 'stage' },
    })
    await setAutomatic('analysis', false)
    await rpc('bindRole', { stage: 'analysis', trigger: 'run', binding: { template: 'technical-analysis', version: 1 } })
    assert.deepEqual((await rpc('snapshot')).stageAutomation, [])
    const createMilestone = (title, priority) => rpc('createMilestone', { title, description: '', repo, relatedRepos: [], tasks: [criterion], priority })
    const holder = await createMilestone('Queue holder', 'urgent')
    const highestFirst = await createMilestone('First urgent', 'urgent')
    const raised = await createMilestone('Raised while waiting', 'low')
    const legacyNormal = await rpc('createPrepared', { ...form, title: 'Legacy priority', tasks: [criterion] })
    const explicitNormal = await createMilestone('Explicit normal', 'normal')
    const lowest = await createMilestone('Low priority', 'low')
    const excluded = await createMilestone('Excluded while waiting', 'urgent')
    await setAutomatic('analysis', true)
    await adapter.holderStarted.promise
    assert.equal((await rpc('snapshot')).runs.at(-1).item, holder)
    await setPriority(raised, 'urgent')
    await exclude(excluded, true)
    await exclude(holder, true)
    const paused = await rpc('snapshot')
    assert.equal(paused.runs.at(-1).status, 'running')
    adapter.releaseHolder.resolve()
    assert.equal((await waitForRun('analysis', 1, holder)).state.requirements.find(item => item.id === holder).stage, 'analysis')
    const drained = (await waitForRun('analysis', 1, lowest)).state
    const automaticRuns = drained.runs.filter(run => [holder, highestFirst, raised, legacyNormal, explicitNormal, lowest, excluded].includes(run.item))
    assert.deepEqual(automaticRuns.map(run => run.item), [holder, highestFirst, raised, legacyNormal, explicitNormal, lowest])
    assert.equal(drained.requirements.find(item => item.id === legacyNormal).priority, undefined)
    assert.equal(drained.requirements.find(item => item.id === raised).priority, 'urgent')
    await invoke(excluded, 'run')
    const manual = await waitForRun('analysis', 1, excluded)
    assert.equal(manual.state.requirements.find(item => item.id === excluded).stage, 'analysis')
    await rpc('confirm', { id: excluded })
    const advanced = await rpc('snapshot')
    assert.equal(advanced.requirements.find(item => item.id === excluded).stage, 'design')
    assert.equal(advanced.requirements.find(item => item.id === excluded).autoExcluded, true)

    await setAutomatic('analysis', false)
    const pausedMilestone = await createMilestone('Paused milestone', 'normal')
    const failedMilestone = await createMilestone('Failed milestone', 'normal')
    const manualMilestone = await createMilestone('Manual milestone', 'normal')
    await setMilestone(pausedMilestone, 'analysis', true)
    await adapter.milestoneStarted.promise
    await setMilestone(pausedMilestone, 'analysis', false)
    assert.equal((await rpc('snapshot')).runs.at(-1).status, 'running')
    adapter.releaseMilestone.resolve()
    const stopped = await waitForRun('analysis', 1, pausedMilestone)
    assert.equal(stopped.state.requirements.find(item => item.id === pausedMilestone).stage, 'analysis')
    await rpc('confirm', { id: pausedMilestone })

    await setMilestone(failedMilestone, 'analysis', true)
    const failed = await waitForRun('analysis', 1, failedMilestone, 'failed')
    await setMilestone(failedMilestone, 'development', true)
    await rpc('invoke', { id: failedMilestone, trigger: 'run', input: '', retryOf: failed.record.id })
    const retried = await waitForRun('analysis', 1, failedMilestone, 'success', failed.record.id)
    assert.equal(retried.state.requirements.find(item => item.id === failedMilestone).stage, 'design')
    await assert.rejects(rpc('confirm', { id: failedMilestone }), {
      code: 'requirementsPipeline/refused', details: { reason: 'result' },
    })
    await invoke(failedMilestone, 'finalize')
    const finalized = await waitForRun('design', 2, failedMilestone)
    assert.equal(finalized.state.requirements.find(item => item.id === failedMilestone).stage, 'design')

    const defaults = { analysis: false, design: 'automatic', audit: false }
    const concurrency = { global: 8, analysis: 2, design: 2, development: 1, rework: 1, audit: 2 }
    await assert.rejects(rpc('setConcurrency', { concurrency: { ...concurrency, global: 7 } }), invalid)
    await rpc('setConcurrency', { concurrency })
    await rpc('setDefaults', { defaults })
    const analysisForm = { description: '', repo: null, relatedRepos: [], tasks: [], priority: 'normal' }
    const skipped = await rpc('createWithAnalysis', { request: { ...analysisForm, title: 'Skip analysis', flow: defaults } })
    let upgraded = await rpc('snapshot')
    assert.deepEqual(upgraded.defaults, defaults)
    assert.deepEqual(upgraded.concurrency, concurrency)
    const skippedItem = upgraded.requirements.find(item => item.id === skipped)
    assert.equal(skippedItem.stage, 'design')
    assert.equal(skippedItem.analysis, undefined)
    assert.deepEqual(await rpc('previewAnalysis', { repo: null, relatedRepos: [] }), { kind: 'default', path: checkout })
    const firstAnalysis = await rpc('createWithAnalysis', { request: {
      ...analysisForm, title: 'Automatically analyze a repository-free requirement', flow: { ...defaults, analysis: true },
    } })
    assert.ok(firstAnalysis)
    const completed = await waitForRun('analysis', 1, firstAnalysis)
    const analyzed = completed.state.requirements.find(item => item.id === firstAnalysis)
    assert.equal(analyzed.stage, 'design')
    assert.equal(analyzed.analysis.status, 'success')
    assert.equal(analyzed.analysis.workspace.path, checkout)
    assert.equal(completed.record.initialAnalysis, true)
    assert.equal(completed.record.sessionId, analyzed.analysis.sessionId)
    assert.equal(completed.record.repo, null)

    await setAutomatic('audit', true)
    const schedule = { stage: 'audit', action: 'drain', frequency: 'daily', time: '06:00', timeZone: 'Asia/Shanghai' }
    await rpc('addSchedule', { request: schedule })
    const savedSchedule = (await rpc('snapshot')).schedules[0]
    assert.match(savedSchedule.id, /^[\da-f-]+$/u)
    assert.equal(savedSchedule.frequency, 'daily')
    assert.ok(savedSchedule.nextAt > Date.now())
    await assert.rejects(rpc('addSchedule', { request: schedule }), { code: 'requirementsPipeline/refused' })
    await rpc('removeSchedule', { id: savedSchedule.id })
    assert.deepEqual((await rpc('snapshot')).schedules, [])
    await rpc('addSchedule', { request: schedule })
    committed = await rpc('snapshot')
    assert.deepEqual(committed.stageAutomation, ['audit'])
    assert.deepEqual(committed.requirements.find(item => item.id === failedMilestone).automaticMilestones, ['analysis', 'development'])
    assert.equal(committed.runs.some(run => run.item === manualMilestone), false)

    // Drain any last committed revision before testing cancellation of a pending read.
    const last = await iterator.next()
    assert.equal(last.value.revision, committed.revision)
    const cancelled = assert.rejects(iterator.next(), { code: 'gateway/cancelled' })
    control.abort()
    await cancelled

    const guest = { ...peer(ctx, { kind: 'fixture-guest' }), signal: AbortSignal.timeout(5_000) }
    await assert.rejects(ctx.typertGateway.invoke({ ...request('snapshot'), peer: guest }), { code: 'remote-access/denied' })
    await assert.rejects(ctx.typertGateway.invoke({ ...request('setWorkflowDiagram', { diagram }), peer: guest }), { code: 'remote-access/denied' })

    const pipeline = [...ctx.loader.entries()].find(entry => entry.options.name === packageName)
    assert.ok(pipeline)
    await pipeline.update({ ...pipeline.options, disabled: true })
    await ctx.loader.await()
    assert.equal(ctx.get(namespace), undefined)
    assert.equal(ctx.typert.getPackage(packageName, 'host'), undefined)
  } finally {
    adapter.releaseHolder.resolve()
    adapter.releaseMilestone.resolve()
    try {
      await iterator?.return?.()
    } finally {
      control.abort()
      await ctx.fiber.dispose()
    }
  }
  const reopened = await start()
  try {
    assert.deepEqual(await reopened.requirementsPipeline.snapshot(), committed)
  } finally {
    await reopened.fiber.dispose()
  }
  process.stdout.write('Requirements pipeline revisions survive Loader restart.\n')
} finally {
  await rm(workspace, { recursive: true, force: true })
}
