/** Validation for profile data loaded from local storage. */
import { z } from 'zod'
import type { PipelineState, RepositoryId, RequirementId, RunId } from './types.ts'

const requirementId = z.uuid().transform(id => id as RequirementId)
const repositoryId = z.uuid().transform(id => id as RepositoryId)
const runId = z.uuid().transform(id => id as RunId)
const active = z.enum(['analysis', 'design', 'development', 'audit', 'acceptance', 'rework'])
const trigger = z.enum(['run', 'chat', 'finalize'])
const version = z.int().positive()
const binding = z.object({ template: z.string(), version })
const role = z.object({ auto: z.boolean(), calls: z.partialRecord(trigger, binding) })

/** Durable version-one workflow records. */
export const stateSchema: z.ZodType<PipelineState> = z.object({
  version: z.literal(1), revision: z.int().nonnegative(),
  requirements: z.array(z.object({
    id: requirementId, title: z.string(), description: z.string(), repo: repositoryId,
    tasks: z.array(z.object({ title: z.string(), criteria: z.string() })), stage: active.or(z.literal('done')),
    visit: version, block: z.string(), feedback: z.string(),
  })),
  repositories: z.array(z.object({ id: repositoryId, path: z.string() })),
  runs: z.array(binding.extend({
    id: runId, sessionId: z.string(), item: requirementId, repo: repositoryId, stage: active, visit: version, trigger,
    input: z.string(), started: z.number(), ended: z.number().nullable(),
    status: z.enum(['running', 'success', 'blocked', 'failed', 'interrupted']), outcome: z.string(), result: z.string(), retryOf: runId.nullable(),
  })),
  roles: z.record(active, role),
  templates: z.array(z.object({ id: z.string(), versions: z.array(z.object({ version, prompt: z.string() })) })),
})
