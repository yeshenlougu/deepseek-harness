/** Validation for profile data loaded from local storage. */
import { z } from 'zod'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { intakeFieldsSchema } from './intake.ts'
import { automaticMilestones, defaultAutomaticMilestones, isValidPipelineConcurrency } from './milestones.ts'
import {
  bindingSchema as binding, deniedToolsSchema, modelSchema, instanceSchema, triggerSchema as trigger,
  validWorkflowReferences, workflowReferenceSchema, workflowsSchema,
} from './graph-storage.ts'
import { discussionStage } from './discussions.ts'
import { schedulesSchema } from './schedule.ts'
import type { PipelineState, RepositoryId, RequirementId, ReviewId, RevisionId, RunId, WorkflowDiagram } from './types.ts'
import { workflowDocumentLimit } from './workflow-documents.ts'
import { validateWorkflowDiagram } from './workflow-diagram.ts'
import { isWorkflowDocumentName, workflowLimits } from './workflow-files.ts'

const intakeSessionId = z.string().min(1).transform(id => id as SessionId)
const requirementId = z.uuid().transform(id => id as RequirementId)
const repositoryId = z.uuid().transform(id => id as RepositoryId)
const runId = z.uuid().transform(id => id as RunId)
const reviewId = z.uuid().transform(id => id as ReviewId)
const revisionId = z.uuid().transform(id => id as RevisionId)
const verdict = z.enum(['pass', 'fail', 'needs-info', 'unverified'])
const criterion = z.object({ title: z.string(), criteria: z.string() })
/** Limits for reports from model tools, durable runs and owner review. */
export const stageResultSchema = z.object({
  verdict, summary: z.string().max(4_000),
  criteria: z.array(z.object({ index: z.int().positive().max(50), verdict, evidence: z.string().max(4_000) })).max(50),
  tests: z.array(z.object({ command: z.string().trim().min(1).max(2_000), exitCode: z.int(), output: z.string().max(4_000) })).max(50),
})
/** Exact run, visit and document set reviewed by the owner. */
export const reviewSchema = z.object({
  id: requirementId, runId, visit: z.int().positive(), reviewId,
  action: z.enum(['approve', 'return', 'request-info', 'waive']), reason: z.string().trim().max(4_000),
})
const active = z.enum(['analysis', 'design', 'development', 'audit', 'acceptance', 'rework'])
const stage = active.or(z.literal('done'))
const version = z.int().positive()
const roleProfileSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,79}$/u), name: z.string().trim().min(1).max(100), stage: active, revision: z.int().nonnegative(),
  alternatives: z.partialRecord(trigger, z.array(binding.strict()).min(1)).optional(),
  calls: z.partialRecord(trigger, binding), model: modelSchema.optional(), deniedTools: deniedToolsSchema,
}).strict()
/** Validated owner role profile. */
export const roleSettingsSchema = roleProfileSchema.refine((value) => {
  const discussion = discussionStage(value.stage)
  return trigger.options.every((operation) => {
    const primary = value.calls[operation]
    const additional = value.alternatives?.[operation]
    const supported = discussion ? operation !== 'run' : operation === 'run'
    if (!supported) return !primary && !additional
    if (!primary) return false
    const templates = new Set([primary.template])
    for (const entry of additional ?? []) {
      if (templates.has(entry.template)) return false
      templates.add(entry.template)
    }
    return true
  })
})
const role = z.object({ auto: z.boolean().optional(), calls: z.partialRecord(trigger, binding) })
const enabledMilestones = z.array(z.enum(automaticMilestones))
const nodeId = z.string().max(workflowLimits.maxIdLength).regex(/^[\w-]+$/u)

/** Profile preferences for Standard delivery v1. */
export const defaultsSchema = z.object({ analysis: z.boolean(), audit: z.boolean() })
// The former design preference only ordered buttons. It never authorized a background run.
const flowSchema = defaultsSchema.extend({ designMode: z.enum(['interactive', 'automatic']).optional() })
/** Profile limits validated against the supported scheduling policy. */
export const concurrencySchema = z.object({
  global: z.int(), analysis: z.int(), design: z.int(), development: z.int(), rework: z.int(), audit: z.int(),
}).refine(isValidPipelineConcurrency)

