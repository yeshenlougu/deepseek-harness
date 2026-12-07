import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import { createInboxStub, unsupportedModel } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage, type MessageSource, type ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { type SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import Tools from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MediaError } from '../src/errors.ts'
import * as mediaTools from '../src/tools.ts'
import type { MediaAssetId, MediaTask, MediaTaskId } from '../src/types.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'test-media-guest': { readonly kind: 'test-media-guest' }
  }
}

const id = brandString<MediaTaskId>('media-task-1')
const queued: MediaTask = { id, operation: 'image.generate', state: 'queued', assets: [], updatedAt: 0 }
const ownerPrompt: MessageSource = { kind: 'user', rpcId: brandString<SessionRequestId>('request-1') }
const guestPrompt: MessageSource = { ...ownerPrompt, principal: { kind: 'test-media-guest' } }
const scopes: Context[] = []

afterEach(async () => {
  for (const ctx of scopes.splice(0)) await ctx.fiber.dispose()
})

async function harness(accounted = true) {
  const ctx = new Context()
  scopes.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(NativeToolExecutor)

  const resolve = vi.fn<Context['mediaGeneration']['resolve']>((_scope, request) => ({
    ...request, model: 'remote-image', connectionId: 'connection', connectionVersion: '1', options: request.options ?? {},
  }))
  const submit = vi.fn<Context['mediaGeneration']['submit']>(() => queued)
  const getTask = vi.fn<Context['mediaGeneration']['getTask']>(() => queued)
  const hasConfiguredOperation = vi.fn<Context['mediaGeneration']['hasConfiguredOperation']>(() => true)
  const hasTasks = vi.fn<Context['mediaGeneration']['hasTasks']>(() => false)
  ctx.provide('mediaGeneration', { resolve, submit, getTask, hasConfiguredOperation, hasTasks })

  const session = ctx.sessions.create(brandString<SessionId>('room'))
  const otherSessionId = brandString<SessionId>('other-room')
  ctx.provide('workspaceRegistry', {
    list: () => [
      { id: 'foreign', sessionIds: [otherSessionId] },
      { id: 'studio', sessionIds: accounted ? [session.id] : [] },
    ],
  })
  const fiber = await ctx.plugin(mediaTools)
  const agent: Agent = {
    id: session.id, ctx, session, options: {}, status: 'running', inbox: createInboxStub(), model: unsupportedModel(),
    send: () => {}, followup: () => {}, inject: () => {}, cancel: () => {},
    steer: () => ({ outcome: Promise.resolve({ status: 'rejected' }) }),
    runMaintenance: task => task(new AbortController().signal),
    whenIdle: () => Promise.resolve(),
  }
  await ctx.agents.register(agent)

  function admit(source: MessageSource): void {
    session.append('user/message', createUserMessage({ source, content: [{ type: 'text', text: 'Create or check media' }] }), { surfaceOp: 'append' })
  }

  function begin(sources: readonly MessageSource[] = [ownerPrompt]): void {
    session.append('turn/start', { turn: 1 })
    session.append('step/start', { turn: 1, step: 1 })
    for (const source of sources) admit(source)
  }

  const modelSelection = { provider: 'test', model: 'test' }
  const admitTools = (signal: AbortSignal) => ctx.tools.resolve({ agent, modelSelection, signal })

  async function execute(
    name: string, args: object, callId: string = name, options: { driver?: false; log?: true; signal?: AbortSignal } = {},
  ) {
    const signal = options.signal ?? new AbortController().signal
    const toolSet = await admitTools(signal)
    const run = () => ctx.tools.execute({
      agent, signal, toolSet,
      calls: [{ type: 'tool-call', id: brandString<ToolCallId>(callId), name, arguments: JSON.stringify(args) }],
      ...(options.log === true ? { log: { turn: 1, step: 1 } } : {}),
    })
    try {
      const batch = await (options.driver === false ? run() : ctx.agents.withInitiator(agent, run))
      return batch.results[0]?.result
    } finally {
      toolSet.dispose()
    }
  }

  return { ctx, agent, session, fiber, begin, admit, admitTools, execute, resolve, submit, getTask, hasConfiguredOperation, hasTasks }
}

