/** Typed refusals for workflow validation, storage and owner commands. */
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { PipelineRefusalReason } from './types.ts'

/** Expected pipeline and checkout failures. */
export class PipelineError extends HarnessError {
  constructor(readonly reason: PipelineRefusalReason, message: string, options?: ErrorOptions) {
    super(message, reason === 'repositoryRequired' ? 'PIPELINE_REPOSITORY_REQUIRED' : `PIPELINE_${reason.toUpperCase()}`, options)
  }
}

/** Reject commands that do not satisfy a workflow precondition.
 * @param condition - Required condition.
 * @param reason - Recovery category.
 * @param message - Diagnostic for the failed condition.
 * @returns No value. On return, TypeScript narrows `condition` to a truthy value.
 */
export function requireCondition(condition: unknown, reason: PipelineError['reason'], message: string): asserts condition {
  if (!condition) throw new PipelineError(reason, message)
}
