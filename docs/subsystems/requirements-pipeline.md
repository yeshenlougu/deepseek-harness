# Requirements pipeline

English | [中文](requirements-pipeline.zh.md)

The [requirements pipeline plugin](../../packages/experimental/requirements-pipeline/README.md) exposes `ctx.requirementsPipeline` to the Web profile owner. Use `snapshot()` for a point-in-time read and `follow()` for the initial snapshot followed by committed revisions. Abort the subscription when the consumer is disposed.

## Records and identifiers

`PipelineState` contains the profile's requirements, registered checkouts, invocation history, role bindings, and templates at one revision. `RequirementId`, `RepositoryId`, and `RunId` identify a requirement, a registered checkout, and an invocation respectively. `RepositoryStatus` describes the current checkout, its working tree changes, and divergence from its locally known upstream.

## Milestones and triggers

`ActiveStage` identifies any stage with an executable role, including rework. `AutomaticMilestone` restricts automatic execution to analysis, development, audit, and rework. A `Trigger` selects the role's run, chat, or finalize operation. Each `Binding` pins that operation to a specific template version.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxrequirementspipeline--requirementspipeline"></a>

### `ctx.requirementsPipeline` — `RequirementsPipeline`

Persists workflow mutations before publishing state or dispatching agent work.

```ts cordis-catalog
/** Read the profile's committed pipeline records.
 * @returns The current snapshot.
 */
@Remote async snapshot(): Promise<PipelineState>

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

/** Confirm the current stage and advance the requirement.
 * @param id - Requirement to advance.
 */
@Remote async confirm(id: RequirementId): Promise<void>

/** Return a requirement from audit or acceptance to development rework.
 * @param id - Requirement to return.
 * @param reason - Changes required before the next audit.
 */
@Remote async sendBack(id: RequirementId, reason: string): Promise<void>

/** Create a role function, or append a version to it.
 * @param template - Role-function identifier.
 * @param prompt - New prompt text.
 */
@Remote async saveTemplate(template: string, prompt: string): Promise<void>

/** Set automatic execution and advancement for one requirement milestone.
 * @param id - Requirement to update.
 * @param stage - Milestone to configure, including future visits.
 * @param enabled - Whether to start an unattempted milestone and advance after a successful run.
 */
@Remote async setMilestoneAutomation(id: RequirementId, stage: AutomaticMilestone, enabled: boolean): Promise<void>

/** Bind a role trigger to a prompt version.
 * @param stage - Stage whose role is configured.
 * @param trigger - Trigger to configure.
 * @param binding - Existing role-function version.
 */
@Remote async bindRole(stage: ActiveStage, trigger: Trigger, binding: Binding): Promise<void>

/** Start an invocation, or retry one using its original prompt version and input.
 * @param id - Requirement to run.
 * @param trigger - Stage trigger to invoke.
 * @param input - Additional input.
 * @param retryOf - Previous unsuccessful invocation, or null for a new run.
 */
@Remote async invoke(id: RequirementId, trigger: Trigger, input: string, retryOf: RunId | null): Promise<void>
```

Source: [`packages/experimental/requirements-pipeline/src/index.ts`](../../packages/experimental/requirements-pipeline/src/index.ts)
<!-- END GENERATED cordis-surface -->
