/** Workflow records shared by the Host and Web Client. */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-typert-protocol'
import type { automaticMilestones } from './milestones.ts'

/** Stable reasons a pipeline operation can be refused, for choosing a recovery action. */
export type PipelineRefusalReason =
  | 'invalid' | 'missing' | 'running' | 'blocked' | 'criteria' | 'result' | 'repositoryRequired'
  | 'checkout' | 'dirty' | 'upstream' | 'scan' | 'storage' | 'workspace' | 'documentChanged' | 'discussionUnavailable'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'requirementsPipeline/refused': { reason: PipelineRefusalReason }
    'requirementsPipeline/owner-only': Record<string, never>
  }
}

/** Stable requirement identifier. */
export type RequirementId = Branded<'PipelineRequirementId'>
/** Stable repository identifier. */
export type RepositoryId = Branded<'PipelineRepositoryId'>
/** Stable invocation identifier. */
export type RunId = Branded<'PipelineRunId'>
/** Review token changes whenever a supporting document or criterion changes. */
export type ReviewId = Branded<'PipelineReviewId'>
/** A specific version of an archived Markdown file. */
export type RevisionId = Branded<'PipelineRevisionId'>
/** Business conclusion, independent of the Agent turn's settlement. */
export type Verdict = 'pass' | 'fail' | 'needs-info' | 'unverified'
/** Evidence for a one-based position in the run's frozen criterion list. */
export interface CriterionOutcome { index: number; verdict: Verdict; evidence: string }
/** Normalized terminal report. Only explicit, complete passes can advance. */
export interface StageResult {
  verdict: Verdict
  summary: string
  criteria: CriterionOutcome[]
  tests: { command: string; exitCode: number; output: string }[]
}
/** Review and optional exception bound to one result and its inputs. */
export interface ReviewRequest {
  id: RequirementId
  visit: number
  runId: RunId
  reviewId: ReviewId
  action: 'approve' | 'return' | 'request-info' | 'waive'
  reason: string
}
/** Decision on the run and document versions displayed at review time. */
export interface ApprovalDecision extends ReviewRequest {
  actor: 'owner' | 'automatic'
  at: number
  revisions: RevisionId[]
}
/** The initial file stays at the run path. Owner revisions have their own immutable file. */
export interface DocumentRevision {
  id: RevisionId
  nodeId: string
  at: number
  author: 'owner' | 'agent'
  digest: string
  original: boolean
}
/** Ordered workflow stages, including the rework loop. */
export type Stage = 'analysis' | 'design' | 'development' | 'audit' | 'acceptance' | 'done' | 'rework'
/** Stages with an executable role. */
export type ActiveStage = Exclude<Stage, 'done'>
/** A stage with board and scheduled automation controls. */
export type AutomaticMilestone = typeof automaticMilestones[number]
/** Invocation points for a role. */
export type Trigger = 'run' | 'chat' | 'finalize'
/** Locally registered checkout. */
export interface Repository { id: RepositoryId; path: string }
/** The repository commit recorded before a node starts. */
export interface GitCheckpoint { repo: RepositoryId; commit: string }
/** Branch and commit captured together, including a checkout with no commits yet. */
export interface CheckoutIdentity { repo: RepositoryId; branch: string; commit: string | null }
/** Workflow target and optional Git recovery branches for the current visit. */
export interface RollbackPlan {
  from: Stage
  to: Stage
  visit: number
  running: boolean
  branches: { repo: RepositoryId; path: string; commit: string; branch: string }[]
}
/** Current checkout and its relationship to the locally known upstream. */
export interface RepositoryStatus { branch: string; branches: string[]; upstream: string; changes: string[]; ahead: number; behind: number }
/** A pinned role function and immutable version. */
export interface Binding { template: string; version: number }
/** A role's trigger bindings. */
export interface Role { calls: Partial<Record<Trigger, Binding>> }
/** A locally versioned role function. */
export interface Template { id: string; versions: { version: number; prompt: string }[] }
/** A subtask and its observable acceptance criterion. */
export interface Criterion { title: string; criteria: string }
/** Relative dispatch priority. Higher levels preempt waiting work, not active runs. */
export type Priority = 'low' | 'normal' | 'high' | 'urgent'
/** Workflow choices copied to a new requirement. */
export interface PipelineDefaults { analysis: boolean; design: 'interactive' | 'automatic'; audit: boolean }
/** Maximum active invocations, including workspace preparation. Identical checkouts always serialize. */
export interface PipelineConcurrency {
  global: number
  analysis: number
  design: number
  development: number
  rework: number
  audit: number
}
/** A managed link from the analysis workspace to a registered repository. */
export interface AnalysisWorkspaceLink { name: string; target: string }
/** Workspace path preview. A symlink workspace without its directory name has no resolved path. */
export type AnalysisWorkspacePreview =
  | { kind: 'default' | 'repository' | 'common-parent'; path: string }
  | { kind: 'symlink'; path: string | null; analysisRoot: string; links: AnalysisWorkspaceLink[] }
