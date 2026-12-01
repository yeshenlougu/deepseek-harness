import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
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
