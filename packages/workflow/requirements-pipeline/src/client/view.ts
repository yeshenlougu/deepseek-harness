/** Client commands and view data shared by the pipeline's panels. */
import { useRef, useState } from 'react'
import type { SubmitEvent } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-requirements-pipeline/remote'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { PipelineRefusalReason, PipelineState, RequirementId, Stage, Trigger } from '../types.ts'
import type { Key } from './locale.ts'

/** Display order follows the main flow, with the return lane before audit. */
export const stages: readonly Stage[] = ['analysis', 'design', 'development', 'rework', 'audit', 'acceptance', 'done']
/** Trigger display order within one stage. */
export const triggers: readonly Trigger[] = ['run', 'chat', 'finalize']

/** Requirement and optional visit selected from another plugin surface. */
export interface BoardTarget { id: RequirementId; visit?: number | undefined; review?: boolean | undefined }

/** Explicit Remote commands contributed by the pipeline Client. */
export type Commands = Pick<Context['remote']['requirementsPipeline'],
  'activity' | 'history' | 'runDetail' | 'documentHistory' | 'documentRevision' | 'linkChangeRequest' | 'refreshEvidence'
  | 'modelCatalog' | 'saveRole' | 'saveWorkflow' | 'setDefaultWorkflow' | 'disableWorkflow' | 'migrateWorkflow' | 'simulateWorkflow' | 'decideHuman'
  | 'pauseAutomation' | 'startRegistered' | 'previewCreation' | 'importRequirements'
  | 'createMilestone' | 'createWithAnalysis' | 'previewAnalysis' | 'removeRequirement' | 'setRepositories' | 'addCriterion' | 'block' | 'review'
  | 'setDefaults' | 'setConcurrency' | 'saveTemplate' | 'invoke'
  | 'addSchedule' | 'removeSchedule' | 'setStageAutomatic'
  | 'previewRollback' | 'prepareRollbackGit' | 'rollbackStage'
  | 'openDesignDiscussion' | 'readDocument' | 'saveDocument' | 'setPriority' | 'setAutoExcluded' | 'discover' | 'register' | 'inspect' | 'fetch' | 'change'>
  & { openSession: (sessionId: string) => Promise<void> }
/** Start or look up a design discussion and navigate to its Session.
 * @param commands - Current profile's pipeline and workspace commands.
 * @param id - Requirement whose current design visit owns the discussion.
 * @param visit - Selected branch visit.
 * @returns Success after opening the Session, or the command's refusal.
 */
export async function openDesignSession(commands: Commands, id: RequirementId, visit: number): Promise<RemoteResult<string>> {
  const result = await commands.openDesignDiscussion(id, visit)
  if (!result.ok) return result
  try { await commands.openSession(result.value) }
  catch (cause) {
    return { ok: false, error: new RemoteError('requirementsPipeline/refused', 'Could not open the design conversation.',
      { reason: 'discussionUnavailable' }, { cause }) }
  }
  return result
}

/** Page labels supplied through the standard locale seat. */
export type T = (key: Key, params?: Record<string, string | number>) => string
/** Run one mutating command; callbacks run only on a successful reply. */
export type Action = <Value>(call: () => Promise<RemoteResult<Value>>, succeeded?: (value: Value) => void) => void
/** Shared inputs for a view operating on the committed pipeline snapshot. */
export type View = { state: PipelineState; t: T; commands: Commands; action: Action; busy: boolean; refresh: () => void }

const refusalLabels = {
  invalid: 'invalidRequest', missing: 'missingRecord', running: 'repositoryBusy', blocked: 'requestBlocked',
  criteria: 'needsCriterion', result: 'needsResult', checkout: 'checkoutFailed', dirty: 'dirtyCheckout',
  upstream: 'upstreamMissing', scan: 'scanFailed', storage: 'storageUnavailable', repositoryRequired: 'repositoryRequired',
  modelUnavailable: 'pipelineModelUnavailable', workspace: 'boardWorkspaceFailed', documentChanged: 'boardDocumentChanged', discussionUnavailable: 'boardDiscussionUnavailable',
} as const

type RefusalLabels = Partial<Record<PipelineRefusalReason, Key>>

function failureKey(error: RemoteFailure, labels: RefusalLabels): Key {
  if (error.code === 'requirementsPipeline/refused') {
    const reason = error.details.reason
    return labels[reason] ?? refusalLabels[reason]
  }
  if (error.code === 'requirementsPipeline/owner-only') return 'ownerOnly'
  if (error.code === 'gateway/bad-request') return 'invalidRequest'
  return 'unknownOutcome'
}

/** Scope pending and failed command state to the form or panel that initiated it.
 * @param t - locale lookup for command errors.
 * @param labels - operation-specific messages for Host refusals.
 * @returns command dispatcher, pending and error state, and an error reset.
 */
export function usePipelineAction(t: T, labels: RefusalLabels = {}): {
  action: Action
  navigate: (open: () => Promise<void>) => void
  busy: boolean
  failure: string | undefined
  clearFailure: () => void
} {
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Key>()
  const action: Action = (call, succeeded) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setFailure(undefined)
    void (async () => {
      try {
        const reply = await call()
        if (reply.ok) succeeded?.(reply.value)
        else setFailure(failureKey(reply.error, labels))
      } catch (_dispatchError) {
        setFailure('unknownOutcome')
      } finally {
        pending.current = false
        setBusy(false)
      }
    })()
  }
  const navigate = (open: () => Promise<void>) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setFailure(undefined)
    void open().catch(() => { setFailure('conversationUnavailable') }).finally(() => {
      pending.current = false
      setBusy(false)
    })
  }
  return { action, navigate, busy, failure: failure && t(failure), clearFailure: () => { setFailure(undefined) } }
}

/** Read a text control from a submitted form.
 * @param form - values captured at submit time.
 * @param name - name of the text control.
 * @returns the form value, or an empty string when absent.
 */
export function field(form: FormData, name: string): string {
  const value = form.get(name)
  return typeof value === 'string' ? value : ''
}

/** Dispatch a local React form without navigating away.
 * @param event - native form submission.
 * @param action - command receiving captured values and a success-only reset callback.
 */
export function submit(event: SubmitEvent<HTMLFormElement>, action: (form: FormData, reset: () => void) => void): void {
  event.preventDefault()
  const form = event.currentTarget
  action(new FormData(form), () =>{  form.reset() })
}
