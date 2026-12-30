# 需求管道

[English](requirements-pipeline.md) | 中文

[需求管道插件](../../packages/workflow/requirements-pipeline/README.zh.md)为 Web 配置所有者提供 `ctx.requirementsPipeline`。使用 `snapshot()` 读取某一时点的状态，使用 `follow()` 获取初始快照及后续已提交的修订。使用方销毁时应取消订阅。Web 看板通过 `followBoard()` 订阅精简摘要，通过 `runDetail()`、`history()` 和 `activity()` 读取完整记录和分页历史。

## 记录与标识符

`PipelineState` 包含配置在同一修订中的需求、已注册的检出目录、调用历史、角色绑定与模板。`RequirementId`、`RepositoryId` 和 `RunId` 分别标识需求、已注册的检出目录及调用。`RepositoryStatus` 描述当前检出状态、工作树变更及相对本地已知上游的领先和落后情况。

用户可以先在讨论中保存 `IntakeDraft` 草稿。`IntakeFields` 包含标题、说明及各子任务的验收标准。编辑或确认草稿时，使用会话 ID 和修订号定位草稿。确认后，新建的需求会关联原讨论。

## 工作流与里程碑

每个 `WorkflowTemplate` 包含可选的草稿与已发布的版本。`WorkflowDefinition` 定义节点与连线。画布、`simulateWorkflow` 预览和 `saveWorkflow` 发布校验共用同一份定义。节点的可选字段 `position` 只影响布局。多个阶段共用的输出可携带明确的归档标识和名称。终点的可选字段 `completionRole` 指定完成后调用的角色，执行时不进入新阶段。

需求固定到一个 `WorkflowReference`，活动节点决定看板阶段、角色调用、文档、自动启动和审批策略。看板开关、暂停、排空和单条排除仍控制任务领取。修改默认版本只影响后续新建的需求。显式迁移会映射空闲节点并暂停该需求。

`ActiveStage` 标识定义角色的阶段。`AutomaticMilestone` 包含所有实际阶段，包括已完成。`Trigger` 选择角色的执行、讨论或定稿操作。每项 `Binding` 指定模板和版本。`RoleProfile.calls` 保存默认绑定，`RoleProfile.alternatives` 按操作列出其他绑定。节点可通过 `WorkflowNode.promptBindings` 为每项操作选定一个绑定，包括默认绑定。发布时检查绑定是否属于该角色及操作、是否为最新版，并固定所选版本。未指定的操作在宿主预留运行时使用角色默认值。重试沿用原运行的绑定。

`RollbackPlan` 提供上一阶段、当前轮次、活动状态及可创建 Git 恢复分支的提交检查点。回滚会创建新轮次，保留旧会话和定档。Git 恢复分支独立创建，当前检出保持原样。

`ReviewRequest` 指定运行、访问序号与复核标识。宿主拒绝过期的决定，并记录操作者、时间、原因和复核时的文档版本。Agent 正常结束时，业务结论仍可能为未通过或未核实。

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.zh.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxrequirementspipeline--requirementspipeline"></a>

### `ctx.requirementsPipeline` — `RequirementsPipeline`

Persists workflow mutations before publishing state or dispatching agent work.

