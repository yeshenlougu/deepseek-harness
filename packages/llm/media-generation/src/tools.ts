/** Chat tools for submitting and inspecting Workspace media tasks. */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-workspace'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type { DefineToolOptions, InferValue, ParameterSchemaSpec, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from './index.ts'
import type { MediaRequest, MediaScope, MediaTask } from './types.ts'

/** Cordis plugin name. */
export const name = 'media-generation-tools'
/** Services that own tool dispatch, live Agents, Workspace membership, and media tasks. */
export const inject = ['tools', 'agents', 'workspaceRegistry', 'mediaGeneration']

const generationParameters = {
  prompt: { type: 'string', required: true, description: 'Describe the media to create or the edits to make.' },
  input_asset_id: { type: 'string', description: 'ID of an existing image asset. Set only to work from that image. Ask the user if the intended image is ambiguous.' },
  model_config_id: { type: 'string', description: 'Configured model ID for this operation. Omit to use the configured default.' },
} as const

const taskStates = ['queued', 'submitting', 'submission_unknown', 'remote_running', 'fetching', 'succeeded', 'failed', 'cancelling', 'cancelled'] as const
const taskOutput = {
  type: 'object', additionalProperties: false,
  properties: {
    taskId: { type: 'string', required: true },
    state: { type: 'string', enum: taskStates, required: true },
    assets: {
      type: 'array', required: true,
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          mime: { type: 'string', required: true },
          size: { type: 'integer', required: true },
        },
      },
    },
    failure: {
      type: 'object', additionalProperties: false,
      properties: {
        code: { type: 'string', required: true },
        stage: { type: 'string', enum: taskStates, required: true },
        action: { type: 'string', enum: ['check_provider', 'retry_fetch', 'review_configuration', 'none'], required: true },
      },
    },
  },
} as const

type TaskOutput = InferValue<typeof taskOutput>

function taskView(task: MediaTask): TaskOutput {
  const { id, state, assets, failure } = task
  return {
    taskId: id,
    state,
    assets: assets.map(({ id, mime, size }) => ({ id, mime, size })),
    ...(failure === undefined ? {} : { failure: { code: failure.code, stage: failure.stage, action: failure.action } }),
  }
}

function output<S extends ParameterSchemaSpec>(): DefineToolOptions<S, typeof taskOutput>['output'] {
  return {
    schema: taskOutput,
    render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    presentationMeta: (_args, value) => value,
  }
}

function requireNonBlank(field: string, value: string | undefined): void {
  if (value !== undefined && value.trim() === '') throw new ToolArgsError([`${field} must not be blank`])
}

interface TurnAuthority {
  ownerPrompt: boolean
  guestInput: boolean
  stepSeq?: SessionSeq
}

/**
 * Register the Chat tools. Only an observed owner-prompted step in an accounted
 * Workspace can submit or read tasks. Accepted tasks outlive the tool call.
 * @param ctx - context supplying the registry and media service.
 */