describe('Chat media tools', () => {
  it('registers and disposes all three tool definitions', async () => {
    const { ctx, fiber } = await harness()
    expect(ctx.tools.schemas().map(schema => schema.name)).toEqual(['generate_image', 'generate_video', 'get_media_task'])
    await fiber.dispose()
    expect(ctx.tools.schemas()).toEqual([])
  })

  it('admits only configured operations and keeps lookup for saved tasks', async () => {
    const h = await harness()
    const signal = new AbortController().signal
    const names = async () => {
      const set = await h.admitTools(signal)
      try { return [...set.view(h.agent).keys()] } finally { set.dispose() }
    }
    h.hasConfiguredOperation.mockReturnValue(false)
    expect(await names()).toEqual([])
    h.hasTasks.mockReturnValue(true)
    expect(await names()).toEqual(['get_media_task'])
    expect(h.hasTasks).toHaveBeenLastCalledWith({ workspaceId: 'studio', actorId: 'owner' })
    h.hasConfiguredOperation.mockImplementation((...operations) => operations.length === 0 || operations.includes('image.generate'))
    expect(await names()).toEqual(['generate_image', 'get_media_task'])
  })

  it.each([
    ['generate_image', { size: '1024x1024' }, 'image.generate', { size: '1024x1024' }],
    ['generate_image', { input_asset_id: 'image-1', format: 'png' }, 'image.edit', { format: 'png' }],
    ['generate_video', { seconds: 5 }, 'video.generate', { seconds: 5 }],
    ['generate_video', { input_asset_id: 'image-1', ratio: '16:9', resolution: '720p' }, 'video.from_image', { ratio: '16:9', resolution: '720p' }],
  ] as const)('maps %s arguments to %j through the admitted Workspace', async (tool, args, operation, options) => {
    const h = await harness()
    h.begin()
    const result = await h.execute(tool, {
      prompt: 'A seaside house', model_config_id: 'selected', workspaceId: 'foreign', actorId: 'guest', ...args,
    }, tool, { log: true })
    expect(h.resolve).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'studio', actorId: 'owner' }, {
      operation, prompt: 'A seaside house', modelConfigId: 'selected', options,
      ...('input_asset_id' in args ? { input: args.input_asset_id } : {}),
    })
    const value = { taskId: id, state: 'queued', assets: [] }
    const content = [{ type: 'text', text: JSON.stringify(value) }]
    expect(result).toMatchObject({ isError: false, value, meta: value, content })
    expect(h.session.snapshotEvents().find(event => event.type === 'tool/result')?.data)
      .toMatchObject({ meta: value, message: { content } })
  })

  it('reuses the submission key for the same call but not for a provider ID reused in another step', async () => {
    const h = await harness()
    h.begin()
    const args = { prompt: 'Draw a lighthouse' }
    await h.execute('generate_image', args, 'provider-call-0')
    await h.execute('generate_image', args, 'provider-call-0')
    h.session.append('step/end', { turn: 1, step: 1 })
    h.session.append('step/start', { turn: 1, step: 2 })
    await h.execute('generate_image', args, 'provider-call-0')
    const keys = h.submit.mock.calls.map(([, key]) => key)
    expect(keys).toHaveLength(3)
    expect(keys[0]).toBe(keys[1])
    expect(keys[0]).not.toBe(keys[2])
  })

  it('reports published assets and unknown submission without another generation request', async () => {
    const h = await harness()
    h.begin()
    const assets = [{ id: brandString<MediaAssetId>('studio-image'), mime: 'image/png', size: 50 }]
    h.getTask.mockReturnValueOnce({ ...queued, state: 'succeeded', assets })
    const failure = { code: 'MEDIA_SUBMISSION_UNKNOWN', stage: 'submitting', action: 'check_provider' } as const
    h.getTask.mockReturnValueOnce({ ...queued, state: 'submission_unknown', failure })
    expect(await h.execute('get_media_task', { task_id: id })).toMatchObject({
      isError: false, value: { taskId: id, state: 'succeeded', assets },
    })
    expect(await h.execute('get_media_task', { task_id: id })).toMatchObject({
      isError: false, value: { taskId: id, state: 'submission_unknown', assets: [], failure },
    })
    expect(h.getTask).toHaveBeenNthCalledWith(1, { workspaceId: 'studio', actorId: 'owner' }, id)
    expect(h.resolve).not.toHaveBeenCalled()
    expect(h.submit).not.toHaveBeenCalled()
  })

  it.each([
    [true, [ownerPrompt], false], [true, [guestPrompt], true], [true, [ownerPrompt, guestPrompt], true],
    [true, [{ ...ownerPrompt, kind: 'retry' } satisfies MessageSource], true],
    [true, [{ kind: 'user' } satisfies MessageSource], true], [false, [ownerPrompt], true],
  ] as const)('denies calls missing Workspace or owner Chat authority', async (accounted, sources, driver) => {
    const h = await harness(accounted)
    h.begin(sources)
    const error = { isError: true, error: { info: { name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' } } }
    const options = driver ? {} : { driver: false as const }
    expect(await h.execute('generate_image', { prompt: 'Draw' }, 'generate_image', options)).toMatchObject(error)
    expect(await h.execute('get_media_task', { task_id: id }, 'get_media_task', options)).toMatchObject(error)
    expect(h.resolve).not.toHaveBeenCalled()
    expect(h.getTask).not.toHaveBeenCalled()
  })

  it('refuses calls after the step or turn that admitted the owner prompt closes', async () => {
    const h = await harness()
    h.begin()
    const error = { isError: true, error: { info: { name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' } } }
    h.session.append('step/end', { turn: 1, step: 1 })
    expect(await h.execute('get_media_task', { task_id: id })).toMatchObject(error)
    h.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    expect(await h.execute('get_media_task', { task_id: id })).toMatchObject(error)
    expect(h.getTask).not.toHaveBeenCalled()
  })

  it('honors cancellation before the durable submission', async () => {
    const h = await harness()
    h.begin()
    const controller = new AbortController()
    const resolve = h.resolve.getMockImplementation()
    if (resolve === undefined) throw new Error('test resolver is not installed')
    h.resolve.mockImplementationOnce((scope, request) => {
      controller.abort()
      return resolve(scope, request)
    })
    expect(await h.execute('generate_image', { prompt: 'Draw' }, 'generate_image', { signal: controller.signal }))
      .toMatchObject({ isError: true, error: { info: { name: 'AbortError', code: 'ABORTED' } } })
    expect(h.submit).not.toHaveBeenCalled()
  })

  it('rejects invalid input and preserves service errors for callers', async () => {
    const h = await harness()
    h.begin()
    for (const [tool, args] of [
      ['generate_image', { prompt: '  ' }],
      ['generate_image', { prompt: 'Draw', model_config_id: '' }],
      ['generate_image', { prompt: 'Draw', input_asset_id: ' ' }],
      ['generate_image', { prompt: 'Draw', format: 'gif' }],
      ['generate_video', { prompt: 'Animate', seconds: 0 }],
      ['get_media_task', { task_id: ' ' }],
    ] as const) {
      expect(await h.execute(tool, args)).toMatchObject({
        isError: true, error: { info: { name: 'ToolArgsError', code: 'INVALID_ARGS' } },
      })
    }
    expect(h.resolve).not.toHaveBeenCalled()
    expect(h.getTask).not.toHaveBeenCalled()
    h.getTask.mockImplementationOnce(() => { throw new MediaError('MEDIA_NOT_FOUND', 'No such media task') })
    expect(await h.execute('get_media_task', { task_id: 'foreign-task' })).toMatchObject({
      isError: true, error: { info: { name: 'MediaError', code: 'MEDIA_NOT_FOUND' } },
    })
  })
})