```ts cordis-catalog
/** Read the profile's committed pipeline records.
 * @returns The current snapshot.
 */
@Remote async snapshot(): Promise<PipelineState>

/** Read the board with Host-computed scheduling explanations.
 * @returns A point-in-time view for the current owner.
 */
@Remote async board(): Promise<PipelineState>

/** Read complete operation history in bounded pages.
 * @param id - Requirement ID, or null for all operations.
 * @param before - Continuation from the previous page, or null.
 * @param limit - Page size from one through one hundred.
 * @returns Activity in reverse commit order.
 */
@Remote async activity(id: RequirementId | null, before: number | null, limit: number): Promise<PipelineHistory>

/** Read complete invocation results outside the board stream.
 * @param id - Requirement ID, or null for every requirement.
 * @param before - Last invocation of the previous page, or null.
 * @param limit - Page size from one through fifty.
 * @returns Newest runs first with their complete evidence and decisions.
 */
@Remote async history(id: RequirementId | null, before: RunId | null, limit: number): Promise<InvocationHistory>

/** Read one complete invocation including its exact reviewed inputs and evidence.
 * @param id - Run selected in the board or conversation.
 * @returns Detached invocation details.
 */
@Remote async runDetail(id: RunId): Promise<Run>

/** Follow the compact board, omitting settled result bodies and event history.
 * @param signal - Subscription cancellation.
 * @returns Lightweight board revisions.
 */
@Remote({ mode: 'stream' }) async *followBoard(signal: AbortSignal): AsyncIterable<PipelineState>

/** Follow committed changes to the owner's pipeline.
 * @param signal - Subscription cancellation.
 * @returns Initial snapshot followed by committed revisions.
 */
@Remote({ mode: 'stream' }) async *follow(signal: AbortSignal): AsyncIterable<PipelineState>

/** Discover unregistered working trees under an absolute directory.
 * @param path - Directory to scan.
 * @param signal - Scan cancellation.
 * @returns Unregistered checkout paths.
 */
@Remote async discover(path: string, signal: AbortSignal): Promise<string[]>

/** Register one working tree by its absolute path.
 * @param path - Checkout path selected by the owner.
 * @param signal - Registration cancellation.
 */
@Remote async register(path: string, signal: AbortSignal): Promise<void>

/** Inspect a registered checkout.
 * @param id - Registered repository.
 * @param signal - Inspection cancellation.
 * @returns Branch, working tree status and upstream comparison.
 */
@Remote async inspect(id: RepositoryId, signal: AbortSignal): Promise<RepositoryStatus>

/** Refresh remote-tracking refs without merging.
 * @param id - Registered repository.
 * @param signal - Fetch cancellation.
 * @returns Status after the fetch.
 */
@Remote async fetch(id: RepositoryId, signal: AbortSignal): Promise<RepositoryStatus>

/** Switch to a local branch, or update the current branch by fast-forward.
 * @param id - Registered repository.
 * @param branch - Local branch name, or null for a fast-forward update.
 * @param signal - Checkout operation cancellation.
 * @returns Status after the operation.
 */
@Remote async change(id: RepositoryId, branch: string | null, signal: AbortSignal): Promise<RepositoryStatus>

/** Start a requirement in technical analysis.
 * @param title - Requirement title.
 * @param description - Requirement description.
 * @param repo - Primary checkout.
 */
@Remote async create(title: string, description: string, repo: RepositoryId): Promise<void>

/** Save a requirement and its initial acceptance criteria together in technical analysis.
 * @param title - Requirement title.
 * @param description - Requirement description; blank text is saved as an empty description.
 * @param repo - Primary checkout.
 * @param tasks - Up to 50 subtasks with acceptance criteria. An empty list prevents invocation until a criterion is added.
 * @returns The committed requirement ID.
 * @throws If any input is invalid, no requirement is committed.
 */
@Remote async createPrepared(title: string, description: string, repo: RepositoryId, tasks: Criterion[]): Promise<RequirementId>

/** Save a requirement, its repository associations, and initial acceptance criteria together.
 * @param title - Requirement title.
 * @param description - Requirement description; blank text is saved as an empty description.
 * @param repo - Primary checkout, or null to leave the requirement unable to run.
 * @param relatedRepos - Distinct registered checkouts for reference only. They require a primary checkout and must exclude it.
 * @param tasks - Up to 50 subtasks with acceptance criteria. At least one is required before invocation.
 * @returns The committed requirement ID.
 * @throws If any input is invalid, no requirement is committed.
 */
@Remote async createWithRepositories( title: string, description: string, repo: RepositoryId | null, relatedRepos: RepositoryId[], tasks: Criterion[], ): Promise<RequirementId>

/** Create a milestone with its repository associations, criteria, and dispatch priority in one revision.
 * @param title - Milestone title.
 * @param description - Milestone description. Blank text becomes empty.
 * @param repo - Primary checkout, or null until one is selected.
 * @param relatedRepos - Distinct registered checkouts for reference only, excluding the primary.
 * @param tasks - Up to 50 subtasks with acceptance criteria. At least one is required before invocation.
 * @param priority - Relative dispatch priority when an automatic stage chooses its next run.
 * @returns The committed milestone ID.
 * @throws If any input is invalid, no milestone is committed.
 */
@Remote async createMilestone( title: string, description: string, repo: RepositoryId | null, relatedRepos: RepositoryId[], tasks: Criterion[], priority: Priority, ): Promise<RequirementId>

/** Remove the requirement and its pipeline run records in one commit, preserving Sessions, repositories and analysis directories.
 * @param id - Requirement to remove, including a queued or completed requirement.
 * @throws Refuses a missing requirement or one with active preparation or execution without committing a revision.
 */
@Remote async removeRequirement(id: RequirementId): Promise<void>

/** Preview the workspace for a repository selection without reserving it.
 * @param repo - Primary checkout, or null to preview the default workspace.
 * @param relatedRepos - Distinct registered checkouts excluding the primary.
 * @param directoryName - Optional managed directory segment. A preview without a name returns the root and links.
 * @param editing - Requirement whose existing reservation should be ignored. Omit for a new requirement.
 * @param signal - Preview cancellation.
 * @returns The resolved selection and managed links, if any.
 */
@Remote async previewAnalysis( repo: RepositoryId | null, relatedRepos: RepositoryId[], directoryName?: string, editing?: RequirementId, signal?: AbortSignal, ): Promise<AnalysisWorkspacePreview>

/** Save the owner's edits without creating a requirement.
 * @param id - Discussion Session that produced the draft.
 * @param expected - Revision opened by the editor.
 * @param fields - Full edited draft, including any incomplete fields.
 */
@Remote async saveIntakeDraft(id: SessionId, expected: number, fields: IntakeFields): Promise<void>

/** Register the reviewed draft and retain a link to its source discussion.
 * @param id - Discussion Session whose proposal the owner read.
 * @param expected - Revision opened by the owner.
 * @param request - Reviewed fields, workflow and explicit start choice.
 * @param signal - Cancellation before committing the requirement.
 * @returns The requirement ID, including on a repeat confirmation.
 */
@Remote async confirmIntake( id: SessionId, expected: number, request: CreateWithAnalysisRequest, signal: AbortSignal, ): Promise<RequirementId>

/** Save a requirement and its queued technical analysis in one revision.
 * @param request - Requirement, repository and design choices. The profile defaults determine whether to reserve an analysis workspace.
 * @param signal - Request cancellation before the requirement is committed.
 * @returns ID of the committed requirement.
 */
@Remote async createWithAnalysis(request: CreateWithAnalysisRequest, signal: AbortSignal): Promise<RequirementId>

/** Validate batch rows, including duplicate titles and workspace choices, without dispatching.
 * @param requests - Candidate rows. Omission of registerOnly holds a batch row for explicit start.
 * @returns Per-row results and the revision used for validation.
 */
@Remote async previewCreation(requests: CreateWithAnalysisRequest[]): Promise<CreationPreview>

/** Commit valid rows together after rechecking the preview revision.
 * @param requests - Rows shown in the preview.
 * @param revision - Revision returned by previewCreation.
 * @returns Created IDs and individual reasons for skipped rows.
 */
@Remote async importRequirements(requests: CreateWithAnalysisRequest[], revision: number): Promise<CreationRow[]>

/** Pause or resume all automatic reservations. Manual actions and current work remain available.
 * @param paused - Whether to hold automatic work, including scheduled stages.
 */
@Remote async pauseAutomation(paused: boolean): Promise<void>

/** Release a registered requirement to the normal board policy.
 * @param id - Requirement held after import.
 */
@Remote async startRegistered(id: RequirementId): Promise<void>

/** List the current Host's advertised model and reasoning options.
 * @param signal - Cancel catalog discovery.
 * @returns Model routes, reasoning efforts and unavailable provider IDs.
 */
@Remote async modelCatalog(signal: AbortSignal): Promise<PipelineModelCatalog>

/** Save a named role and its prompt bindings, model override and additional tool restrictions.
 * @param profile - Complete profile at its current revision, or revision zero for a new role.
 */
@Remote async saveRole(profile: RoleProfile): Promise<void>

/** Save an editable draft or publish a validated immutable workflow version.
 * @param edit - Draft and the last observed template revision, or null ID to create a template.
 * @returns The template identity.
 */
@Remote async saveWorkflow(edit: WorkflowEdit): Promise<WorkflowId>

/** Disable a template for new requirements while retaining all published versions.
 * @param id - Template to update.
 * @param disabled - Whether to remove it from new requirements.
 */
@Remote async disableWorkflow(id: WorkflowId, disabled: boolean): Promise<void>

/** Select the published workflow pinned by subsequent creations and imports.
 * @param reference - Enabled template and version.
 */
@Remote async setDefaultWorkflow(reference: WorkflowReference): Promise<void>

/** Simulate a workflow without creating Agents or reserving repositories.
 * @param definition - Serializable editor draft.
 * @param input - Routing inputs and negative outcomes.
 * @returns Ordered node activations or a validation issue.
 */
@Remote async simulateWorkflow(definition: WorkflowDefinition, input: SimulationInput): Promise<SimulationResult>

/** Map an idle requirement to a compatible published node and hold for manual resumption.
 * @param request - Source visit, destination and owner explanation.
 */
@Remote async migrateWorkflow(request: WorkflowMigration): Promise<void>

/** Save defaults for newly created requirements.
 * @param defaults - Default analysis and audit choices.
 */
@Remote async setDefaults(defaults: PipelineDefaults): Promise<void>

/** Save scheduler limits without interrupting work already reserved.
 * @param concurrency - Global and stage limits.
 */
@Remote async setConcurrency(concurrency: PipelineConcurrency): Promise<void>

/** Save a daily rule or a one-time action on an automatic stage for the profile owner.
 * @param request - Action, frequency and time in an explicit named time zone. One-time actions require a future local date.
 * @throws Invalid, duplicate or out-of-range schedules are refused without a write.
 */
@Remote async addSchedule(request: PipelineScheduleRequest): Promise<void>

/** Remove a schedule for the profile owner without changing the stage's live setting.
 * @param id - A saved rule ID, including a missed one-time rule.
 * @throws An already consumed one-time rule or a removed rule is reported as missing.
 */
@Remote async removeSchedule(id: string): Promise<void>

/** Change a requirement's place in the automatic queue without interrupting active runs.
 * @param id - An unfinished requirement.
 * @param priority - Relative priority to use at the next reservation.
 */
@Remote async setPriority(id: RequirementId, priority: Priority): Promise<void>

/** Exclude a requirement from automatic starts while letting the current invocation finish.
 * @param id - An unfinished requirement.
 * @param excluded - True to start new runs manually, false to restore the stage's start policy.
 */
@Remote async setAutoExcluded(id: RequirementId, excluded: boolean): Promise<void>

/** Replace repository associations before the first claim, or bind a checkout after a repository-free analysis.
 * @param id - Unfinished requirement.
 * @param repo - Primary checkout, or null to clear the selection before a claim.
 * @param relatedRepos - Distinct registered checkouts excluding the primary.
 * @param directoryName - Directory segment for a managed workspace. Omit it to retain the previous segment if applicable.
 */
@Remote async setRepositories( id: RequirementId, repo: RepositoryId | null, relatedRepos: RepositoryId[], directoryName?: string, ): Promise<void>

/** Add a subtask and its acceptance criterion.
 * @param id - Requirement to update.
 * @param title - Subtask title.
 * @param criteria - Observable acceptance criterion.
 */
@Remote async addCriterion(id: RequirementId, title: string, criteria: string): Promise<void>

/** Block a requirement or clear its blocking reason.
 * @param id - Requirement to update.
 * @param reason - Blocking reason, or null to unblock.
 */
@Remote async block(id: RequirementId, reason: string | null): Promise<void>

/** Resolve a human approval node against the exact board revision shown to its owner.
 * @param id - Requirement under review.
 * @param visit - Specific active workflow visit.
 * @param revision - Board revision containing the reviewed criteria and document revisions.
 * @param accepted - Whether to advance along the pass route.
 * @param reason - Evidence reviewed and owner's conclusion.
 */
@Remote async decideHuman(id: RequirementId, visit: number, revision: number, accepted: boolean, reason: string): Promise<void>

/** Review the exact result and document versions displayed to the owner.
 * @param request - Current visit, report token, disposition and explanation.
 */
@Remote async review(request: ReviewRequest): Promise<void>

/** Preview the previous workflow stage and its available commit recovery points.
 * @param id - Requirement being considered for rollback.
 * @returns Previous stage, current visit and recorded Git checkpoints.
 */
@Remote async previewRollback(id: RequirementId): Promise<RollbackPlan>

/** Create local recovery branches from the checkpoints shown in the rollback preview.
 * @param id - Requirement whose current visit supplies the checkpoints.
 * @param visit - Visit captured by the preview.
 */
@Remote async prepareRollbackGit(id: RequirementId, visit: number): Promise<void>

/** Cancel current work and roll the requirement back to its previous stage.
 * @param id - Requirement to move back.
 * @param visit - Current visit shown in the rollback preview.
 * @param reason - Optional reason shown in the stage history.
 * @param target - One of the predecessor visits shown in the preview.
 */
@Remote async rollbackStage(id: RequirementId, visit: number, reason: string, target?: number): Promise<void>

/** Create a role function, or append a version to it.
 * @param template - Role-function identifier.
 * @param prompt - New prompt text.
 */
@Remote async saveTemplate(template: string, prompt: string): Promise<void>

/** Set an automatic stage for every non-excluded requirement on the board.
 * @param stage - Stage eligible for automatic execution.
 * @param enabled - Enabling resumes a drained lane.
 */
@Remote async setStageAutomatic(stage: AutomaticMilestone, enabled: boolean): Promise<void>

/** Set a stage's default prompt. Choosing an alternative moves the previous default into its place.
 * @param stage - Stage whose role is configured.
 * @param trigger - Trigger to configure.
 * @param binding - Latest version of the selected prompt.
 */
@Remote async bindRole(stage: ActiveStage, trigger: Trigger, binding: Binding): Promise<void>

/** List immutable document versions across all visits to one node.
 * @param id - Requirement that owns the document.
 * @param nodeId - Document identifier.
 * @returns Revisions ordered by invocation and then by edit.
 */
@Remote async documentHistory(id: RequirementId, nodeId: string): Promise<DocumentVersion[]>

/** Read an exact historical Markdown version and verify its recorded digest.
 * @param id - Requirement owning the archive.
 * @param runId - Historical invocation.
 * @param nodeId - Document identifier.
 * @param revision - Immutable file version.
 * @returns The verified file body.
 */
@Remote async documentRevision(id: RequirementId, runId: RunId, nodeId: string, revision: RevisionId): Promise<string>

/** Associate an owner-selected PR or MR with a registered checkout. The pipeline only reads its status.
 * @param id - Current requirement.
 * @param repo - Checkout whose commit must match the request head.
 * @param url - Credential-free change request URL or null to unlink.
 */
@Remote async linkChangeRequest(id: RequirementId, repo: RepositoryId, url: string | null): Promise<void>

/** Refresh evidence on the current invocation without running the Agent again.
 * @param id - Current requirement.
 * @param runId - Invocation with a pending decision.
 * @param signal - Cancel a slow Forge provider.
 */
@Remote async refreshEvidence(id: RequirementId, runId: RunId, signal: AbortSignal): Promise<void>

/** Read the current node's archived Markdown.
 * @param id - Requirement that owns the file.
 * @param nodeId - Workflow node whose archive is open.
 * @param runId - Run selected by the document tab.
 * @returns Markdown from the file or a saved owner edit, or null if there is no archived content.
 */
@Remote async readDocument(id: RequirementId, nodeId: string, runId: RunId): Promise<string | null>

/** Replace a node's archived Markdown if it still matches the editor's starting content.
 * @param id - Requirement that owns the file.
 * @param nodeId - Workflow node whose archive is open.
 * @param runId - Run selected by the document tab.
 * @param expected - Markdown read when editing began, or null if the file did not exist.
 * @param markdown - Replacement Markdown, including its original whitespace.
 */
@Remote async saveDocument(id: RequirementId, nodeId: string, runId: RunId, expected: string | null, markdown: string): Promise<void>

/** Group an existing pipeline Session using the directory recorded in its header.
 * @param id - Session linked to a saved invocation in this pipeline.
 * @param signal - Cancellation while looking up the Session.
 */
@Remote async groupSession(id: SessionId, signal: AbortSignal): Promise<void>

/** Open or create the current design or acceptance discussion from its requirement card.
 * @param id - Requirement currently in a discussion stage.
 * @param visit - Optional specific branch visit.
 * @returns Session identity to open in the workspace.
 */
@Remote async openDesignDiscussion(id: RequirementId, visit?: number): Promise<SessionId>

/** Read the archived Markdown that belongs to a specific Session, including past visits.
 * @param sessionId - Session that produced the archive.
 * @param nodeId - Node whose file to read.
 * @returns Markdown or null when the recorded archive has no file.
 */
@Remote async readSessionArchive(sessionId: SessionId, nodeId: string): Promise<string | null>

/** Restore an ongoing discussion's writer when its saved native conversation is opened directly.
 * @param sessionId - Open discussion to restore.
 */
@Remote async resumeDiscussion(sessionId: SessionId): Promise<void>

/** End a discussion and release its Session writer.
 * @param sessionId - Discussion to close while the requirement stays in its current stage.
 */
@Remote async endDiscussion(sessionId: SessionId): Promise<void>

/** Copy drafts from an earlier closed discussion after explicit owner confirmation.
 * @param sessionId - Empty discussion in the same node visit.
 * @param source - Earlier discussion selected in the draft preview.
 */
@Remote async adoptDiscussionDrafts(sessionId: SessionId, source: RunId): Promise<void>

/** Save an editable Markdown draft against the version the owner started editing.
 * @param sessionId - Current discussion that owns the draft.
 * @param nodeId - Configured node document to edit.
 * @param expected - Last observed Markdown, or null for a new draft.
 * @param markdown - Full replacement draft body.
 */
@Remote async saveDiscussionDraft(sessionId: SessionId, nodeId: string, expected: string | null, markdown: string): Promise<void>

/** Ask the discussion's Agent to save a complete editable draft for the selected node document.
 * @param sessionId - Idle discussion Session whose transcript guides the draft.
 * @param nodeId - Configured node document to draft.
 */
@Remote async generateDiscussionDraft(sessionId: SessionId, nodeId: string): Promise<void>

/** Confirm the saved drafts, close the conversation, and advance once.
 * @param sessionId - Current discussion to finalize.
 * @param expected - Exact drafts included in the owner's confirmation.
 * @param returnReason - Reason to follow the node's return route, or null to advance normally.
 * @param criteria - Exact ordered criteria reviewed by the owner.
 */
@Remote async finalizeDiscussion( sessionId: SessionId, expected: { nodeId: string; markdown: string }[], returnReason: string | null, criteria: Criterion[], ): Promise<void>

/** Start an invocation, or retry one using its original prompt version and input.
 * @param id - Requirement to run.
 * @param trigger - Stage trigger to invoke.
 * @param input - Additional input.
 * @param retryOf - Previous unsuccessful invocation, or null for a new run.
 * @param visit - Optional specific branch visit selected on the board.
 */
@Remote async invoke( id: RequirementId, trigger: Trigger, input: string, retryOf: RunId | null, visit?: number, ): Promise<void>
```

Types: [SessionId](core.zh.md)

Source: [`packages/workflow/requirements-pipeline/src/index.ts`](../../packages/workflow/requirements-pipeline/src/index.ts)
<!-- END GENERATED cordis-surface -->
