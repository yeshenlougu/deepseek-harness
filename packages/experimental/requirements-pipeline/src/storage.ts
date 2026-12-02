/** Validation for profile data loaded from local storage. */
import { z } from 'zod'
import { automaticMilestones } from './milestones.ts'
import type { PipelineState, RepositoryId, RequirementId, RunId } from './types.ts'

const requirementId = z.uuid().transform(id => id as RequirementId)
const repositoryId = z.uuid().transform(id => id as RepositoryId)
const runId = z.uuid().transform(id => id as RunId)
const active = z.enum(['analysis', 'design', 'development', 'audit', 'acceptance', 'rework'])
const trigger = z.enum(['run', 'chat', 'finalize'])
const version = z.int().positive()
const binding = z.object({ template: z.string(), version })
const role = z.object({ auto: z.boolean().optional(), calls: z.partialRecord(trigger, binding) })
const enabledMilestones = z.array(z.enum(automaticMilestones))

/** Durable version-one workflow records. */
export const stateSchema: z.ZodType<PipelineState> = z.object({
  version: z.literal(1), revision: z.int().nonnegative(),
  stageAutomation: enabledMilestones.optional(),
  requirements: z.array(z.object({
    id: requirementId, title: z.string(), description: z.string(), repo: repositoryId.nullable(),
    relatedRepos: z.array(repositoryId).optional(), priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
    autoExcluded: z.boolean().optional(),
    tasks: z.array(z.object({ title: z.string(), criteria: z.string() })), stage: active.or(z.literal('done')),
    visit: version, block: z.string(), feedback: z.string(), automaticMilestones: enabledMilestones.optional(),
  }).refine(({ repo, relatedRepos }) => !relatedRepos?.length || (repo !== null
    && !relatedRepos.includes(repo) && new Set(relatedRepos).size === relatedRepos.length), {
    path: ['relatedRepos'], message: 'Related repositories must be distinct and require a primary repository.',
  })),
  repositories: z.array(z.object({ id: repositoryId, path: z.string() })),
  runs: z.array(binding.extend({
    id: runId, sessionId: z.string(), item: requirementId, repo: repositoryId, stage: active, visit: version, trigger,
    input: z.string(), started: z.number(), ended: z.number().nullable(),
    status: z.enum(['running', 'success', 'blocked', 'failed', 'interrupted']), outcome: z.string(), result: z.string(), retryOf: runId.nullable(),
  })),
  roles: z.record(active, role),
  templates: z.array(z.object({ id: z.string(), versions: z.array(z.object({ version, prompt: z.string() })) })),
}).transform(({ requirements, roles, stageAutomation, ...state }): PipelineState => {
  const inherited = automaticMilestones.filter(stage => roles[stage].auto === true)
  return {
    ...state,
    ...(stageAutomation === undefined ? {} : { stageAutomation }),
    requirements: requirements.map(({ relatedRepos, priority, autoExcluded, automaticMilestones: milestones, ...item }) => ({
      ...item,
      ...(relatedRepos?.length ? { relatedRepos } : {}),
      ...(priority === undefined ? {} : { priority }),
      ...(autoExcluded === undefined ? {} : { autoExcluded }),
      automaticMilestones: milestones ?? [...inherited],
    })),
    roles: {
      analysis: { calls: roles.analysis.calls },
      design: { calls: roles.design.calls },
      development: { calls: roles.development.calls },
      audit: { calls: roles.audit.calls },
      acceptance: { calls: roles.acceptance.calls },
      rework: { calls: roles.rework.calls },
    },
  }
})
