import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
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
  parallelStarted = Promise.withResolvers()
  releaseParallel = Promise.withResolvers()
  parallelNodes = new Set()
  replyStarted = Promise.withResolvers()
  releaseReply = Promise.withResolvers()
  rollbackStarted = Promise.withResolvers()
  attempts = 0
  prompts = []

  async listModels(provider) {
    return ['fixture', 'reviewer'].map(id => ({ provider, id, name: id }))
  }

  async resolveModel(provider, id) {
    return { provider, id, name: id, reasoning: { efforts: [{ id: 'careful', name: 'Careful' }] } }
  }

  async *stream({ messages, signal }) {
    const prompt = messages.findLast(message => message.role === 'user')?.content[0]?.text ?? ''
    this.prompts.push(prompt)
    const marker = prompt.lastIndexOf('\n\n{')
    const targets = marker === -1 ? [] : JSON.parse(prompt.slice(marker + 2)).archiveTargets ?? []
    const archives = messages.slice(messages.findLastIndex(message => message.role === 'user') + 1)
      .filter(message => message.role === 'tool').length
    if (prompt.includes('"truncated": true') && prompt.startsWith('# 设计讨论')) {
      if (!archives) {
        const name = 'read_pipeline_document'
        const id = 'read-whole-input'
        const args = JSON.stringify({ nodeId: 'analysis' })
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      this.fullInput = JSON.stringify(messages.at(-1)).includes('End of the pinned document.')
    }
    if (prompt === 'Continue checking the design') {
      this.replyStarted.resolve()
      await this.releaseReply.promise
    }
    if (prompt.includes('Parallel checkout exercise') && ['development', 'related'].includes(targets[0]?.nodeId)) {
      this.parallelNodes.add(targets[0].nodeId)
      if (this.parallelNodes.size === 2) this.parallelStarted.resolve()
      await this.releaseParallel.promise
    }
    if (prompt.includes('Queue holder')) {
      this.holderStarted.resolve()
      await this.releaseHolder.promise
    }
    if (prompt.includes('Paused milestone')) {
      this.milestoneStarted.resolve()
      await this.releaseMilestone.promise
    }
    if (prompt.includes('Cancel an active design') && prompt.startsWith('# 设计讨论')) {
      this.rollbackStarted.resolve()
      if (!signal.aborted) await new Promise(resolve => { signal.addEventListener('abort', resolve, { once: true }) })
      signal.throwIfAborted()
    }
    if (!archives && prompt.startsWith('Prepare a requirement draft')) {
      const id = 'intake-draft'
      const name = 'save_requirement_draft'
      const args = JSON.stringify({ title: 'Export weekly reports', description: 'Keep the selected filters.',
        tasks: [{ title: 'Download the report', criteria: 'The CSV rows match the report filters.' }] })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    if (!archives && prompt.includes('save_pipeline_draft')) {
      const name = 'save_pipeline_draft'
      const id = 'draft-call'
      const args = JSON.stringify({ markdown: '# Generated draft\n\nReview the session decisions.' })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    const omitArchive = !archives && prompt.includes('Failed milestone') && ++this.attempts === 1
    if (targets[archives] && !omitArchive) {
      const { nodeId, fileName } = targets[archives]
      const name = 'save_pipeline_document'
      const id = `archive-${archives}`
      const args = JSON.stringify({ nodeId, markdown: `# Archived ${fileName}\n\nFull analysis for the next stage.\n` })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    if (targets.length && archives === targets.length && !omitArchive) {
      const name = 'submit_pipeline_result'
      const id = 'verdict'
      const verdict = prompt.startsWith('Report the audit findings.') ? 'fail' : 'pass'
      const criteria = JSON.parse(prompt.slice(marker + 2)).subtasks.map((_, index) => ({ index: index + 1, verdict, evidence: 'Inspected the checkout.' }))
      const args = JSON.stringify({ verdict, summary: verdict === 'fail' ? auditResult : 'Checked the result.', criteria, tests: [] })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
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
  process.env.DSH_HOME = workspace
  process.env.DSH_PIPELINE_TEST_STORAGE = join(workspace, 'storage')
  process.env.DSH_PIPELINE_TEST_SESSIONS = join(workspace, 'sessions')
  const checkout = join(workspace, 'checkout')
  process.env.DSH_PIPELINE_TEST_DEFAULT_WORKSPACE = checkout
  process.env.DSH_PIPELINE_TEST_ANALYSIS_ROOT = join(workspace, 'analysis')
  await mkdir(process.env.DSH_PIPELINE_TEST_ANALYSIS_ROOT, { mode: 0o700 })
  await mkdir(checkout)
  execFileSync('git', ['init', '--initial-branch=main'], { cwd: checkout, stdio: 'pipe', timeout: 10_000 })
  const git = (...args) => execFileSync('git', args, { cwd: checkout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000 }).trim()
  await writeFile(join(checkout, 'tracked.txt'), 'Tracked before the requirement.\n')
  git('add', 'tracked.txt')
  git('-c', 'user.name=Pipeline Test', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'Baseline')
  const checkpoint = git('rev-parse', 'HEAD')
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
    const factory = (await iterator.next()).value
    assert.equal(factory.revision, 0)
    assert.deepEqual(factory.templates.map(({ id, versions }) => [id, versions[0].version, versions[0].prompt.split('\n')[0]]), [
      ['technical-analysis', 1, '# 技术分析'],
      ['design-chat', 1, '# 设计讨论'],
      ['design-finalize', 1, '# 设计定稿'],
      ['development', 1, '# 开发实现'],
      ['rework', 1, '# 开发返工'],
      ['audit', 1, '# 审计复核'],
      ['acceptance-chat', 1, '# 验收讨论'],
      ['acceptance-finalize', 1, '# 验收定稿'],
    ])
    const rpc = (method, args) => ctx.typertGateway.invoke(request(method, args))
    await rpc('saveTemplate', { template: 'review-checkout', prompt: 'Report the audit findings.' })
    const edited = (await iterator.next()).value
    assert.equal(edited.revision, 1)
    assert.deepEqual(edited.templates.at(-1), { id: 'review-checkout', versions: [{ version: 1, prompt: 'Report the audit findings.' }] })

    const invalid = { code: 'requirementsPipeline/refused', details: { reason: 'invalid' } }
    const standard = edited.workflows.find(value => value.id === 'standard')
    const definition = structuredClone(standard.versions[0].definition)
    Object.assign(definition.nodes.find(value => value.id === 'analysis'), {
      name: 'Alternate review', documents: ['anliyze.md'], position: { x: 15, y: 30 },
    })
    Object.assign(definition.nodes.find(value => value.id === 'audit'), { name: 'Audit record', documents: ['release-audit.md'] })
    const edit = { template: standard.id, revision: standard.revision, definition, name: standard.name, publish: true }
    assert.equal(Object.hasOwn(edited, 'workflowDiagram'), false)
    await assert.rejects(rpc('saveWorkflow', { edit: { ...edit, definition: { ...definition, routes: [] } } }), invalid)
    const unsafe = structuredClone(edit)
    unsafe.definition.nodes.find(node => node.id === 'analysis').documents = ['../design.md']
    await assert.rejects(rpc('saveWorkflow', { edit: unsafe }), invalid)
    assert.deepEqual(await rpc('snapshot'), edited)
    await rpc('saveWorkflow', { edit })
    const published = (await iterator.next()).value
    assert.equal(published.events.at(-1).operation, 'saveWorkflow')
    assert.deepEqual(published.workflows[0].versions[0], standard.versions[0])
    assert.deepEqual(published.workflows[0].versions[1].definition, definition)
    assert.deepEqual(published.defaultWorkflow, edited.defaultWorkflow)
    await rpc('setDefaultWorkflow', { reference: { template: standard.id, version: 2 } })
    assert.equal((await iterator.next()).value.defaultWorkflow.version, 2)

    await rpc('register', { path: checkout })
    const beforeCreate = (await iterator.next()).value
    const [{ id: repo }] = beforeCreate.repositories
    const criteria = [{ title: 'Verify checkout', criteria: 'Local changes remain untouched.' }]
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
      id, title: 'Prepared requirement', description: 'Keep the checkout intact.', repo, flow: { ...beforeCreate.defaults, designMode: 'interactive' }, waiting: 'board',
      workflow: { template: 'standard', version: 2, groups: [], reworks: [], lastVisit: 1,
        nodes: [{ nodeId: 'analysis', visit: 1, status: 'active', parents: [], path: [] }] },
      tasks: [{ title: 'Verify checkout', criteria: 'Local changes remain untouched.' }],
      automaticMilestones: [], stage: 'analysis', visit: 1, block: '', feedback: '',
      transitions: [{ stage: 'analysis', visit: 1, actor: 'owner' }],
    }])
    await rpc('setDefaultWorkflow', { reference: edited.defaultWorkflow })
    assert.equal((await iterator.next()).value.requirements[0].workflow.version, 2)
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
    const waitForRun = async (stage, visit, item = id, status = 'success', retryOf = null, trigger, sessionId) => {
      for (;;) {
        const { done, value } = await iterator.next()
        assert.equal(done, false, 'The pipeline stopped publishing revisions before the invocation completed.')
        const record = value.runs.find(run => run.item === item && run.stage === stage && run.visit === visit
          && run.retryOf === retryOf && run.status !== 'running' && (trigger === undefined || run.trigger === trigger)
          && (sessionId === undefined || run.sessionId === sessionId))
        if (record) {
          assert.equal(record.status, status, JSON.stringify(record))
          return { state: value, record }
        }
      }
    }
    const setAutomatic = (stage, enabled) => rpc('setStageAutomatic', { stage, enabled })
    const bindAuto = async (stage, template) => {
      await rpc('bindRole', { stage, trigger: 'run', binding: { template, version: 1 } })
      await setAutomatic(stage, true)
    }
    const stageOf = state => state.requirements.find(item => item.id === id).stage
    await bindAuto('analysis', 'technical-analysis')
    const analysis = await waitForRun('analysis', 1)
    assert.deepEqual(analysis.record.execution, {
      model: { provider: 'fixture', model: 'fixture' }, role: 'analysis', preset: 'requirements-management', source: 'host', deniedTools: [],
    })
    assert.equal(stageOf(analysis.state), 'design')
    assert.equal(analysis.record.repo, repo)
    assert.deepEqual(analysis.record.documents, [{ nodeId: 'analysis', name: 'Alternate review', fileName: 'anliyze.md' }])
    assert.equal(analysis.state.runs.some(run => run.item === unassigned), false)
    await assert.rejects(setRepositories(id, related, []), invalid)
    assert.deepEqual((await rpc('snapshot')).requirements.find(item => item.id === id).relatedRepos, [related])
    const document = { id, nodeId: 'analysis', runId: analysis.record.id }
    const expected = '# Archived anliyze.md\n\nFull analysis for the next stage.\n'
    assert.notEqual(analysis.record.result, expected)
    assert.equal(await rpc('readDocument', document), expected)
    const fullDocument = '# Owner edited the analysis.\n' + 'Long content. '.repeat(320) + 'End of the pinned document.'
    await rpc('saveDocument', { ...document, expected, markdown: fullDocument })
    const versions = await rpc('documentHistory', { id, nodeId: 'analysis' })
    assert.deepEqual(versions.map(entry => entry.author), ['agent', 'owner'])
    assert.equal(await rpc('documentRevision', { ...document, revision: versions[0].id }), expected)
    assert.equal(await rpc('documentRevision', { ...document, revision: versions[1].id }), fullDocument)
    assert.equal(await readFile(join(workspace, 'data/requirements-pipeline/documents', id, analysis.record.id, 'analysis', 'anliyze.md'), 'utf8'),
      expected)
    assert.equal(await rpc('readDocument', document), fullDocument)
    const designSession = await rpc('openDesignDiscussion', { id })
    const discussion = await waitForRun('design', 2, id, 'success', null, 'chat')
    assert.equal(discussion.record.sessionId, designSession)
    const expectedWorkspace = await realpath(join(process.env.DSH_PIPELINE_TEST_ANALYSIS_ROOT, `requirement-${id}`))
    const storedDesign = await ctx.sessionPersistence.stat(designSession)
    assert.equal(storedDesign.header.cwd, expectedWorkspace)
    assert.equal(await realpath(join(expectedWorkspace, 'checkout')), checkout)
    assert.equal(await realpath(join(expectedWorkspace, 'related-checkout')), relatedCheckout)
    const group = await ctx.workspaceRegistry.resolveByPath(expectedWorkspace)
    assert.equal(group.title, 'Prepared requirement')
    assert.ok(group.sessionIds.includes(designSession))
    assert.ok(group.sessionIds.includes(analysis.record.sessionId))
    await group.detachSession(analysis.record.sessionId)
    assert.ok(!group.sessionIds.includes(analysis.record.sessionId))
    await rpc('groupSession', { id: analysis.record.sessionId })
    assert.ok(group.sessionIds.includes(analysis.record.sessionId))
    assert.equal(await rpc('openDesignDiscussion', { id }), designSession)
    assert.ok(adapter.prompts.at(-1).includes('# Owner edited the analysis.'))
    assert.equal(adapter.fullInput, true)
    assert.equal(discussion.record.inputs[0].revision, versions[1].id)
    const resumeClosed = sessionId => ctx.agents.resume({ resumeSessionId: sessionId })
    const live = ctx.agents.get(designSession)
    live.followup({ id: 'review-more', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Continue checking the design' }] })
    await adapter.replyStarted.promise
    try {
      const during = await rpc('snapshot')
      assert.equal(during.runs.find(entry => entry.sessionId === designSession).turnActive, true)
      for (const checkoutId of [repo, related]) {
        await assert.rejects(rpc('change', { id: checkoutId, branch: 'main' }), {
          code: 'requirementsPipeline/refused', details: { reason: 'running' },
        })
      }
    } finally { adapter.releaseReply.resolve() }
    await live.whenIdle()
    while ((await rpc('snapshot')).runs.find(entry => entry.sessionId === designSession).turnActive) await iterator.next()
    git('switch', '-c', 'alternate')
    live.followup({ id: 'review-other', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Different checkout' }] })
    await live.whenIdle()
    assert.equal((await rpc('snapshot')).runs.find(entry => entry.sessionId === designSession).turnIssue, 'changed')
    assert.ok(!adapter.prompts.includes('Different checkout'))
    git('switch', 'main')
    await rpc('endDiscussion', { sessionId: designSession })
    assert.equal(stageOf(await rpc('snapshot')), 'design')
    await assert.rejects(resumeClosed(designSession), /pipeline Session is closed/u)
    await assert.rejects(resumeClosed(analysis.record.sessionId), /pipeline Session is closed/u)
    const newDesign = await rpc('openDesignDiscussion', { id })
    assert.notEqual(newDesign, designSession)
    const generated = await waitForRun('design', 2, id, 'success', null, 'chat', newDesign)
    assert.equal(generated.record.sessionId, newDesign)
    await rpc('generateDiscussionDraft', { sessionId: newDesign, nodeId: 'design' })
    const generatedDraft = (await rpc('snapshot')).runs.find(run => run.sessionId === newDesign).drafts[0]
    assert.ok(generatedDraft.markdown.includes('Generated draft'))
    await assert.rejects(rpc('finalizeDiscussion', { criteria, sessionId: newDesign, expected: [{ ...generatedDraft, markdown: 'stale' }], returnReason: null }),
      { code: 'requirementsPipeline/refused', details: { reason: 'documentChanged' } })
    const finalDesign = { nodeId: 'design', markdown: '# Confirmed design\n' }
    await rpc('saveDiscussionDraft', { sessionId: newDesign, nodeId: generatedDraft.nodeId, expected: generatedDraft.markdown, markdown: finalDesign.markdown })
    await bindAuto('audit', 'review-checkout')
    await bindAuto('development', 'development')
    await rpc('finalizeDiscussion', { criteria, sessionId: newDesign, expected: [finalDesign], returnReason: null })
    assert.equal(await rpc('readSessionArchive', { sessionId: newDesign, nodeId: 'design' }), finalDesign.markdown)
    await assert.rejects(resumeClosed(newDesign), /pipeline Session is closed/u)
    assert.equal(stageOf((await waitForRun('development', 3)).state), 'audit')
    const audit = await waitForRun('audit', 4)
    assert.equal(audit.record.result, auditResult)
    assert.equal(stageOf(audit.state), 'audit')
    assert.equal(audit.record.documents[0].fileName, 'release-audit.md')
    assert.equal(audit.record.stageResult.verdict, 'fail')
    const review = (record, action, reason = '') => rpc('review', { request: {
      id: record.item, runId: record.id, visit: record.visit, reviewId: record.reviewId, action, reason,
    } })
    assert.match(await rpc('readSessionArchive', { sessionId: audit.record.sessionId, nodeId: 'audit' }), /Full analysis/u)
    await assert.rejects(review(audit.record, 'approve'), { code: 'requirementsPipeline/refused', details: { reason: 'result' } })
    await review(audit.record, 'return', 'Fix the audit finding.')
    const returned = await rpc('snapshot')
    assert.equal(stageOf(returned), 'rework')
    assert.deepEqual(returned.runs.find(run => run.id === audit.record.id).documents, [
      { nodeId: 'audit', name: 'Audit record', fileName: 'release-audit.md' },
    ])
    await bindAuto('audit', 'audit')
    await bindAuto('rework', 'rework')
    assert.equal(stageOf((await waitForRun('rework', 5)).state), 'audit')
    const secondAudit = await waitForRun('audit', 6)
    assert.equal(stageOf(secondAudit.state), 'audit')
    await review(secondAudit.record, 'approve')
    assert.equal(stageOf(await rpc('snapshot')), 'acceptance')
    const acceptance = await rpc('openDesignDiscussion', { id })
    await waitForRun('acceptance', 7)
    assert.equal(stageOf(await rpc('snapshot')), 'acceptance')
    const verdict = { nodeId: 'acceptance', markdown: '# Acceptance passed\n' }
    await rpc('saveDiscussionDraft', { sessionId: acceptance, nodeId: verdict.nodeId, expected: null, markdown: verdict.markdown })
    await rpc('finalizeDiscussion', { criteria, sessionId: acceptance, expected: [verdict], returnReason: null })
    assert.equal(await rpc('readSessionArchive', { sessionId: acceptance, nodeId: verdict.nodeId }), verdict.markdown)
    const finished = await rpc('snapshot')
    assert.equal(stageOf(finished), 'done')
    assert.deepEqual(finished.requirements.find(item => item.id === id).transitions, [
      { stage: 'analysis', visit: 1, actor: 'owner' },
      { stage: 'design', visit: 2, actor: 'analysis' },
      { stage: 'development', visit: 3, actor: 'owner' },
      { stage: 'audit', visit: 4, actor: 'development' },
      { stage: 'rework', visit: 5, actor: 'owner', reason: 'Fix the audit finding.' },
      { stage: 'audit', visit: 6, actor: 'rework' },
      { stage: 'acceptance', visit: 7, actor: 'owner' },
      { stage: 'done', visit: 8, actor: 'owner' },
    ])

    for (const { id: template, versions: [{ prompt }] } of factory.templates) {
      if (template === 'design-finalize' || template === 'acceptance-finalize') continue
      const execution = template === 'technical-analysis' ? '在多仓库工作区中核对所链接的仓库。' : '在需求的主仓库中工作。'
      const instruction = template.endsWith('-chat') ? '围绕原始需求和上游定档讨论当前节点' : execution
      assert.ok(adapter.prompts.some(message => message.startsWith(`${prompt}\n\n${instruction}`)
        && message.includes('"title": "Prepared requirement"') && message.includes('Local changes remain untouched.')), template)
    }
    assert.equal(await readFile(dirtyFile, 'utf8'), localWork)

    const setPriority = (id, priority) => rpc('setPriority', { id, priority })
    const exclude = (id, excluded) => rpc('setAutoExcluded', { id, excluded })
    await assert.rejects(setAutomatic('unknown-stage', true), {
      code: 'gateway/input-invalid', details: { endpoint: 'requirementsPipeline/setStageAutomatic', field: 'stage' },
    })
    await setAutomatic('design', true)
    assert.ok((await rpc('snapshot')).stageAutomation.includes('design'))
    for (const stage of ['analysis', 'design', 'development', 'audit', 'rework']) await setAutomatic(stage, false)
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
    const queuedForRemoval = await rpc('createWithAnalysis', { request: {
      title: 'Remove queued analysis', description: '', repo, relatedRepos: [], tasks: [], priority: 'urgent',
    } })
    const beforeRemoval = await rpc('snapshot')
    assert.equal(beforeRemoval.requirements.find(item => item.id === queuedForRemoval).analysis.status, 'queued')
    await assert.rejects(rpc('removeRequirement', { id: holder }), {
      code: 'requirementsPipeline/refused', details: { reason: 'running' },
    })
    assert.deepEqual(await rpc('snapshot'), beforeRemoval)
    await rpc('removeRequirement', { id: queuedForRemoval })
    await setPriority(raised, 'urgent')
    await exclude(excluded, true)
    await exclude(holder, true)
    const paused = await rpc('snapshot')
    assert.equal(paused.runs.at(-1).status, 'running')
    adapter.releaseHolder.resolve()
    assert.equal((await waitForRun('analysis', 1, holder)).state.requirements.find(item => item.id === holder).stage, 'analysis')
    const drained = (await waitForRun('analysis', 1, lowest)).state
    assert.equal(drained.requirements.some(item => item.id === queuedForRemoval), false)
    assert.equal(drained.runs.some(run => run.item === queuedForRemoval), false)
    const automaticRuns = drained.runs.filter(run => [holder, highestFirst, raised, legacyNormal, explicitNormal, lowest, excluded].includes(run.item))
    assert.deepEqual(automaticRuns.map(run => run.item), [holder, highestFirst, raised, legacyNormal, explicitNormal, lowest])
    assert.equal(drained.requirements.find(item => item.id === legacyNormal).priority, undefined)
    assert.equal(drained.requirements.find(item => item.id === raised).priority, 'urgent')
    await invoke(excluded, 'run')
    const manual = await waitForRun('analysis', 1, excluded)
    assert.equal(manual.state.requirements.find(item => item.id === excluded).stage, 'analysis')
    await review(manual.record, 'approve')
    const advanced = await rpc('snapshot')
    assert.equal(advanced.requirements.find(item => item.id === excluded).stage, 'design')
    assert.equal(advanced.requirements.find(item => item.id === excluded).autoExcluded, true)

    await setAutomatic('analysis', false)
    const parallel = await rpc('createWithAnalysis', { request: {
      title: 'Parallel checkout exercise', description: '', repo, relatedRepos: [related], tasks: [criterion], priority: 'normal',
      workflow: { template: 'multi-repo', version: 1 }, designMode: 'automatic',
    } })
    await setAutomatic('design', true)
    const designReport = (await waitForRun('design', 1, parallel)).record
    assert.equal(designReport.trigger, 'finalize')
    assert.equal(designReport.template, 'design-finalize')
    assert.equal(designReport.approval, 'pending')
    await setAutomatic('design', false)
    await rpc('setConcurrency', { concurrency: { ...factory.concurrency, development: 2 } })
    await setAutomatic('development', true)
    await review(designReport, 'approve')
    await adapter.parallelStarted.promise
    const parallelBoard = await rpc('board')
    const simultaneous = parallelBoard.runs.filter(run => run.item === parallel && run.status === 'running')
    assert.deepEqual(simultaneous.map(run => run.repo), [repo, related])
    assert.equal(parallelBoard.requirements.find(item => item.id === parallel).branches.length, 2)
    assert.notEqual(simultaneous[0].sessionId, simultaneous[1].sessionId)
    await assert.rejects(rpc('addCriterion', { id: parallel, ...criterion }),
      { code: 'requirementsPipeline/refused', details: { reason: 'running' } })
    await setAutomatic('development', false)
    adapter.releaseParallel.resolve()
    let joined
    while (!joined) {
      const { value } = await iterator.next()
      joined = value.requirements.find(item => item.id === parallel && item.stage === 'audit')
    }
    assert.equal(joined.workflow.groups[0].closed, true)
    assert.deepEqual(joined.workflow.nodes.at(-1).parents, [2, 3])
    await invoke(parallel, 'run')
    const jointAudit = await waitForRun('audit', 4, parallel)
    assert.deepEqual(jointAudit.record.inputs.map(entry => entry.nodeId), ['design', 'development', 'related'])
    await rpc('removeRequirement', { id: parallel })
    await rpc('setConcurrency', { concurrency: factory.concurrency })

    const models = await rpc('modelCatalog')
    assert.equal(models.options.find(entry => entry.model === 'reviewer').efforts[0].id, 'careful')
    const profile = {
      id: 'analysis', stage: 'analysis', name: 'Technical analysis', calls: { run: { template: 'technical-analysis', version: 1 } },
      revision: 0, deniedTools: ['write_file'], model: { provider: 'fixture', model: 'reviewer', reasoningEffort: 'careful' },
    }
    await assert.rejects(rpc('saveRole', { profile: { ...profile, model: { provider: 'fixture', model: 'absent' } } }),
      { code: 'requirementsPipeline/refused', details: { reason: 'modelUnavailable' } })
    await rpc('saveRole', { profile })
    const selectedPrompt = { template: 'checkout-notes', version: 1 }
    const selectedText = 'Summarize the checkout without editing files.'
    await rpc('saveTemplate', { template: selectedPrompt.template, prompt: selectedText })
    const custom = { ...profile, id: 'analysis-secondary', name: 'Secondary', revision: 0, deniedTools: ['write_file', 'edit_file'],
      alternatives: { run: [selectedPrompt, { template: 'review-checkout', version: 1 }] } }
    await rpc('saveRole', { profile: custom })
    const research = factory.workflows.find(flow => flow.id === 'research').versions[0].definition
    const evaluate = structuredClone(research)
    Object.assign(evaluate.nodes[1], { role: custom.id, model: { provider: 'fixture', model: 'fixture' },
      promptBindings: { run: selectedPrompt }, deniedTools: ['apply_patch'] })
    const customFlow = await rpc('saveWorkflow', { edit: { name: 'Node override', template: null, revision: 0, definition: evaluate, publish: true } })
    const researchItem = await rpc('createWithAnalysis', { request: {
      title: 'Read-only research', description: '', repo: null, relatedRepos: [], tasks: [criterion], priority: 'normal',
      workflow: { template: customFlow, version: 1 },
    } })
    const firstPrompt = adapter.prompts.length
    await invoke(researchItem, 'run')
    const evaluated = (await waitForRun('analysis', 1, researchItem)).record
    assert.equal(evaluated.template, selectedPrompt.template)
    assert.equal(evaluated.version, selectedPrompt.version)
    const sent = adapter.prompts.slice(firstPrompt)
    assert.ok(sent.length > 0)
    assert.ok(sent.every(text => text.startsWith(selectedText + '\n\n')
      && !text.includes('Report the audit findings.') && !text.includes('# 技术分析')))
    assert.equal(evaluated.execution.source, 'node')
    assert.equal(evaluated.execution.model.model, 'fixture')
    assert.equal(evaluated.execution.role, custom.id)
    assert.deepEqual(evaluated.execution.deniedTools, ['write_file', 'edit_file', 'apply_patch'])
    const human = await rpc('snapshot')
    await rpc('decideHuman', { id: researchItem, visit: 2, revision: human.revision, accepted: true, reason: 'Read the research.' })
    assert.equal((await rpc('snapshot')).requirements.find(entry => entry.id === researchItem).stage, 'done')
    const pausedMilestone = await createMilestone('Paused milestone', 'normal')
    const failedMilestone = await createMilestone('Failed milestone', 'normal')
    const manualMilestone = await createMilestone('Manual milestone', 'normal')
    await exclude(manualMilestone, true)
    await setAutomatic('analysis', true)
    await adapter.milestoneStarted.promise
    await setAutomatic('analysis', false)
    assert.equal((await rpc('snapshot')).runs.at(-1).status, 'running')
    adapter.releaseMilestone.resolve()
    const stopped = await waitForRun('analysis', 1, pausedMilestone)
    assert.equal(stopped.state.requirements.find(item => item.id === pausedMilestone).stage, 'design')

    await setAutomatic('analysis', true)
    const failed = await waitForRun('analysis', 1, failedMilestone, 'failed')
    assert.equal(failed.record.outcome, 'archiveMissing')
    assert.equal(failed.record.execution.model.model, 'reviewer')
    assert.equal(failed.record.execution.source, 'role')
    assert.equal(failed.record.execution.model.reasoningEffort, 'careful')
    const { model: _removedModel, ...hostProfile } = profile
    await rpc('saveRole', { profile: { ...hostProfile, revision: 1 } })
    assert.equal(failed.state.requirements.find(item => item.id === failedMilestone).stage, 'analysis')
    await rpc('invoke', { id: failedMilestone, trigger: 'run', input: '', retryOf: failed.record.id })
    const retried = await waitForRun('analysis', 1, failedMilestone, 'success', failed.record.id)
    assert.equal(retried.state.requirements.find(item => item.id === failedMilestone).stage, 'design')
    assert.notEqual(retried.record.sessionId, failed.record.sessionId)
    assert.deepEqual(retried.record.execution, failed.record.execution)
    await assert.rejects(review(retried.record, 'approve'), {
      code: 'requirementsPipeline/refused', details: { reason: 'documentChanged' },
    })
    await invoke(failedMilestone, 'finalize')
    const finalized = await waitForRun('design', 2, failedMilestone)
    assert.equal(finalized.state.requirements.find(item => item.id === failedMilestone).stage, 'design')
    await review(finalized.record, 'approve')

    await setAutomatic('analysis', false)
    const defaults = { analysis: false, audit: false }
    const concurrency = { global: 8, analysis: 2, design: 2, development: 1, rework: 1, audit: 2 }
    await assert.rejects(rpc('setConcurrency', { concurrency: { ...concurrency, global: 7 } }), invalid)
    await rpc('setConcurrency', { concurrency })
    await rpc('setDefaults', { defaults })
    const analysisForm = { description: '', repo: null, relatedRepos: [], tasks: [], priority: 'normal' }
    const skipped = await rpc('createWithAnalysis', { request: { ...analysisForm, title: 'Skip analysis' } })
    let upgraded = await rpc('snapshot')
    assert.deepEqual(upgraded.defaults, defaults)
    assert.deepEqual(upgraded.concurrency, concurrency)
    const skippedItem = upgraded.requirements.find(item => item.id === skipped)
    assert.equal(skippedItem.stage, 'design')
    assert.equal(skippedItem.analysis, undefined)
    assert.deepEqual(await rpc('previewAnalysis', { repo: null, relatedRepos: [] }), { kind: 'default', path: checkout })
    await assert.rejects(rpc('previewRollback', { id: skipped }), invalid)
    const early = await rpc('openDesignDiscussion', { id: skipped })
    const earlyRun = (await waitForRun('design', 1, skipped, 'success', null, 'chat', early)).record
    await rpc('saveDiscussionDraft', { sessionId: early, nodeId: 'design', expected: null, markdown: '# Earlier proposal' })
    await rpc('addCriterion', { id: skipped, ...criterion })
    await setRepositories(skipped, repo, [])
    const bound = await rpc('openDesignDiscussion', { id: skipped })
    const boundRun = (await waitForRun('design', 1, skipped, 'success', null, 'chat', bound)).record
    assert.equal(boundRun.drafts, undefined)
    await rpc('adoptDiscussionDrafts', { sessionId: bound, source: earlyRun.id })
    const adopted = (await rpc('snapshot')).runs.find(run => run.id === boundRun.id)
    assert.equal(adopted.drafts[0].markdown, '# Earlier proposal')
    await assert.rejects(rpc('finalizeDiscussion', { criteria: [], sessionId: bound, expected: adopted.drafts, returnReason: null }),
      { code: 'requirementsPipeline/refused', details: { reason: 'documentChanged' } })
    await rpc('endDiscussion', { sessionId: bound })
    await rpc('setDefaults', { defaults: { ...defaults, analysis: true } })
    await setAutomatic('analysis', true)
    const firstAnalysis = await rpc('createWithAnalysis', { request: {
      ...analysisForm, title: 'Automatically analyze a repository-free requirement',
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

    await setAutomatic('analysis', false)
    const beforeGitRecovery = git('status', '--porcelain=v1')
    const completedPlan = await rpc('previewRollback', { id })
    assert.equal(completedPlan.to, 'acceptance')
    await rpc('rollbackStage', { id, visit: completedPlan.visit, reason: 'Review the acceptance again' })
    const reopenedAcceptance = await rpc('openDesignDiscussion', { id })
    await waitForRun('acceptance', completedPlan.visit + 1, id, 'success', null, 'chat', reopenedAcceptance)
    const recovery = await rpc('previewRollback', { id })
    assert.equal(recovery.to, 'audit')
    assert.equal(recovery.branches[0].commit, checkpoint)
    await rpc('prepareRollbackGit', { id, visit: recovery.visit })
    await rpc('prepareRollbackGit', { id, visit: recovery.visit })
    assert.equal(git('rev-parse', recovery.branches[0].branch), checkpoint)
    assert.equal(git('symbolic-ref', '--short', 'HEAD'), 'main')
    assert.equal(git('status', '--porcelain=v1'), beforeGitRecovery)
    assert.equal(await readFile(dirtyFile, 'utf8'), localWork)
    // Keep the completed fixture for the remainder of the removal checks by finalizing again.
    const reviewed = { nodeId: 'acceptance', markdown: '# Reviewed acceptance\n' }
    await rpc('saveDiscussionDraft', { sessionId: reopenedAcceptance, nodeId: reviewed.nodeId, expected: null, markdown: reviewed.markdown })
    await rpc('finalizeDiscussion', { criteria, sessionId: reopenedAcceptance, expected: [reviewed], returnReason: null })

    const runningId = await createMilestone('Cancel an active design', 'normal')
    await invoke(runningId, 'run')
    const originalAnalysisRun = (await waitForRun('analysis', 1, runningId)).record
    const runningSession = await rpc('openDesignDiscussion', { id: runningId })
    await adapter.rollbackStarted.promise
    const runningPlan = await rpc('previewRollback', { id: runningId })
    assert.equal(runningPlan.running, true)
    assert.equal(runningPlan.to, 'analysis')
    await rpc('rollbackStage', { id: runningId, visit: runningPlan.visit, reason: 'The old archive must be regenerated' })
    const rewound = (await rpc('snapshot')).requirements.find(item => item.id === runningId)
    assert.equal(rewound.stage, 'analysis')
    assert.equal(rewound.manualResume, true)
    assert.equal(rewound.analysis, undefined)
    assert.equal(rewound.transitions.at(-1).reason, 'The old archive must be regenerated')
    assert.equal(rewound.transitions.at(-1).rollback, true)
    assert.equal((await rpc('snapshot')).runs.find(run => run.sessionId === runningSession).status, 'interrupted')
    assert.ok(await rpc('readSessionArchive', { sessionId: originalAnalysisRun.sessionId, nodeId: 'analysis' }))
    await assert.rejects(rpc('rollbackStage', { id: runningId, visit: runningPlan.visit, reason: '' }), invalid)
    await invoke(runningId, 'run')
    const replayed = await waitForRun('analysis', rewound.visit, runningId)
    assert.notEqual(replayed.record.sessionId, originalAnalysisRun.sessionId)
    assert.equal(replayed.state.requirements.find(item => item.id === runningId).stage, 'design')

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
    const beforeCompletedRemoval = await rpc('snapshot')
    await rpc('removeRequirement', { id })
    await assert.rejects(rpc('removeRequirement', { id }), {
      code: 'requirementsPipeline/refused', details: { reason: 'missing' },
    })
    committed = await rpc('snapshot')
    assert.deepEqual(committed, {
      ...beforeCompletedRemoval,
      revision: beforeCompletedRemoval.revision + 1, events: committed.events,
      requirements: beforeCompletedRemoval.requirements.filter(item => item.id !== id),
      runs: beforeCompletedRemoval.runs.filter(run => run.item !== id),
      closedSessions: [...new Set([...beforeCompletedRemoval.closedSessions ?? [], ...beforeCompletedRemoval.runs.filter(run => run.item === id).map(run => run.sessionId)])],
    })
    assert.equal(await readFile(dirtyFile, 'utf8'), localWork)
    assert.deepEqual(committed.stageAutomation, ['audit'])
    assert.deepEqual(committed.requirements.find(item => item.id === failedMilestone).automaticMilestones, [])
    assert.equal(committed.runs.some(run => run.item === manualMilestone), false)

    const presetId = 'requirements-management'
    assert.ok((await ctx.agentPresets.list()).some(preset => preset.id === presetId && !preset.broken))
    const intake = await ctx.agents.create({
      agentOptions: { provider: 'fixture', model: 'fixture' }, meta: { cwd: checkout },
      setup: async agentCtx => { await ctx.agentPresets.mount(agentCtx, 'fixture') },
    })
    try {
      assert.equal(await ctx.agentPresets.select(intake.agent, presetId), presetId)
      const intakeId = intake.agent.id
      const send = async text => {
        intake.agent.followup({ id: randomUUID(), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })
        await intake.agent.whenIdle()
      }
      await send('Our reports are hard to use.')
      assert.deepEqual(await rpc('snapshot'), committed)
      await send('Prepare a requirement draft for weekly CSV reports.')
      const state = await rpc('snapshot')
      assert.deepEqual(state.requirements, committed.requirements)
      assert.deepEqual(state.runs, committed.runs)
      const proposal = state.intakeDrafts.find(value => value.sessionId === intakeId)
      assert.deepEqual(proposal, { sessionId: intakeId, revision: 1, title: 'Export weekly reports',
        description: 'Keep the selected filters.', tasks: [{ title: 'Download the report', criteria: 'The CSV rows match the report filters.' }] })
      const events = await intake.agent.session.readEvents()
      assert.deepEqual(events.filter(event => event.type === 'user/message').map(event => event.data.content[0].text),
        ['Our reports are hard to use.', 'Prepare a requirement draft for weekly CSV reports.'])
      assert.ok(events.some(event => event.type === 'tool/call' && JSON.stringify(event.data).includes('save_requirement_draft')))
      const fields = { title: 'Export operations reports', description: proposal.description, tasks: proposal.tasks }
      await rpc('saveIntakeDraft', { id: intakeId, expected: 1, fields })
      await send('Prepare a requirement draft with the clarifications.')
      const updated = (await rpc('snapshot')).intakeDrafts.find(value => value.sessionId === intakeId)
      assert.equal(updated.title, fields.title)
      assert.equal(updated.revision, 3)
      const request = { ...fields, repo, relatedRepos: [], priority: 'normal', designMode: 'automatic' }
      await assert.rejects(rpc('confirmIntake', { id: intakeId, expected: 1, request }), {
        code: 'requirementsPipeline/refused', details: { reason: 'documentChanged' },
      })
      const confirmed = { id: intakeId, expected: updated.revision, request }
      const first = await rpc('confirmIntake', confirmed)
      assert.equal(await rpc('confirmIntake', confirmed), first)
      committed = await rpc('snapshot')
      const created = committed.requirements.find(item => item.id === first)
      assert.equal(created.intakeSessionId, intakeId)
      assert.equal(created.registered, true)
      assert.equal(created.flow.designMode, 'automatic')
      assert.equal(committed.requirements.filter(item => item.intakeSessionId === intakeId).length, 1)
      assert.ok(!committed.runs.some(run => run.item === first))
      await rpc('groupSession', { id: intakeId })
    } finally { await intake.dispose() }

    // Drain committed revisions before testing cancellation of a pending read.
    for (;;) {
      const next = await iterator.next()
      if (next.value.revision === committed.revision) break
    }
    const cancelled = assert.rejects(iterator.next(), { code: 'gateway/cancelled' })
    control.abort()
    await cancelled

    const guest = { ...peer(ctx, { kind: 'fixture-guest' }), signal: AbortSignal.timeout(5_000) }
    await assert.rejects(ctx.typertGateway.invoke({ ...request('snapshot'), peer: guest }), { code: 'remote-access/denied' })
    await assert.rejects(ctx.typertGateway.invoke({ ...request('removeRequirement', { id: draftId }), peer: guest }), { code: 'remote-access/denied' })
    await assert.rejects(ctx.typertGateway.invoke({ ...request('saveWorkflow', { edit }), peer: guest }), { code: 'remote-access/denied' })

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
  const legacy = structuredClone(committed)
  const analysisTemplate = legacy.templates.find(template => template.id === 'technical-analysis')
  const customTemplate = legacy.templates.find(template => template.id === 'design-chat')
  const reboundTemplate = legacy.templates.find(template => template.id === 'audit')
  const originalAnalysis = '分析需求的可行性、影响范围、依赖、风险和待确认问题。结合子任务与验收标准说明依据。'
  const updatedAnalysis = analysisTemplate.versions[0].prompt
  analysisTemplate.versions[0].prompt = originalAnalysis
  customTemplate.versions.push({ version: 2, prompt: 'Keep the custom discussion prompt.' })
  legacy.roles.design.calls.chat.version = 2
  legacy.roles.audit.calls.run = { template: 'review-checkout', version: 1 }
  reboundTemplate.versions[0].prompt = '对照设计和验收标准检查实现。逐项列出证据、缺陷和审计结论。'
  try {
    assert.deepEqual(await reopened.requirementsPipeline.snapshot(), committed)
    const pipeline = [...reopened.loader.entries()].find(entry => entry.options.name === packageName)
    await pipeline.update({ ...pipeline.options, disabled: true })
    await reopened.loader.await()
    const store = await reopened.storage.backend.get('json').kv.open({ name: 'requirements_pipeline', version: 3, tables: [], hasGlobal: true })
    try {
      await store.setGlobal(legacy)
    } finally {
      await store.close()
    }
  } finally {
    await reopened.fiber.dispose()
  }

  const upgradedHost = await start()
  let upgradedProfile
  try {
    upgradedProfile = await upgradedHost.requirementsPipeline.snapshot()
    const expected = structuredClone(legacy)
    expected.revision++
    assert.equal(upgradedProfile.events.at(-1).operation, 'recovery')
    expected.events = upgradedProfile.events
    expected.roles.analysis.calls.run.version = 2
    const analyst = expected.roleProfiles.find(role => role.id === 'analysis')
    analyst.calls.run.version = 2
    analyst.revision++
    expected.templates.find(template => template.id === 'technical-analysis').versions.push({ version: 2, prompt: updatedAnalysis })
    assert.deepEqual(upgradedProfile, expected)
  } finally {
    await upgradedHost.fiber.dispose()
  }
  const reopenedUpgrade = await start()
  try {
    assert.deepEqual(await reopenedUpgrade.requirementsPipeline.snapshot(), upgradedProfile)
  } finally {
    await reopenedUpgrade.fiber.dispose()
  }
  process.stdout.write('Requirements pipeline revisions survive Loader restart.\n')
} finally {
  await rm(workspace, { recursive: true, force: true })
}
