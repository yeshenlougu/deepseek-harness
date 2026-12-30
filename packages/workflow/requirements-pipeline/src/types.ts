/** Workflow records shared by the Host and Web Client. */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-typert-protocol'
import type { automaticMilestones } from './milestones.ts'

/** Stable identity shared by the Host and Client. */
export const requirementsPreset = 'requirements-management'

/** Stable reasons a pipeline operation can be refused, for choosing a recovery action. */
export type PipelineRefusalReason =
  | 'invalid' | 'missing' | 'running' | 'blocked' | 'criteria' | 'result' | 'repositoryRequired'
  | 'modelUnavailable' | 'checkout' | 'dirty' | 'upstream' | 'scan' | 'storage' | 'workspace' | 'documentChanged' | 'discussionUnavailable'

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
  /** All actual predecessor visits when a joined review has several inputs. */
  predecessors?: { visit: number; nodeId: string; stage: Stage }[] | undefined
  visit: number
  running: boolean
  branches: { repo: RepositoryId; path: string; commit: string; branch: string }[]
}
/** Current checkout and its relationship to the locally known upstream. */
export interface RepositoryStatus {
  commit?: string | undefined
  branch: string
  branches: string[]
  upstream: string
  changes: string[]
  ahead: number
  behind: number
}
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
/** Standard delivery preferences copied to a new requirement. */
export interface PipelineDefaults { analysis: boolean; audit: boolean }
/** Start a design discussion manually or queue the design finalizer. */
export type DesignMode = 'interactive' | 'automatic'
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
  /** Applies to design discussion nodes. Omission selects interactive design. */
  designMode?: DesignMode | undefined
  /** Imports default to registration. Manual creation defaults to queueing according to board policy. */
  registerOnly?: boolean | undefined
  /** Pin an enabled published workflow. Omission selects the profile default. */
  workflow?: WorkflowReference | undefined
}
/** Editable proposal produced during a requirements discussion. */
export interface IntakeFields {
  title: string
  description: string
  tasks: Criterion[]
}
/** Latest proposal and its revision for a discussion Session. */
export interface IntakeDraft extends IntakeFields {
  sessionId: SessionId
  revision: number
  /** Owner edits are retained when the Agent suggests additions. */
  edited?: true | undefined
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
  /** Original discussion Session, when the owner created this requirement from a draft. */
  intakeSessionId?: SessionId | undefined
  /** Primary checkout for every invocation, or null until one is selected. */
  repo: RepositoryId | null
  /** Additional checkouts held during analysis. Absent when none are associated. */
  relatedRepos?: RepositoryId[]
  /** Explicit requests linked by the profile owner for optional read-only checks. */
  changeRequests?: { repo: RepositoryId; url: string }[] | undefined
  /** Dispatch priority; absent records have normal priority. */
  priority?: Priority
  /** Whether to skip automatic starts and advancement. Absent is false. */
  autoExcluded?: boolean
  /** Version and execution history fixed when the requirement is registered. */
  workflow?: WorkflowInstance | undefined
  /** Registration without execution. Explicit start releases the hold. */
  registered?: true | undefined
  /** Host projection lists each unresolved visit and its own wait condition. */
  branches?: { nodeId: string; visit: number; stage: Stage; waiting: WaitingReason }[] | undefined
  /** Derived on the Host for board readers only. */
  waiting?: WaitingReason | undefined
  /** A rolled-back node awaits an explicit invocation. */
  manualResume?: true
  /** Older requirements without a design mode retain the published node's start policy. */
  flow?: PipelineDefaults & { designMode?: DesignMode | undefined }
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
  /** Model route and effective permissions pinned at reservation, including across retries. */
  execution?: ExecutionProfile | undefined
  /** Exact node of the pinned workflow. Absent for pre-versioning invocations. */
  nodeId?: string | undefined
  /** Large bodies omitted from a board summary can be read with the run detail command. */
  compact?: true | undefined
  /** Read-only Git and Forge observations at settlement or owner refresh. */
  delivery?: DeliveryEvidence[] | undefined
  requiredEvidence?: EvidenceKind[] | undefined
  /** Ordered upstream versions read by this invocation, including any returned report. */
  inputs?: { runId: RunId; nodeId: string; revision?: RevisionId | undefined }[] | undefined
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
/** Stored milestone from profiles written before version 3. */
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
/** Legacy settings diagram decoded only during migration. */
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
  version: 1 | 2 | 3
  revision: number
  events?: PipelineEvent[] | undefined
  /** Aggregate information computed for the lightweight board stream. */
  statistics?: PipelineStatistics | undefined
  workflows?: WorkflowTemplate[] | undefined
  defaultWorkflow?: WorkflowReference | undefined
  migration?: { at: number; backup: string } | undefined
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
  roleProfiles?: RoleProfile[] | undefined
  /** Unconverted discussions with saved drafts. */
  intakeDrafts?: IntakeDraft[] | undefined
  requirements: Requirement[]
  repositories: Repository[]
  runs: Run[]
  /** Closed Session identities retained when the owner deletes their requirements. */
  closedSessions?: string[]
  roles: Record<ActiveStage, Role>
  templates: Template[]
}

