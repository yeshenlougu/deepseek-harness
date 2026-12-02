import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { boot } from '../../../../boot/app-boot/lib/index.js'

const namespace = 'requirementsPipeline'
const packageName = '@deepseek-ai/dsh-requirements-pipeline'
const config = fileURLToPath(new URL('./cordis.yml', import.meta.url))
const workspace = await mkdtemp(join(tmpdir(), 'dsh-pipeline-composition-'))
try {
  process.env.DSH_PIPELINE_TEST_STORAGE = join(workspace, 'storage')
  const start = () => boot('requirements-pipeline test', config)
  const control = new AbortController()
  const peer = (ctx, principal) => ({
    ctx, principal, id: randomUUID(), signal: control.signal, interactions: 'none',
    dispose: async () => { control.abort() },
  })
  const ctx = await start()
  const held = Promise.withResolvers()
  const entered = Promise.withResolvers()
  let calls = 0
  class Adapter extends LlmAdapter {
    async resolveModel(provider, id) { return { provider, id, name: id } }
    async *stream() {
      calls++
      if (calls === 1) {
        entered.resolve()
        await held.promise
      }
      if (calls === 2) {
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      const text = 'Milestone result.'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 3 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  let committed
  try {
    assert.ok(ctx.typert.getPackage(packageName, 'host'))
    const owner = peer(ctx, { kind: 'owner' })
    const request = (method, args = {}) => ({ namespace, method, args, peer: owner })
    const stream = await ctx.typertGateway.stream({ ...request('follow'), signal: control.signal })
    const iterator = stream[Symbol.asyncIterator]()
    assert.equal((await iterator.next()).value.revision, 0)
    const next = iterator.next()
    await ctx.typertGateway.invoke(request('saveTemplate', { template: 'review-checkout', prompt: 'Review the checkout.' }))
    committed = (await next).value
    assert.equal(committed.revision, 1)
    assert.deepEqual(committed.templates.at(-1), { id: 'review-checkout', versions: [{ version: 1, prompt: 'Review the checkout.' }] })
    const cancelled = assert.rejects(iterator.next(), { code: 'gateway/cancelled' })
    control.abort()
    await cancelled

    const guest = { ...peer(ctx, { kind: 'fixture-guest' }), signal: AbortSignal.timeout(5_000) }
    await assert.rejects(ctx.typertGateway.invoke({ ...request('snapshot'), peer: guest }), { code: 'remote-access/denied' })

    const model = ctx.llm.registerAdapter(['fixture'], new Adapter())
    const testOwner = { ...owner, signal: AbortSignal.timeout(20_000) }
    const call = (method, args = {}) => ctx.typertGateway.invoke({ ...request(method, args), peer: testOwner })
    const snapshot = () => call('snapshot')
    const waitFor = async (description, select) => {
      const deadline = Date.now() + 5_000
      for (;;) {
        const state = await snapshot()
        const match = select(state)
        if (match) return match
        assert.ok(Date.now() < deadline, `Timed out waiting for ${description}: ${JSON.stringify(state.runs)}`)
        await delay(20)
      }
    }
    try {
      const path = join(workspace, 'checkout')
      await mkdir(path)
      execFileSync('git', ['init', path], { stdio: 'pipe', timeout: 5_000 })
      await call('register', { path })
      const [{ id: repo }] = (await snapshot()).repositories
      for (const title of ['Held', 'Retry', 'Manual']) {
        await call('create', { title, description: '', repo })
        const item = (await snapshot()).requirements.at(-1)
        assert.deepEqual(item.automaticMilestones, [])
        await call('addCriterion', { id: item.id, title: 'Record result', criteria: 'The run has a result' })
      }
      assert.equal((await snapshot()).runs.length, 0)
      const [first, second, manual] = (await snapshot()).requirements
      const set = (id, stage, enabled) => call('setMilestoneAutomation', { id, stage, enabled })
      await set(first.id, 'analysis', true)
      await waitFor('the first model call', () => calls === 1)
      await entered.promise
      assert.equal((await snapshot()).runs.at(-1).status, 'running')
      await set(first.id, 'analysis', false)
      held.resolve()
      const firstResult = await waitFor('the first successful run', state => state.runs.find(run => run.item === first.id && run.status === 'success'))
      assert.equal(firstResult.result, 'Milestone result.')
      assert.equal((await snapshot()).requirements[0].stage, 'analysis')
      await call('confirm', { id: first.id })
      assert.equal((await snapshot()).requirements[0].stage, 'design')

      await set(second.id, 'analysis', true)
      const failed = await waitFor('the failed automatic run', state => state.runs.find(run => run.item === second.id && run.status === 'failed'))
      await set(second.id, 'development', true)
      assert.equal((await snapshot()).requirements[1].stage, 'analysis')
      await call('invoke', { id: second.id, trigger: 'run', input: '', retryOf: failed.id })
      await waitFor('the retried requirement at design', state => state.requirements[1].stage === 'design')
      await assert.rejects(call('confirm', { id: second.id }), { code: 'requirementsPipeline/refused' })
      await call('invoke', { id: second.id, trigger: 'finalize', input: '', retryOf: null })
      await waitFor('the design finalization', state => state.runs.find(run => run.item === second.id && run.trigger === 'finalize' && run.status === 'success'))
      const final = await snapshot()
      assert.equal(final.requirements[1].stage, 'design')
      assert.deepEqual(final.requirements.map(item => item.automaticMilestones), [[], ['analysis', 'development'], []])
      assert.deepEqual(final.runs.filter(run => run.item === second.id).map(run => [run.trigger, run.status, run.retryOf]), [
        ['run', 'failed', null], ['run', 'success', failed.id], ['finalize', 'success', null],
      ])
      assert.equal(final.runs.some(run => run.item === manual.id), false)
      committed = final
    } finally {
      held.resolve()
      model()
    }

    const pipeline = [...ctx.loader.entries()].find(entry => entry.options.name === packageName)
    assert.ok(pipeline)
    await pipeline.update({ ...pipeline.options, disabled: true })
    await ctx.loader.await()
    assert.equal(ctx.get(namespace), undefined)
    assert.equal(ctx.typert.getPackage(packageName, 'host'), undefined)
  } finally {
    control.abort()
    await ctx.fiber.dispose()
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
