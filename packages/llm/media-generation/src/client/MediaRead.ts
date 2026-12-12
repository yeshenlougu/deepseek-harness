/** Client resource providers for the two scoped media read endpoints. */
import type { ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import type { MediaSettingsView } from '../settings-schema.ts'
import { type MediaTaskView, mediaRequests } from './MediaRequests.ts'

/** An in-flight read may retain the prior data, but cannot authorize a recovery action. */
export type MediaRead<T> =
  | { readonly kind: 'checking'; readonly data: T | undefined }
  | { readonly kind: 'ready'; readonly data: T }

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface ResourceProtocolMap {
    /** Live task for one Workspace and authorized task ID. */
    'media-task': MediaRead<MediaTaskView>
    /** Media settings for the current Host profile. */
    'media-settings': MediaRead<MediaSettingsView>
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The task or roster was refused or is no longer visible. */
    'media/denied': Record<string, never>
    /** The authorized read failed without a usable result. */
    'media/unavailable': Record<string, never>
  }
}

/**
 * Address a live task with the Workspace admitted by the current Chat scope.
 * @param workspaceId - current Chat Workspace.
 * @param taskId - saved task receipt ID.
 * @returns stable resource address.
 */
export function mediaTaskAddress(workspaceId: WorkspaceId, taskId: string): string {
  return `dsh-resource://media-task/?${new URLSearchParams({ workspaceId, taskId })}`
}

/** Resource address for settings owned by the active Host profile. */
export const mediaSettingsAddress = 'dsh-resource://media-settings/'

const activeStates = new Set<MediaTaskView['state']>(['queued', 'submitting', 'remote_running', 'fetching', 'cancelling'])

interface MediaReads {
  readonly task: ResourceProvider<'media-task'>
  readonly settings: ResourceProvider<'media-settings'>
  readonly refresh: (address: string) => void
}

/**
 * Bind read streams to resource holds and expose an explicit recheck command.
 * @param requests - read-only transport callbacks used by the providers.
 * @returns resource provider definitions and a refresh command for held addresses.
 */
export function createMediaReads(requests: Pick<typeof mediaRequests, 'readTask' | 'readSettings'>): MediaReads {
  const refreshers = new Map<string, () => void>()
  async function* follow<T>(
    address: string, signal: AbortSignal,
    read: (signal: AbortSignal) => Promise<{ readonly kind: 'success'; readonly value: T } | { readonly kind: 'denied' | 'unavailable' }>,
    poll?: (value: T) => boolean,
  ): AsyncIterable<RemoteResult<MediaRead<T>>> {
    let last: T | undefined
    let delay: number | undefined
    let wake: (() => void) | undefined
    let requested = false
    // Both flags can change while the iterator is suspended at a yield or await.
    const aborted = () => signal.aborted
    const refreshRequested = () => requested
    const refresh = () => { requested = true; wake?.() }
    refreshers.set(address, refresh)
    try {
      while (!aborted()) {
        requested = false
        yield { ok: true, value: { kind: 'checking', data: last } }
        if (aborted()) break
        const result = await read(signal)
        if (aborted()) break
        if (result.kind === 'success') {
          last = result.value
          delay = poll?.(last) ? 2500 : undefined
          yield { ok: true, value: { kind: 'ready', data: last } }
        } else {
          delay = undefined
          if (result.kind === 'denied') last = undefined
          const code = result.kind === 'denied' ? 'media/denied' : 'media/unavailable'
          yield { ok: false, error: new RemoteError(code, 'Media read failed.', {}) }
        }
        if (!refreshRequested() && !aborted()) {
          await new Promise<void>((resolve) => {
            const finish = () => {
              clearTimeout(timer)
              signal.removeEventListener('abort', finish)
              wake = undefined
              resolve()
            }
            const timer = delay === undefined ? undefined : setTimeout(finish, delay)
            wake = finish
            signal.addEventListener('abort', finish, { once: true })
          })
        }
      }
    } finally {
      if (refreshers.get(address) === refresh) refreshers.delete(address)
    }
  }
  const deny = () => Promise.resolve({ kind: 'denied' } as const)
  const task: ResourceProvider<'media-task'> = {
    protocol: 'media-task',
    open(address, { signal }) {
      const params = new URL(address).searchParams
      const workspaceId = params.get('workspaceId') as WorkspaceId | null
      const taskId = params.get('taskId')
      return follow(address, signal, requestSignal => workspaceId === null || taskId === null
        ? deny() : requests.readTask(workspaceId, taskId, requestSignal), result => activeStates.has(result.state))
    },
  }
  const settings: ResourceProvider<'media-settings'> = {
    protocol: 'media-settings',
    open(address, { signal }) {
      return follow(address, signal, requests.readSettings)
    },
  }
  return { task, settings, refresh: (address: string) => { refreshers.get(address)?.() } }
}