/** Profile-scoped identity of a workflow template. */
export type WorkflowId = Branded<'PipelineWorkflowId'>
/** A published version pinned for an entire requirement. */
export interface WorkflowReference { template: WorkflowId; version: number }
/** Declarative predicates evaluated against the requirement at the route. */
export type RouteCondition = 'has-repository' | 'has-related' | 'has-criteria' | 'high-priority'
/** Delivery checks the Host must verify in addition to the submitted verdict. */
export type EvidenceKind = 'tests' | 'commit' | 'pull-request' | 'checks'
/** Editor and execution fields for one bounded workflow node. */
export interface WorkflowNode {
  id: string
  name: string
  kind: 'start' | 'end' | 'agent' | 'discussion' | 'human' | 'condition' | 'split' | 'join'
  stage?: ActiveStage | undefined
  role?: string | undefined
  /** Explicit choices pin one version per trigger. Omitted triggers use the role default at invocation. */
  promptBindings?: Partial<Record<Trigger, Binding>> | undefined
  model?: PipelineModel | undefined
  deniedTools?: string[] | undefined
  workspace?: 'none' | 'primary' | 'all' | 'related' | undefined
  relatedIndex?: number | undefined
  automatic?: boolean | undefined
  approval?: 'manual' | 'automatic' | undefined
  autoRework?: boolean | undefined
  reworkLimit?: number | undefined
  evidence?: EvidenceKind[] | undefined
  /** Filenames use the node ID by default. Explicit archive identities preserve shared or renamed outputs. */
  documents?: (string | WorkflowDocument)[] | undefined
  /** Single optional invocation after reaching the terminal node. */
  completionRole?: ActiveStage | undefined
  /** Manual placement on the version's canvas. Omit to use the graph layout. */
  position?: { x: number; y: number } | undefined
  condition?: RouteCondition | undefined
  /** The matching join for a split or the matching split for a join. */
  pair?: string | undefined
}
/** Edges are local to a version. Only explicit return edges may revisit work. */
export interface WorkflowRoute { source: string; target: string; port: 'pass' | 'return' | 'yes' | 'no' | 'branch' }
/** Serializable execution graph. Code delivery always includes audit and acceptance. */
export interface WorkflowDefinition { purpose: 'code' | 'research'; nodes: WorkflowNode[]; routes: WorkflowRoute[] }
/** Frozen execution graph. */
export interface WorkflowVersion { version: number; publishedAt: number; definition: WorkflowDefinition }
/** Owner-editable draft and immutable published history. */
export interface WorkflowTemplate {
  id: WorkflowId
  name: string
  disabled: boolean
  versions: WorkflowVersion[]
  draft?: WorkflowDefinition | undefined
  revision: number
}
/** One live or completed workflow step. Parents record actual dependencies across joins. */
export interface NodeInstance {
  nodeId: string
  visit: number
  status: 'active' | 'approved' | 'returned' | 'invalidated' | 'historical'
  parents: number[]
  /** Only this reopened branch waits for a manual start. */
  held?: true | undefined
  feedback?: string | undefined
  path: { group: number; branch: number }[]
  actor?: 'automatic' | 'owner' | undefined
  reason?: string | undefined
  at?: number | undefined
  runId?: RunId | undefined
}
/** One split activation, with the branch arrivals required by its paired join. */
export interface BranchInstance {
  id: number
  split: string
  join: string
  expected: number
  arrivals: { branch: number; parents: number[] }[]
  closed: boolean
}
/** Durable workflow cursor and dependency history for one requirement. */
export interface WorkflowInstance extends WorkflowReference {
  nodes: NodeInstance[]
  groups: BranchInstance[]
  reworks: { nodeId: string; count: number }[]
  lastVisit: number
}
/** First invalid node or routing invariant found in an editor draft. */
export interface WorkflowIssue {
  reason: 'position' | 'identity' | 'endpoints' | 'binding' | 'workspace' | 'document' | 'routing' | 'cycle' | 'unreachable' | 'pair' | 'delivery' | 'rework'
  nodeId: string
}
/** Safe simulation inputs with no Agent, file or Git operations. */
export interface SimulationInput {
  repository: boolean
  related: boolean
  criteria: boolean
  priority: Priority
  fail: string[]
}
/** Ordered activation trace and whether simulation reached the configured end. */
export interface SimulationResult { steps: string[]; completed: boolean; issue?: WorkflowIssue | undefined }
/** Requested template revision, with optimistic concurrency on the editor draft. */
export interface WorkflowEdit {
  template: WorkflowId | null
  name: string
  revision: number
  definition: WorkflowDefinition
  publish: boolean
}
/** Explicit mapping of the active node to a compatible published workflow. */
export interface WorkflowMigration {
  id: RequirementId
  visit: number
  target: WorkflowReference
  nodeId: string
  reason: string
}