/** Resolved workspace reservation committed before the first analysis is eligible. */
export type AnalysisWorkspacePlan = (
  | { kind: 'default' | 'repository' | 'common-parent'; path: string }
  | { kind: 'symlink'; path: string; analysisRoot: string; links: AnalysisWorkspaceLink[] }
) & { repositories: string[] }
/** Analysis state, retained after the requirement advances. */
export interface InitialAnalysis {
  workspace: AnalysisWorkspacePlan
  status: 'queued' | 'preparing' | 'running' | 'success' | 'failed' | 'blocked' | 'interrupted'
  /** Directory segment for a managed workspace. */
  directoryName?: string
  /** Assigned when the first preparation attempt is reserved and reused on retry. */
  sessionId?: string
  /** Whether the Host opened a Session for this identity after workspace preparation. */
  sessionAvailable?: true
  /** Prior invocation requested by a queued retry. */
  retryOf?: RunId
  failure?: 'workspace' | 'execution'
  error?: string
}
/** New requirement and its initial analysis workspace selection. */
export interface CreateWithAnalysisRequest {
  title: string
  description: string
  repo: RepositoryId | null
  relatedRepos: RepositoryId[]
  tasks: Criterion[]
  priority: Priority
  directoryName?: string
  /** Imports default to registration. Manual creation defaults to queueing according to board policy. */
  registerOnly?: boolean | undefined
}
/** Result of validating or registering a single import row. */
export interface CreationRow {
  index: number
  title: string
  status: 'ready' | 'created' | 'duplicate' | 'invalid' | 'workspace'
  stage?: Stage | undefined
  id?: RequirementId | undefined
}
/** Batch preview revision prevents committing a changed selection or profile. */
export interface CreationPreview { revision: number; rows: CreationRow[] }
/** Host-owned explanation for the next automatic claim. */
export type WaitingReason = 'active' | 'blocked' | 'review' | 'failed' | 'complete' | 'manual' | 'paused'
  | 'excluded' | 'drained' | 'board' | 'node' | 'checkout' | 'capacity' | 'repository' | 'criteria' | 'ready' | 'discussion'
