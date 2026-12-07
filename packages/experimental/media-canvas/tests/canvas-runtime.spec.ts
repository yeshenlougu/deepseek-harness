/** Canvas persistence, dependency execution, and restart recovery through the media ledger. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { brandString } from '@deepseek-ai/dsh-brand'
import { expect, it, onTestFinished, vi } from 'vitest'
import { type CanvasEdge, type CanvasGraph, type CanvasNodeId, planCanvas } from '../src/canvas-plan.ts'
import { CanvasRuntime } from '../src/canvas-runtime.ts'
import type { HarnessError } from '@deepseek-ai/dsh-error'
import { MediaError } from '@deepseek-ai/dsh-media-generation/src/errors.ts'
import { MediaLedger, type StoredTask } from '@deepseek-ai/dsh-media-generation/src/ledger.ts'
import { storedSpecSchema } from '@deepseek-ai/dsh-media-generation/src/schema.ts'
import type { MediaAsset, MediaRequest, MediaScope, MediaSpec, MediaTask } from '@deepseek-ai/dsh-media-generation'

const scope: MediaScope = { workspaceId: 'workspace-a', actorId: 'owner' }
const other: MediaScope = { ...scope, workspaceId: 'workspace-b' }
const id = (value: string) => brandString<CanvasNodeId>(value)
const prompt = id('prompt'), first = id('first'), second = id('second'), independent = id('independent'), preview = id('preview')
const picture = { mime: 'image/png', bytes: Uint8Array.of(1, 2, 3) }
const port = (from: CanvasNodeId, fromPort: CanvasEdge['from']['port'], to: CanvasNodeId, toPort: CanvasEdge['to']['port']): CanvasEdge =>
  ({ from: { nodeId: from, port: fromPort }, to: { nodeId: to, port: toPort } })
const draft: Pick<CanvasGraph, 'nodes' | 'edges'> = {
  nodes: [
    { id: prompt, kind: 'prompt', text: 'Draw a circle', position: { x: 2, y: 3 } },
    { id: first, kind: 'image.generate' }, { id: second, kind: 'image.edit' },
    { id: independent, kind: 'image.generate', modelConfigId: 'independent' }, { id: preview, kind: 'preview' },
  ],
  edges: [port(prompt, 'text', first, 'prompt'), port(prompt, 'text', second, 'prompt'),
    port(first, 'image', second, 'image'), port(prompt, 'text', independent, 'prompt'), port(second, 'image', preview, 'media')],
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-canvas-'))
  const ledger = new MediaLedger(directory)
  const onFailure = vi.fn<(error: HarnessError) => void>()
  const checkScope = vi.fn((owner: MediaScope) => {
    if (owner.actorId !== 'owner' || ![scope.workspaceId, other.workspaceId].includes(owner.workspaceId)) {
      throw new MediaError('MEDIA_NOT_FOUND', 'Workspace is unavailable')
    }
  })
  let canvas: CanvasRuntime | undefined
  let model = 'original'
  const get = (owner: MediaScope, id: string): StoredTask => {
    const task = ledger.get(owner, id)
    if (!task) throw new MediaError('MEDIA_NOT_FOUND', 'Unknown task')
    return task
  }
  const enqueue = (owner: MediaScope, operationId: string, spec: MediaSpec) => {
    const fingerprint = createHash('sha256').update(JSON.stringify(spec)).digest('hex')
    return ledger.view(ledger.enqueue(owner, operationId, fingerprint, { spec, state: 'queued', attempts: 0, nextAt: 0 }))
  }
  const media = {
    decodeSpec: (value: unknown) => storedSpecSchema.parse(value),
    resolve: vi.fn((_owner: MediaScope, request: MediaRequest): MediaSpec => ({
      operation: request.operation, model: request.modelConfigId ?? model, connectionId: 'provider', connectionVersion: model,
      prompt: request.prompt, options: request.options ?? {}, ...(request.input === undefined ? {} : { input: request.input }),
    })),
    submit: vi.fn(enqueue),
    getTask: vi.fn((owner: MediaScope, key: string) => ledger.view(get(owner, key))),
    cancel: vi.fn((owner: MediaScope, key: string) => {
      const task = get(owner, key)
      switch (task.record.state) {
        case 'queued':
          expect(ledger.transition(task, { ...task.record, state: 'cancelled' })).toBe(true)
          return 'cancelled' as const
        case 'remote_running': return 'unavailable' as const
        default: return 'settled' as const
      }
    }),
    openAsset: vi.fn((owner: MediaScope, key: string) => {
      const asset = ledger.asset(owner, key)
      if (!asset) throw new MediaError('MEDIA_NOT_FOUND', 'Unknown asset')
      return { ...asset, read: (offset: number, length: number) => ledger.assetBytes(asset.id, offset, length) }
    }),
  }
  const close = () => {
    canvas?.close()
    canvas = undefined
  }
  const open = () => {
    assert.equal(canvas, undefined)
    canvas = new CanvasRuntime(directory, media, { pollIntervalMs: 5, checkScope, onFailure })
    return canvas
  }
  onTestFinished(async () => {
    try { close() } finally {
      ledger.close()
      await rm(directory, { recursive: true, force: true })
    }
  })
  return {
    directory, ledger, media, onFailure, open, close, enqueue, get,
    setModel(next: string) { model = next },
    publish(task: StoredTask): MediaAsset {
      ledger.stage(task, picture)
      expect(ledger.publish(task)).toBe(true)
      const [asset] = ledger.view(get(task.scope, task.id)).assets
      assert.ok(asset)
      return asset
    },
  }
}

it('saves one detached draft per Workspace with revision preconditions', async () => {
  const f = await fixture()
  const canvas = f.open()
  expect(canvas.getGraph(scope)).toEqual({ revision: 0, nodes: [], edges: [] })
  const firstSave = canvas.saveGraph(scope, 0, draft)
  expect(firstSave).toEqual({ ...draft, revision: 1 })
  expect(() => canvas.saveGraph(scope, 0, { nodes: [], edges: [] })).toThrow(expect.objectContaining({ code: 'MEDIA_CONFLICT' }))
  expect(() => canvas.startRun(scope, 0)).toThrow(expect.objectContaining({ code: 'MEDIA_CONFLICT' }))
  const run = canvas.startRun(scope, 1, prompt)
  canvas.saveGraph(scope, 1, { nodes: [], edges: [] })
  f.close()
  const reopened = f.open()
  expect(reopened.getGraph(scope)).toEqual({ revision: 2, nodes: [], edges: [] })
  expect(reopened.getRun(scope, run.id)).toMatchObject({ graph: firstSave, nodes: [{ nodeId: prompt }] })
  expect(reopened.listRuns(scope)).toEqual([{ id: run.id, createdAt: run.createdAt, revision: 1, state: 'running', targetNodeId: prompt }])
  expect(reopened.listRuns(scope, run)).toEqual([])
  expect(reopened.listRuns(other)).toEqual([])
  expect(reopened.getGraph(other)).toMatchObject({ revision: 0 })
  expect(() => reopened.getRun(other, run.id)).toThrow(expect.objectContaining({ code: 'MEDIA_NOT_FOUND' }))
  expect(() => reopened.stopRun(other, run.id)).toThrow(expect.objectContaining({ code: 'MEDIA_NOT_FOUND' }))
  expect(() => reopened.getGraph({ ...scope, actorId: 'guest' })).toThrow(expect.objectContaining({ code: 'MEDIA_NOT_FOUND' }))
})

it('replays an accepted start ID after the draft changes without reserving more work', async () => {
  const f = await fixture()
  const canvas = f.open()
  canvas.saveGraph(scope, 0, draft)
  const id = brandString<import('../src/canvas-plan.ts').CanvasRunId>('start-retry')
  const original = canvas.startRun(scope, 1, first, id)
  canvas.saveGraph(scope, 1, { nodes: [], edges: [] })
  f.close()
  const reopened = f.open()
  expect(reopened.startRun(scope, 1, first, id)).toEqual(original)
  expect(() => reopened.startRun(scope, 2, first, id)).toThrow(expect.objectContaining({ code: 'MEDIA_CONFLICT' }))
  expect(() => reopened.startRun(scope, 1, second, id)).toThrow(expect.objectContaining({ code: 'MEDIA_CONFLICT' }))
  expect(() => reopened.startRun(other, 1, first, id)).toThrow(expect.objectContaining({ code: 'MEDIA_CONFLICT' }))
  await vi.waitFor(() => { expect(f.media.submit).toHaveBeenCalledTimes(1) })
  expect(reopened.startRun(scope, 1, first, id)).toEqual(reopened.getRun(scope, id))
  expect(f.media.submit).toHaveBeenCalledTimes(1)
  expect(reopened.listRuns(scope).map(({ id }) => id)).toEqual([id])
})

it('rejects invalid stored edits and incomplete full plans while allowing a selected draft branch', async () => {
  const f = await fixture()
  const canvas = f.open()
  expect(() => canvas.saveGraph(scope, 0, { nodes: draft.nodes, edges: [...draft.edges, draft.edges[0]!] })).toThrow(expect.objectContaining({ issue: 'multiple_inputs' }))
  expect(canvas.getGraph(scope).revision).toBe(0)
  canvas.saveGraph(scope, 0, { nodes: draft.nodes, edges: [port(prompt, 'text', first, 'prompt')] })
  expect(() => canvas.startRun(scope, 1)).toThrow(expect.objectContaining({ issue: 'missing_input' }))
  const run = canvas.startRun(scope, 1, first)
  expect(run.nodes.map(node => node.nodeId)).toEqual([prompt, first])
  expect(canvas.listRuns(scope).map(({ id }) => id)).toEqual([run.id])
})

it('feeds dependents only after durable publication and uses the frozen draft', async () => {
  const f = await fixture()
  const canvas = f.open()
  canvas.saveGraph(scope, 0, draft)
  const run = canvas.startRun(scope, 1, preview)
  canvas.saveGraph(scope, 1, { nodes: [{ id: prompt, kind: 'prompt', text: 'A new prompt' }], edges: [] })
  await vi.waitFor(() => { expect(f.media.getTask).toHaveBeenCalled() })
  expect(f.media.submit).toHaveBeenCalledTimes(1)
  expect(f.media.resolve).toHaveBeenCalledWith(scope, { operation: 'image.generate', prompt: 'Draw a circle' })
  const [firstTask] = f.ledger.list(scope, 1)
  assert.ok(firstTask)
  const firstAsset = f.publish(firstTask)
  await vi.waitFor(() => { expect(f.media.submit).toHaveBeenCalledTimes(2) })
  expect(f.media.resolve).toHaveBeenLastCalledWith(scope, { operation: 'image.edit', prompt: 'Draw a circle', input: firstAsset.id })
  const secondTask = f.ledger.list(scope, 2).find(task => task.id !== firstTask.id)
  assert.ok(secondTask)
  const secondAsset = f.publish(secondTask)
  await vi.waitFor(() => { expect(canvas.getRun(scope, run.id).state).toBe('succeeded') })
  expect(canvas.getRun(scope, run.id).nodes).toMatchObject([
    { nodeId: prompt, state: 'succeeded' }, { nodeId: first, state: 'succeeded', taskId: firstTask.id, assetId: firstAsset.id },
    { nodeId: second, state: 'succeeded', taskId: secondTask.id, assetId: secondAsset.id },
    { nodeId: preview, state: 'succeeded', assetId: secondAsset.id },
  ])
  expect(f.onFailure).not.toHaveBeenCalled()
})

it('marks a submission with unknown outcome failed, blocks its dependents, and finishes an independent branch', async () => {
  const f = await fixture()
  const canvas = f.open()
  canvas.saveGraph(scope, 0, draft)
  const run = canvas.startRun(scope, 1)
  await vi.waitFor(() => { expect(f.media.submit).toHaveBeenCalledTimes(2) })
  const tasks = f.ledger.list(scope, 2)
  const bad = tasks.find(task => task.record.spec.model === 'original')
  const good = tasks.find(task => task.record.spec.model === 'independent')
  assert.ok(bad && good)
  expect(f.ledger.transition(bad, { ...bad.record, state: 'submission_unknown', failure: {
    code: 'MEDIA_SUBMISSION_UNKNOWN', stage: 'submitting', action: 'check_provider',
  } })).toBe(true)
  const asset = f.publish(good)
  await vi.waitFor(() => { expect(canvas.getRun(scope, run.id).state).toBe('failed') })
  expect(canvas.getRun(scope, run.id).nodes).toEqual(expect.arrayContaining([
    expect.objectContaining({ nodeId: first, state: 'failed', mediaState: 'submission_unknown', failure: {
      name: 'MediaError', code: 'MEDIA_SUBMISSION_UNKNOWN', action: 'check_provider',
    } }),
    { nodeId: second, state: 'blocked', blockedBy: first }, { nodeId: preview, state: 'blocked', blockedBy: second },
    expect.objectContaining({ nodeId: independent, state: 'succeeded', assetId: asset.id }),
  ]))
  expect(f.media.submit).toHaveBeenCalledTimes(2)
})

it('replays the exact prepared spec and operation ID after losing the Canvas task link', async () => {
  const f = await fixture()
  const canvas = f.open()
  const graph = canvas.saveGraph(scope, 0, draft)
  const run = canvas.startRun(scope, 1, first)
  const operationId = planCanvas(graph, { runId: run.id, targetNodeId: first }).steps.find(({ node }) => node.id === first)?.operationId
  let reserved: MediaTask | undefined
  f.media.submit.mockImplementationOnce((owner, key, spec) => {
    const reader = new DatabaseSync(join(f.directory, 'canvas.sqlite'), { readOnly: true })
    try {
      const stored = reader.prepare('SELECT progress FROM runs WHERE id = ?').get(run.id)?.progress
      assert.ok(typeof stored === 'string')
      expect(JSON.parse(stored)).toContainEqual({ state: 'prepared', spec })
    } finally { reader.close() }
    reserved = f.enqueue(owner, key, spec)
    throw new Error('Simulate losing the Canvas worker immediately after the media commit')
  })
  await vi.waitFor(() => { expect(f.onFailure).toHaveBeenCalledWith(expect.objectContaining({ code: 'MEDIA_STORAGE_UNAVAILABLE' })) })
  assert.ok(reserved)
  expect(f.media.resolve).toHaveBeenCalledTimes(1)
  f.close()
  f.setModel('new-default')
  const reopened = f.open()
  await vi.waitFor(() => { expect(reopened.getRun(scope, run.id).nodes[1]?.taskId).toBe(reserved?.id) })
  expect(f.media.resolve).toHaveBeenCalledTimes(1)
  expect(f.media.submit.mock.calls).toEqual([
    [scope, operationId, { operation: 'image.generate', model: 'original', connectionId: 'provider', connectionVersion: 'original', prompt: 'Draw a circle', options: {} }],
    [scope, operationId, { operation: 'image.generate', model: 'original', connectionId: 'provider', connectionVersion: 'original', prompt: 'Draw a circle', options: {} }],
  ])
  expect(f.ledger.list(scope, 10).map(task => task.id)).toEqual([reserved.id])
  expect(reopened.startRun(scope, 1, first).id).not.toBe(run.id)
  await vi.waitFor(() => { expect(f.ledger.list(scope, 10)).toHaveLength(2) })
})

it('persists stop before cancellation, recovers it after reopen, and submits no descendants', async () => {
  const f = await fixture()
  const canvas = f.open()
  canvas.saveGraph(scope, 0, draft)
  const run = canvas.startRun(scope, 1)
  await vi.waitFor(() => { expect(f.media.submit).toHaveBeenCalledTimes(2) })
  const running = f.ledger.list(scope, 2).find(task => task.record.spec.model === 'independent')
  assert.ok(running)
  expect(f.ledger.transition(running, { ...running.record, state: 'remote_running' })).toBe(true)
  expect(canvas.stopRun(scope, run.id).state).toBe('stopping')
  f.close()
  expect(f.media.cancel).not.toHaveBeenCalled()
  const reopened = f.open()
  await vi.waitFor(() => { expect(reopened.getRun(scope, run.id).state).toBe('stopped') })
  expect(reopened.stopRun(scope, run.id).nodes).toEqual(expect.arrayContaining([
    expect.objectContaining({ nodeId: first, state: 'stopped', mediaState: 'cancelled', cancellation: 'cancelled' }),
    expect.objectContaining({ nodeId: independent, state: 'stopped', cancellation: 'unavailable' }),
    { nodeId: second, state: 'stopped' }, { nodeId: preview, state: 'stopped' },
  ]))
  expect(f.ledger.list(scope, 10).map(task => task.record.state).sort()).toEqual(['cancelled', 'remote_running'])
  expect(f.media.submit).toHaveBeenCalledTimes(2)
})

it('does not create a task to investigate an unconfirmed submission when stopping', async () => {
  const f = await fixture()
  const canvas = f.open()
  canvas.saveGraph(scope, 0, draft)
  const run = canvas.startRun(scope, 1, first)
  f.media.submit.mockImplementationOnce(() => { throw new Error('Simulated interruption before reservation') })
  await vi.waitFor(() => { expect(f.onFailure).toHaveBeenCalledTimes(1) })
  f.close()
  const reopened = f.open()
  expect(reopened.stopRun(scope, run.id).state).toBe('stopping')
  await vi.waitFor(() => { expect(reopened.getRun(scope, run.id).state).toBe('stopped') })
  expect(reopened.getRun(scope, run.id).nodes[1]).toEqual({ nodeId: first, state: 'stopped', cancellation: 'submission_unconfirmed' })
  expect(f.ledger.list(scope, 10)).toEqual([])
  expect(f.media.submit).toHaveBeenCalledTimes(1)
  expect(f.media.cancel).not.toHaveBeenCalled()
})

it('authorizes source assets in the run Workspace, including direct previews', async () => {
  const f = await fixture()
  const spec = f.media.resolve(scope, { operation: 'image.generate', prompt: 'Source' })
  const asset = f.publish(f.get(scope, f.enqueue(scope, 'source-asset', spec).id))
  const canvas = f.open()
  const assetDraft: typeof draft = {
    nodes: [{ id: first, kind: 'image.asset', assetId: asset.id }, { id: preview, kind: 'preview' }],
    edges: [port(first, 'image', preview, 'media')],
  }
  canvas.saveGraph(scope, 0, assetDraft)
  canvas.saveGraph(other, 0, assetDraft)
  const known = canvas.startRun(scope, 1)
  const rejected = canvas.startRun(other, 1)
  await vi.waitFor(() => { expect(canvas.getRun(other, rejected.id).state).toBe('failed') })
  expect(canvas.getRun(other, rejected.id).nodes).toEqual([
    { nodeId: first, state: 'failed', failure: { name: 'MediaError', code: 'MEDIA_NOT_FOUND' } },
    { nodeId: preview, state: 'blocked', blockedBy: first },
  ])
  expect(canvas.getRun(scope, known.id).nodes).toEqual([
    { nodeId: first, state: 'succeeded', assetId: asset.id }, { nodeId: preview, state: 'succeeded', assetId: asset.id },
  ])
  expect(f.media.submit).not.toHaveBeenCalled()
})