/** Decode the settings diagram saved before storage version 3. */
export const workflowDiagramSchema = z.object({
  nodes: z.array(z.object({
    id: z.string().max(workflowLimits.maxIdLength), name: z.string().max(workflowLimits.maxNameLength),
    roleStages: z.array(active).max(active.options.length), x: z.number(), y: z.number(),
    documentName: z.string().max(workflowLimits.maxDocumentNameLength).optional(),
    automatic: z.boolean().optional(), approval: z.enum(['manual', 'automatic']).optional(),
  })).min(2).max(workflowLimits.maxNodes),
  start: z.string().max(workflowLimits.maxIdLength), end: z.string().max(workflowLimits.maxIdLength),
  routes: z.array(z.object({
    source: z.string().max(workflowLimits.maxIdLength), target: z.string().max(workflowLimits.maxIdLength),
    outcome: z.enum(['pass', 'return']),
  })).max(workflowLimits.maxRoutes),
}).refine(diagram => validateWorkflowDiagram(diagram) === undefined, 'Invalid milestone or connection in the workflow diagram.')
  .transform(diagram => ({ ...diagram, nodes: diagram.nodes.map(node => ({ ...node, name: node.name.trim() })) }))

const workspace = z.discriminatedUnion('kind', [
  z.object({ kind: z.enum(['default', 'repository', 'common-parent']), path: z.string(), repositories: z.array(z.string()) }),
  z.object({
    kind: z.literal('symlink'), path: z.string(), analysisRoot: z.string(), repositories: z.array(z.string()),
    links: z.array(z.object({ name: z.string(), target: z.string() })),
  }),
])
const analysis = z.object({
  workspace, directoryName: z.string().optional(), sessionId: z.string().optional(),
  sessionAvailable: z.literal(true).optional(), retryOf: runId.optional(),
  status: z.enum(['queued', 'preparing', 'running', 'success', 'failed', 'blocked', 'interrupted']),
  failure: z.enum(['workspace', 'execution']).optional(), error: z.string().optional(),
}).refine(entry => ((entry.status === 'queued' && !entry.sessionAvailable) || entry.sessionId !== undefined)
  && (entry.retryOf === undefined || (entry.status === 'queued' && entry.sessionId !== undefined)))

const documentList = z.array(z.object({
  nodeId, name: z.string().max(workflowLimits.maxNameLength), fileName: z.string().refine(isWorkflowDocumentName),
})).max(workflowLimits.maxNodes)

function savedAnalysis(initial: z.infer<typeof analysis>) {
  return {
    workspace: initial.workspace, status: initial.status,
    ...(initial.directoryName === undefined ? {} : { directoryName: initial.directoryName }),
    ...(initial.sessionId === undefined ? {} : { sessionId: initial.sessionId }),
    ...(initial.sessionAvailable === undefined ? {} : { sessionAvailable: initial.sessionAvailable }),
    ...(initial.retryOf === undefined ? {} : { retryOf: initial.retryOf }),
    ...(initial.failure === undefined ? {} : { failure: initial.failure }),
    ...(initial.error === undefined ? {} : { error: initial.error }),
  }
}

/** Pre-migration storage fields never exposed through the profile API. */
export type StoredProfile = PipelineState & { workflowDiagram?: WorkflowDiagram }