/** Entry into a workflow stage. Legacy entries can have an unknown actor. */
export interface StageTransition { stage: Stage; visit: number; actor?: 'owner' | ActiveStage; rollback?: true; reason?: string }
/** Requirement and current visit to its stage. */
export interface Requirement {
  id: RequirementId
  title: string
  description: string
  /** Primary checkout for every invocation, or null until one is selected. */
  repo: RepositoryId | null
  /** Additional checkouts held during analysis. Absent when none are associated. */
  relatedRepos?: RepositoryId[]
  /** Dispatch priority; absent records have normal priority. */
  priority?: Priority
  /** Whether to skip automatic starts and advancement. Absent is false. */
  autoExcluded?: boolean
  /** Registration without execution. Explicit start releases the hold. */
  registered?: true | undefined
  /** Derived on the Host for board readers only. */
  waiting?: WaitingReason | undefined
  /** A rolled-back node awaits an explicit invocation. */
  manualResume?: true
  /** Flow choices for requirements created through the analysis-aware form. */
  flow?: PipelineDefaults
  /** Reserved workspace and status of the automatic first analysis. */
  analysis?: InitialAnalysis
  tasks: Criterion[]
  /** Legacy per-requirement automation settings preserved in existing snapshots. */
  automaticMilestones: AutomaticMilestone[]
  stage: Stage
  visit: number
  /** Committed stage entries, ordered by visit. */
  transitions?: StageTransition[]
  block: string
  feedback: string
}
/** Persisted invocation, including the actual binding and result. */
export interface Run extends Binding {
  id: RunId
  sessionId: string
  item: RequirementId
  repo: RepositoryId | null
  /** Complete repository reservation when analysis uses more than the primary checkout. */
  repositories?: RepositoryId[]
  /** Whether this is an attempt at the requirement's initial analysis. */
  initialAnalysis?: true
  stage: Stage
  visit: number
  trigger: Trigger
  input: string
  started: number
  ended: number | null
  status: 'running' | 'success' | 'blocked' | 'failed' | 'interrupted'
  outcome: string
  result: string
  retryOf: RunId | null
  /** The follow-up turn holds the same repositories until all child work settles. */
  turnActive?: true | undefined
  turnIssue?: 'busy' | 'changed' | 'interrupted' | undefined
  baseline?: CheckoutIdentity[] | undefined
  /** Inputs and evidence associated with a terminal submission. */
  criteria?: Criterion[] | undefined
  stageResult?: StageResult | undefined
  reviewId?: ReviewId | undefined
  approval?: 'pending' | 'approved' | 'returned' | 'invalidated' | undefined
  decisions?: ApprovalDecision[] | undefined
  revisions?: DocumentRevision[] | undefined
  /** Repository commits captured before this invocation touched the workspaces. */
  gitCheckpoints?: GitCheckpoint[]
  /** Explicit lifetime of an interactive discussion. Legacy discussions are closed. */
  discussionOpen?: boolean
  /** Editable drafts belong to this discussion until they are archived. */
  drafts?: { nodeId: string; markdown: string }[]
  /** Node documents committed when the requirement leaves this visit. Absent on older runs. */
  documents?: WorkflowDocument[]
  /** Node filenames fixed at dispatch for a run that produces archive files. */
  archiveTargets?: WorkflowDocument[]
  /** Owner-edited Markdown per archived node. The original invocation result is retained. */
  documentEdits?: { nodeId: string; markdown: string }[]
}
/** Editable milestone with role references and a position in canvas coordinates. */
export interface WorkflowDiagramNode {
  id: string
  name: string
  roleStages: ActiveStage[]
  x: number
  y: number
  documentName?: string | undefined
  /** Automatic execution override. Omission uses the built-in default, or off for a custom node. */
  automatic?: boolean | undefined
  /** Permission to advance independently of permission to start. */
  approval?: 'manual' | 'automatic' | undefined
}
/** Fixed file name and display name for a node's archived invocation result. */
export interface WorkflowDocument { nodeId: string; name: string; fileName: string }
/** Directed connection from a milestone's pass or return port. */
export interface WorkflowDiagramRoute { source: string; target: string; outcome: 'pass' | 'return' }
/** Profile diagram with distinct start and terminal milestone IDs. */
export interface WorkflowDiagram { nodes: WorkflowDiagramNode[]; start: string; end: string; routes: WorkflowDiagramRoute[] }
/** Owner-selected action and wall-clock time for an automatic pipeline stage. */
export interface PipelineScheduleRequest {
  stage: AutomaticMilestone
  action: 'start' | 'drain' | 'window'
  /** Exclusive end of a window, on the next local date for overnight periods. */
  endTime?: string | undefined
  frequency: 'daily' | 'once'
  /** Local time in 24-hour HH:mm format. */
  time: string
  /** Local date in YYYY-MM-DD format. Required for once and omitted for daily. */
  date?: string
  /** Named IANA time zone, including UTC. */
  timeZone: string
}
/** Saved rule with its next execution or a missed one-time occurrence. */
export interface PipelineScheduleRule extends PipelineScheduleRequest {
  id: string
  /** Epoch milliseconds of the next execution, or null when missed. */
  nextAt: number | null
  status?: 'missed'
}
/** Profile-owned workflow snapshot. */
export interface PipelineState {
  version: 1
  revision: number
  /** Pause all automatic reservations, including scheduled starts. */
  paused?: boolean | undefined
  /** Stages enabled for every non-excluded requirement. Absent means all lane switches are off. */
  stageAutomation?: AutomaticMilestone[]
  /** Stages that refuse new automatic reservations until started again. Absent means no stage is drained. */
  drainedStages?: AutomaticMilestone[]
  /** Saved rules. Absent means no rules have been configured. */
  schedules?: PipelineScheduleRule[]
  /** New requirement choices. Absent uses the starter defaults. */
  defaults?: PipelineDefaults
  /** Dispatch limits. Absent uses the starter limits. */
  concurrency?: PipelineConcurrency
  /** Saved diagram for Settings. Absent uses a starter diagram derived from the production routes. */
  workflowDiagram?: WorkflowDiagram
  requirements: Requirement[]
  repositories: Repository[]
  runs: Run[]
  /** Closed Session identities retained when the owner deletes their requirements. */
  closedSessions?: string[]
  roles: Record<ActiveStage, Role>
  templates: Template[]
}
