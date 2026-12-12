/** Durable media reservations, executor ownership, and provider recovery. @module */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MediaError } from '../src/errors.ts'
import { MediaLedger, type TaskRecord } from '../src/ledger.ts'
import { MediaRunner } from '../src/runner.ts'
import type { MediaBytes, MediaProvider, MediaScope, MediaTaskId } from '../src/types.ts'

const scope: MediaScope = { workspaceId: 'workspace', actorId: 'owner' }
const image: MediaBytes = {
  mime: 'image/png',
  bytes: new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=', 'base64')),
}
const queued: TaskRecord = {
  spec: { operation: 'image.generate', model: 'image-model', connectionId: 'provider', connectionVersion: 'v1', prompt: 'A circle', options: {} },
  state: 'queued',
  attempts: 0,
  nextAt: 0,
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-media-runner-'))
  let current: { ledger: MediaLedger; runner?: MediaRunner } | undefined
  const onFailure = vi.fn<(error: MediaError) => void>()
  async function close() {
    if (!current) return
    const { ledger, runner } = current
    try {
      await runner?.stop()
    } finally {
      current = undefined
      ledger.close()
    }
  }
  onTestFinished(async () => {
    try {
      await close()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  return {
    directory,
    close,
    onFailure,
    open() {
      assert.equal(current, undefined)
      const ledger = new MediaLedger(directory)
      current = { ledger }
      return ledger
    },
    start(provider: MediaProvider) {
      assert.ok(current && !current.runner)
      const resolveProvider = vi.fn(async () => provider)
      current.runner = new MediaRunner(current.ledger, {
        intervalMs: 10,
        timeoutMs: 5_000,
        maxAttempts: 3,
        maxBytes: 4_096,
        provider: resolveProvider,
        preflight: () => undefined,
        onFailure,
      })
      current.runner.wake()
      return resolveProvider
    },
  }
}

function mockProvider() {
  async function unexpected(): Promise<never> {
    throw new Error('Unexpected provider call')
  }
  return {
    submit: vi.fn<MediaProvider['submit']>(unexpected),
    query: vi.fn<MediaProvider['query']>(unexpected),
    fetchRemote: vi.fn<MediaProvider['fetchRemote']>(unexpected),
    fetchUrl: vi.fn<MediaProvider['fetchUrl']>(unexpected),
    cancel: vi.fn<NonNullable<MediaProvider['cancel']>>(unexpected),
  }
}

function getTask(ledger: MediaLedger, id: MediaTaskId) {
  const task = ledger.get(scope, id)
  assert.ok(task)
  return task
}

function expectPublishedImage(ledger: MediaLedger, id: MediaTaskId) {
  const task = ledger.view(getTask(ledger, id))
  expect(task).toMatchObject({ state: 'succeeded', assets: [{ mime: image.mime, size: image.bytes.length }] })
  const [asset] = task.assets
  assert.ok(asset)
  expect(ledger.assetBytes(asset.id, 0, asset.size)).toEqual(image.bytes)
  return asset
}

async function untilAborted(signal: AbortSignal): Promise<never> {
  signal.throwIfAborted()
  await once(signal, 'abort')
  throw signal.reason
}

function probeExecutorLock(directory: string): string {
  const probe = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { DatabaseSync } from 'node:sqlite'
    const database = new DatabaseSync(process.argv[1])
    try {
      database.exec('BEGIN EXCLUSIVE')
      console.log('acquired')
    } catch (error) {
      if (error.errcode !== 5) throw error
      console.log('busy')
    } finally {
      database.close()
    }
  `, join(directory, 'executor.sqlite')], { encoding: 'utf8', timeout: 2_000 })
  expect(probe.error).toBeUndefined()
  expect(probe.signal).toBeNull()
  expect(probe.status, probe.stderr).toBe(0)
  return probe.stdout.trim()
}

it('reserves a single task for the same owner and operation key across reopen', async () => {
  const media = await fixture()
  const ledger = media.open()
  const original = ledger.enqueue(scope, 'operation', 'first-fingerprint', queued)
  expect(ledger.enqueue(scope, 'operation', 'first-fingerprint', { ...queued })).toEqual(original)
  expect(() => ledger.enqueue(scope, 'operation', 'changed-fingerprint', {
    ...queued, spec: { ...queued.spec, prompt: 'A square' },
  })).toThrow(expect.objectContaining({ name: 'MediaError', code: 'MEDIA_CONFLICT' }))
  await media.close()

  const reopened = media.open()
  expect(reopened.enqueue(scope, 'operation', 'first-fingerprint', queued)).toEqual(original)
  expect(reopened.list(scope, 10).map(task => task.id)).toEqual([original.id])
  const provider = mockProvider()
  provider.submit.mockResolvedValue({ kind: 'bytes', value: image })
  media.start(provider)
  await vi.waitFor(() => { expect(getTask(reopened, original.id).record.state).toBe('succeeded') })
  expect(reopened.enqueue(scope, 'operation', 'first-fingerprint', queued).record.state).toBe('succeeded')
  expect(provider.submit).toHaveBeenCalledTimes(1)
  expectPublishedImage(reopened, original.id)
  expect(media.onFailure).not.toHaveBeenCalled()
})

it('retains executor ownership against other processes until the ledger closes', async () => {
  const media = await fixture()
  media.open()
  expect(probeExecutorLock(media.directory)).toBe('busy')
  expect(() => { new MediaLedger(media.directory).close() }).toThrow(expect.objectContaining({ name: 'MediaError', code: 'MEDIA_STORAGE_BUSY' }))
  expect(probeExecutorLock(media.directory)).toBe('busy')
  await media.close()
  expect(probeExecutorLock(media.directory)).toBe('acquired')
})

it('scopes task IDs, listings, assets, and operation keys to both Workspace and actor', async () => {
  const media = await fixture()
  const ledger = media.open()
  const task = ledger.enqueue(scope, 'operation', 'fingerprint', { ...queued, state: 'submitting' })
  ledger.stage(task, image)
  expect(ledger.view(task).assets).toEqual([])
  expect(ledger.publish(task)).toBe(true)
  const asset = expectPublishedImage(ledger, task.id)
  expect(ledger.asset(scope, asset.id)).toEqual(asset)
  for (const other of [{ ...scope, workspaceId: 'other-workspace' }, { ...scope, actorId: 'other-actor' }]) {
    expect(ledger.get(other, task.id)).toBeUndefined()
    expect(ledger.list(other, 10)).toEqual([])
    expect(ledger.asset(other, asset.id)).toBeUndefined()
    expect(ledger.enqueue(other, 'operation', 'fingerprint', queued).id).not.toBe(task.id)
  }
})

it('marks an interrupted submission without staged bytes as unknown on reopen', async () => {
  const media = await fixture()
  const ledger = media.open()
  const task = ledger.enqueue(scope, 'operation', 'fingerprint', queued)
  const provider = mockProvider()
  provider.submit.mockImplementation(async (_spec, _input, signal) => untilAborted(signal))
  media.start(provider)
  await vi.waitFor(() => { expect(provider.submit).toHaveBeenCalledTimes(1) })
  expect(getTask(ledger, task.id).record.state).toBe('submitting')
  await media.close()

  const reopened = media.open()
  expect(getTask(reopened, task.id).record.state).toBe('submitting')
  const resolveProvider = media.start(provider)
  const settled = await vi.waitFor(() => {
    const view = reopened.view(getTask(reopened, task.id))
    expect(view.state).toBe('submission_unknown')
    return view
  })
  expect(settled).toMatchObject({
    assets: [], failure: { code: 'MEDIA_SUBMISSION_UNKNOWN', stage: 'submitting', action: 'check_provider' },
  })
  expect(resolveProvider).not.toHaveBeenCalled()
  expect(provider.submit).toHaveBeenCalledTimes(1)
  expect(media.onFailure).not.toHaveBeenCalled()
})

it('publishes a submission with durable staged bytes on reopen without contacting the provider', async () => {
  const media = await fixture()
  const ledger = media.open()
  const task = ledger.enqueue(scope, 'operation', 'fingerprint', { ...queued, state: 'submitting' })
  ledger.stage(task, image)
  await media.close()

  const reopened = media.open()
  expect(reopened.view(getTask(reopened, task.id))).toMatchObject({ state: 'submitting', assets: [] })
  const resolveProvider = media.start(mockProvider())
  await vi.waitFor(() => { expect(getTask(reopened, task.id).record.state).toBe('succeeded') })
  expectPublishedImage(reopened, task.id)
  expect(resolveProvider).not.toHaveBeenCalled()
  expect(media.onFailure).not.toHaveBeenCalled()
})

it('recovers a persisted remote ID and retries downloading without resubmitting', async () => {
  const media = await fixture()
  const ledger = media.open()
  const task = ledger.enqueue(scope, 'operation', 'fingerprint', queued)
  const provider = mockProvider()
  provider.submit.mockResolvedValue({ kind: 'remote', id: 'remote-123' })
  provider.query.mockImplementationOnce(async (_id, signal) => untilAborted(signal))
  media.start(provider)
  await vi.waitFor(() => { expect(provider.query).toHaveBeenCalledTimes(1) })
  expect(getTask(ledger, task.id).record).toMatchObject({ state: 'remote_running', reference: { kind: 'remote', id: 'remote-123' } })
  await media.close()

  const reopened = media.open()
  provider.query.mockResolvedValue('succeeded')
  provider.fetchRemote.mockRejectedValueOnce(new MediaError('MEDIA_PROVIDER_FAILED', 'Download unavailable'))
  provider.fetchRemote.mockResolvedValue(image)
  media.start(provider)
  await vi.waitFor(() => { expect(getTask(reopened, task.id).record.state).toBe('succeeded') })
  expectPublishedImage(reopened, task.id)
  expect(provider.submit).toHaveBeenCalledTimes(1)
  expect(provider.query.mock.calls.map(([id]) => id)).toEqual(['remote-123', 'remote-123'])
  expect(provider.fetchRemote.mock.calls.map(([id]) => id)).toEqual(['remote-123', 'remote-123'])
  expect(provider.fetchUrl).not.toHaveBeenCalled()
  expect(media.onFailure).not.toHaveBeenCalled()
})

it('preserves a cancellation queued during an in-flight query until the provider confirms it', async () => {
  const media = await fixture()
  const ledger = media.open()
  const task = ledger.enqueue(scope, 'operation', 'fingerprint', {
    ...queued, state: 'remote_running', reference: { kind: 'remote', id: 'remote-123' },
  })
  const query = Promise.withResolvers<'succeeded'>()
  const cancel = Promise.withResolvers<undefined>()
  const provider = mockProvider()
  provider.query.mockImplementationOnce(async (_id, signal) => Promise.race([query.promise, untilAborted(signal)]))
  provider.query.mockResolvedValue('cancelled')
  provider.cancel.mockImplementation(async (_id, signal) => Promise.race([cancel.promise, untilAborted(signal)]))
  media.start(provider)
  await vi.waitFor(() => { expect(provider.query).toHaveBeenCalledTimes(1) })
  expect(ledger.transition(task, { ...task.record, state: 'cancelling', cancelRequest: 'queued' })).toBe(true)
  query.resolve('succeeded')

  await vi.waitFor(() => { expect(provider.cancel).toHaveBeenCalledWith('remote-123', expect.any(AbortSignal)) })
  expect(getTask(ledger, task.id).record).toMatchObject({ state: 'cancelling', cancelRequest: 'sent_or_unknown' })
  expect(provider.query).toHaveBeenCalledTimes(1)
  cancel.resolve(undefined)
  await vi.waitFor(() => { expect(getTask(ledger, task.id).record.state).toBe('cancelled') })
  expect(provider.cancel).toHaveBeenCalledTimes(1)
  expect(provider.query.mock.calls.map(([id]) => id)).toEqual(['remote-123', 'remote-123'])
  expect(provider.submit).not.toHaveBeenCalled()
  expect(provider.fetchRemote).not.toHaveBeenCalled()
  expect(media.onFailure).not.toHaveBeenCalled()
})