export function apply(ctx: Context): void {
  const turns = new WeakMap<Session, TurnAuthority>()
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') {
      turns.set(session, { ownerPrompt: false, guestInput: false })
    } else if (event.type === 'turn/end') {
      turns.delete(session)
    } else {
      const turn = turns.get(session)
      if (turn === undefined) return
      if (event.type === 'step/start') turn.stepSeq = event.seq
      else if (event.type === 'step/end') delete turn.stepSeq
      else if (event.type === 'user/message') {
        // Guest principal is Host-stamped on admitted input, even after its Remote invocation ends.
        const { source } = event.data
        if (source.kind !== 'user' && source.kind !== 'retry') return
        if ('principal' in source) turn.guestInput = true
        else if (source.kind === 'user' && 'rpcId' in source) turn.ownerPrompt = true
      }
    }
  })

  function workspaceScope(session: Session): MediaScope | undefined {
    const workspace = ctx.workspaceRegistry.list().find(candidate => candidate.sessionIds.includes(session.id))
    return workspace === undefined ? undefined : { workspaceId: workspace.id, actorId: 'owner' }
  }

  function authority(exec: ToolRunContext): { scope: MediaScope; operationId: string } {
    const { agent, signal } = exec
    signal.throwIfAborted()
    if (agent === undefined || ctx.agents.currentInitiator() !== agent || ctx.agents.get(agent.id) !== agent) {
      throw new ToolContextUnavailableError('Media tools require an active Chat step.')
    }
    const turn = turns.get(agent.session)
    if (turn?.stepSeq === undefined || !turn.ownerPrompt || turn.guestInput) {
      throw new ToolContextUnavailableError('Media tools require a new Chat prompt from the owner without guest input in the turn.')
    }
    const scope = workspaceScope(agent.session)
    if (scope === undefined) {
      throw new ToolContextUnavailableError('This Chat Session is not in a Workspace. Start a Chat from a Workspace to use media tools.')
    }
    // Providers can reuse call IDs in different steps; the committed step position distinguishes them.
    const key = createHash('sha256').update(JSON.stringify([agent.session.id, turn.stepSeq, exec.callId])).digest('hex')
    return { scope, operationId: `chat:${key}` }
  }

  function submit(exec: ToolRunContext, request: MediaRequest): Promise<TaskOutput> {
    const { scope, operationId } = authority(exec)
    requireNonBlank('prompt', request.prompt)
    requireNonBlank('input_asset_id', request.input)
    requireNonBlank('model_config_id', request.modelConfigId)
    const spec = ctx.mediaGeneration.resolve(scope, request)
    exec.signal.throwIfAborted()
    return Promise.resolve(taskView(ctx.mediaGeneration.submit(scope, operationId, spec)))
  }

  const generateImage = defineTool({
    name: 'generate_image',
    description: 'Start a potentially billable image generation or edit. Use only when the user asks to create or edit an image. Returns a task ID for get_media_task.',
    parameters: {
      ...generationParameters,
      size: { type: 'string', description: 'Output size supported by the selected model, e.g. 1024x1024.' },
      format: { type: 'string', enum: ['png', 'jpeg', 'webp'], description: 'Output image format.' },
    },
    output: output(),
    execute({ prompt, input_asset_id: input, model_config_id: modelConfigId, size, format }, exec) {
      return submit(exec, {
        operation: input === undefined ? 'image.generate' : 'image.edit',
        prompt,
        ...(input === undefined ? {} : { input }),
        ...(modelConfigId === undefined ? {} : { modelConfigId }),
        options: { ...(size === undefined ? {} : { size }), ...(format === undefined ? {} : { format }) },
      })
    },
  })

  const generateVideo = defineTool({
    name: 'generate_video',
    description: 'Start a potentially billable video generation from text or an image. Use only when the user asks to create a video. Returns a task ID for get_media_task.',
    parameters: {
      ...generationParameters,
      seconds: { type: 'integer', description: 'Positive video duration in seconds, supported by the selected model.' },
      ratio: { type: 'string', description: 'Aspect ratio supported by the selected model, e.g. 16:9.' },
      resolution: { type: 'string', description: 'Output resolution supported by the selected model, e.g. 720p.' },
    },
    output: output(),
    execute({ prompt, input_asset_id: input, model_config_id: modelConfigId, seconds, ratio, resolution }, exec) {
      if (seconds !== undefined && seconds < 1) throw new ToolArgsError(['seconds must be positive'])
      return submit(exec, {
        operation: input === undefined ? 'video.generate' : 'video.from_image',
        prompt,
        ...(input === undefined ? {} : { input }),
        ...(modelConfigId === undefined ? {} : { modelConfigId }),
        options: {
          ...(seconds === undefined ? {} : { seconds }),
          ...(ratio === undefined ? {} : { ratio }),
          ...(resolution === undefined ? {} : { resolution }),
        },
      })
    },
  })

  const getMediaTask = defineTool({
    name: 'get_media_task',
    description: 'Read an existing media task status and any published asset IDs. A submission_unknown task may have been billed; do not resubmit it automatically.',
    parameters: { task_id: { type: 'string', required: true, description: 'Task ID returned by generate_image or generate_video.' } },
    output: output(),
    execute({ task_id }, exec) {
      const { scope } = authority(exec)
      requireNonBlank('task_id', task_id)
      return Promise.resolve(taskView(ctx.mediaGeneration.getTask(scope, task_id)))
    },
  })

  function canReadTasks(session: Session): boolean {
    if (ctx.mediaGeneration.hasConfiguredOperation()) return true
    const scope = workspaceScope(session)
    if (scope === undefined) return false
    try {
      return ctx.mediaGeneration.hasTasks(scope)
    } catch (error) {
      if (error instanceof HarnessError) {
        if (error.code === 'MEDIA_STORAGE_UNAVAILABLE') return true
        if (error.code === 'MEDIA_NOT_FOUND') return false
      }
      throw error
    }
  }

  const definitions = [generateImage, generateVideo, getMediaTask]
  const visible = (scope?: object) => {
    const agent = ctx.agents.list().find(candidate => candidate === scope)
    if (agent === undefined) return definitions
    return definitions.filter((tool) => {
      if (tool === generateImage) return ctx.mediaGeneration.hasConfiguredOperation('image.generate', 'image.edit')
      if (tool === generateVideo) return ctx.mediaGeneration.hasConfiguredOperation('video.generate', 'video.from_image')
      return canReadTasks(agent.session)
    })
  }
  ctx.tools.include({
    get: (name, scope) => visible(scope).find(tool => tool.name === name),
    getAll: visible,
  })
}