/** Versioned profile data, with legacy field normalization before migration. */
export const stateSchema: z.ZodType<StoredProfile> = z.object({
  version: z.union([z.literal(1), z.literal(2), z.literal(3)]), workflows: workflowsSchema.optional(),
  defaultWorkflow: workflowReferenceSchema.optional(),
  events: z.array(z.object({
    revision: z.int().nonnegative(), at: z.number(), actor: z.enum(['owner', 'host', 'automatic']),
    operation: z.string(), item: requirementId.optional(), visit: version.optional(), runId: runId.optional(),
    reason: z.string().optional(), result: z.string().optional(),
  })).optional(),
  roleProfiles: z.array(roleSettingsSchema).optional(),
  migration: z.object({ at: z.number(), backup: z.string() }).optional(),
  revision: z.int().nonnegative(),
  paused: z.boolean().optional(), stageAutomation: enabledMilestones.optional(),
  drainedStages: enabledMilestones.max(automaticMilestones.length).refine(stages => new Set(stages).size === stages.length).optional(),
  schedules: schedulesSchema.optional(),
  defaults: defaultsSchema.optional(), concurrency: concurrencySchema.optional(), workflowDiagram: workflowDiagramSchema.optional(),
  intakeDrafts: z.array(intakeFieldsSchema.extend({
    sessionId: intakeSessionId, revision: z.int().positive(), edited: z.literal(true).optional(),
  })).optional(),
  requirements: z.array(z.object({
    id: requirementId, title: z.string(), description: z.string(), repo: repositoryId.nullable(),
    intakeSessionId: intakeSessionId.optional(),
    relatedRepos: z.array(repositoryId).optional(), priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
    autoExcluded: z.boolean().optional(), flow: flowSchema.optional(), analysis: analysis.optional(),
    tasks: z.array(criterion), stage,
    transitions: z.array(z.object({ stage, visit: version, actor: active.or(z.literal('owner')).optional(),
      rollback: z.literal(true).optional(), reason: z.string().max(4_000).optional() })).optional(),
    changeRequests: z.array(z.object({ repo: repositoryId, url: z.string().max(2048) })).optional(),
    workflow: instanceSchema.optional(), registered: z.literal(true).optional(), manualResume: z.literal(true).optional(),
    visit: version, block: z.string(), feedback: z.string(), automaticMilestones: enabledMilestones.optional(),
  }).refine(({ repo, relatedRepos }) => !relatedRepos?.length || (repo !== null
    && !relatedRepos.includes(repo) && new Set(relatedRepos).size === relatedRepos.length), {
    path: ['relatedRepos'], message: 'Related repositories must be distinct and require a primary repository.',
  })),
  repositories: z.array(z.object({ id: repositoryId, path: z.string() })),
  runs: z.array(binding.extend({
    id: runId, sessionId: z.string(), item: requirementId, repo: repositoryId.nullable(), stage, visit: version, trigger,
    repositories: z.array(repositoryId).optional(), initialAnalysis: z.literal(true).optional(),
    input: z.string(), started: z.number(), ended: z.number().nullable(),
    status: z.enum(['running', 'success', 'blocked', 'failed', 'interrupted']), outcome: z.string(), result: z.string(), retryOf: runId.nullable(),
    requiredEvidence: z.array(z.enum(['tests', 'commit', 'pull-request', 'checks'])).optional(),
    delivery: z.array(z.object({
      repo: repositoryId, at: z.number(), before: z.string().nullable(), after: z.string().nullable(), branch: z.string(),
      files: z.array(z.string()), changes: z.array(z.string()), truncated: z.boolean(), stale: z.boolean(),
      forge: z.object({
        url: z.string(), state: z.enum(['open', 'merged', 'closed', 'unavailable']), draft: z.boolean(), head: z.string(),
        checks: z.enum(['none', 'pending', 'success', 'failure', 'incomplete']),
        jobs: z.array(z.object({ name: z.string(), state: z.string() })),
      }).optional(),
    })).optional(),
    execution: z.object({
      model: modelSchema, preset: z.string(), role: z.string(), deniedTools: deniedToolsSchema,
      source: z.enum(['node', 'role', 'host']),
    }).optional(),
    inputs: z.array(z.object({ runId, nodeId, revision: revisionId.optional() })).optional(),
    nodeId: nodeId.optional(), turnActive: z.literal(true).optional(), turnIssue: z.enum(['busy', 'changed', 'interrupted']).optional(),
    baseline: z.array(z.object({
      repo: repositoryId, branch: z.string(), commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u).nullable(),
    })).optional(),
    criteria: z.array(criterion).optional(), stageResult: stageResultSchema.optional(), reviewId: reviewId.optional(),
    approval: z.enum(['pending', 'approved', 'returned', 'invalidated']).optional(),
    decisions: z.array(reviewSchema.extend({ actor: z.enum(['owner', 'automatic']), at: z.number(), revisions: z.array(revisionId) })).optional(),
    revisions: z.array(z.object({
      id: revisionId, nodeId, at: z.number(), author: z.enum(['owner', 'agent']), digest: z.string().regex(/^[a-f0-9]{64}$/u), original: z.boolean(),
    })).optional(),
    documents: documentList.optional(), archiveTargets: documentList.optional(),
    discussionOpen: z.boolean().optional(),
    gitCheckpoints: z.array(z.object({ repo: repositoryId, commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u) })).optional(),
    drafts: z.array(z.object({ nodeId: z.string(), markdown: z.string().max(workflowDocumentLimit) })).optional(),
    documentEdits: z.array(z.object({ nodeId, markdown: z.string().max(workflowDocumentLimit) })).max(workflowLimits.maxNodes)
      .refine(edits => new Set(edits.map(edit => edit.nodeId)).size === edits.length).optional(),
  })),
  closedSessions: z.array(z.string()).optional(),
  roles: z.record(active, role),
  templates: z.array(z.object({ id: z.string(), versions: z.array(z.object({ version, prompt: z.string() })) })),
}).transform(({
  requirements, runs, roles, closedSessions, stageAutomation, drainedStages, schedules, defaults, concurrency, workflowDiagram, ...state
}): StoredProfile => {
  const inherited = defaultAutomaticMilestones.filter(stage => roles[stage].auto === true)
  return {
    ...state,
    ...(closedSessions === undefined ? {} : { closedSessions }),
    ...(stageAutomation === undefined ? {} : { stageAutomation }),
    ...(drainedStages === undefined ? {} : { drainedStages }),
    ...(schedules === undefined ? {} : { schedules }),
    ...(defaults === undefined ? {} : { defaults }),
    ...(concurrency === undefined ? {} : { concurrency }),
    ...(workflowDiagram === undefined ? {} : { workflowDiagram }),
    runs: runs.map(({
      initialAnalysis, repositories, documents, documentEdits, archiveTargets, discussionOpen, drafts, gitCheckpoints, ...run
    }) => ({
      ...run,
      ...(discussionOpen === undefined ? {} : { discussionOpen }),
      ...(drafts === undefined ? {} : { drafts }),
      ...(gitCheckpoints === undefined ? {} : { gitCheckpoints }),
      ...(initialAnalysis === undefined ? {} : { initialAnalysis }),
      ...(documents === undefined ? {} : { documents }),
      ...(archiveTargets === undefined ? {} : { archiveTargets }),
      ...(documentEdits === undefined ? {} : { documentEdits }),
      ...(repositories === undefined ? {} : { repositories }),
    })),
    requirements: requirements.map(({
      relatedRepos, priority, autoExcluded, manualResume, flow, analysis: initial, automaticMilestones: milestones, transitions, ...item
    }) => ({
      ...item,
      ...(relatedRepos?.length ? { relatedRepos } : {}),
      ...(priority === undefined ? {} : { priority }),
      ...(autoExcluded === undefined ? {} : { autoExcluded }),
      ...(manualResume === undefined ? {} : { manualResume }),
      ...(flow === undefined ? {} : { flow }),
      ...(transitions === undefined ? {} : { transitions: transitions.map(({ actor, rollback, reason, ...entry }) => ({
        ...entry, ...(actor === undefined ? {} : { actor }), ...(rollback === undefined ? {} : { rollback }),
        ...(reason === undefined ? {} : { reason }),
      })) }),
      ...(initial === undefined ? {} : { analysis: savedAnalysis(initial) }),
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
}).refine(state => state.version !== 3 || !state.workflowDiagram, 'Unexpected milestone diagram in a versioned profile.')
  .refine(validWorkflowReferences, 'Invalid published workflow or execution cursor.')
