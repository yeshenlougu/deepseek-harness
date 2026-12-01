/** Workflow records shared by the Host and Web Client. */
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Stable requirement identifier. */
export type RequirementId = Branded<'PipelineRequirementId'>
/** Stable repository identifier. */
export type RepositoryId = Branded<'PipelineRepositoryId'>
/** Stable invocation identifier. */
export type RunId = Branded<'PipelineRunId'>
/** Ordered workflow stages, including the rework loop. */
export type Stage = 'analysis' | 'design' | 'development' | 'audit' | 'acceptance' | 'done' | 'rework'
/** Stages with an executable role. */
export type ActiveStage = Exclude<Stage, 'done'>
/** Invocation points for a role. */
export type Trigger = 'run' | 'chat' | 'finalize'
/** Locally registered checkout. */
export interface Repository { id: RepositoryId; path: string }
/** Current checkout and its relationship to the locally known upstream. */
export interface RepositoryStatus { branch: string; branches: string[]; upstream: string; changes: string[]; ahead: number; behind: number }
/** A pinned role function and immutable version. */
export interface Binding { template: string; version: number }
/** A role's trigger bindings and automatic execution setting. */
export interface Role { auto: boolean; calls: Partial<Record<Trigger, Binding>> }
/** A locally versioned role function. */
export interface Template { id: string; versions: { version: number; prompt: string }[] }
/** A subtask and its observable acceptance criterion. */
export interface Criterion { title: string; criteria: string }
/** Requirement and current visit to its stage. */
export interface Requirement {
  id: RequirementId
  title: string
  description: string
  repo: RepositoryId
  tasks: Criterion[]
  stage: Stage
  visit: number
  block: string
  feedback: string
}
/** Persisted invocation, including the actual binding and result. */
export interface Run extends Binding {
  id: RunId
  sessionId: string
  item: RequirementId
  repo: RepositoryId
  stage: ActiveStage
  visit: number
  trigger: Trigger
  input: string
  started: number
  ended: number | null
  status: 'running' | 'success' | 'blocked' | 'failed' | 'interrupted'
  outcome: string
  result: string
  retryOf: RunId | null
}
/** Profile-owned workflow snapshot. */
export interface PipelineState {
  version: 1
  revision: number
  requirements: Requirement[]
  repositories: Repository[]
  runs: Run[]
  roles: Record<ActiveStage, Role>
  templates: Template[]
}