/** Exact DSH model route. No tokens or provider credentials are stored. */
export interface PipelineModel { provider: string; model: string; reasoningEffort?: string | undefined }
/** Catalog entry with supported reasoning choices. */
export interface PipelineModelOption { provider: string; model: string; name: string; efforts: { id: string; name: string }[] }
/** Discovery errors are separate from an empty provider catalog. */
export interface PipelineModelCatalog { current: PipelineModel; options: PipelineModelOption[]; unavailable: string[] }
/** Owner-defined role with a single stage family and versioned prompts. */
export interface RoleProfile extends Role {
  id: string
  name: string
  stage: ActiveStage
  /** Additional templates available to nodes, distinct from each trigger's default in calls. */
  alternatives?: Partial<Record<Trigger, Binding[]>> | undefined
  model?: PipelineModel | undefined
  deniedTools: string[]
  revision: number
}
/** Exact Agent configuration captured before the invocation becomes visible. */
export interface ExecutionProfile {
  model: PipelineModel
  preset: string
  role: string
  deniedTools: string[]
  source: 'node' | 'role' | 'host'
}

/** One version in the complete per-node archive history. */
export interface DocumentVersion extends DocumentRevision { runId: RunId; fileName: string; visit: number }
/** A read-only change request observation, including the exact head tested. */
export interface ForgeEvidence {
  url: string
  state: 'open' | 'merged' | 'closed' | 'unavailable'
  draft: boolean
  head: string
  checks: 'none' | 'pending' | 'success' | 'failure' | 'incomplete'
  jobs: { name: string; state: string }[]
}
/** Recorded checkout after execution and the current change request for that head. */
export interface DeliveryEvidence {
  repo: RepositoryId
  at: number
  before: string | null
  after: string | null
  branch: string
  files: string[]
  changes: string[]
  truncated: boolean
  stale: boolean
  forge?: ForgeEvidence | undefined
}

/** Committed operation, optionally bound to a specific requirement and run. */
export interface PipelineEvent {
  revision: number
  at: number
  actor: 'owner' | 'host' | 'automatic'
  operation: string
  item?: RequirementId | undefined
  visit?: number | undefined
  runId?: RunId | undefined
  reason?: string | undefined
  result?: string | undefined
}
/** Profile counts computed from reservations, outcomes and approval decisions. */
export interface PipelineStatistics {
  active: number
  pending: number
  blocked: number
  failed: number
  returned: number
  waived: number
  completed: number
  totalRuns: number
  averageMs: number
}
/** Newest first with a stable exclusive cursor. */
export interface PipelineHistory { events: PipelineEvent[]; next: number | null }
/** A page of complete invocation results in descending reservation order. */
export interface InvocationHistory { runs: Run[]; next: RunId | null }
