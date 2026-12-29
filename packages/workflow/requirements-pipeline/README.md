---
description: "Manage requirements, Git checkouts, versioned role prompts, and agent invocations in one Web profile."
kind: package-bundle
---

# @deepseek-ai/dsh-requirements-pipeline

English | [中文](README.zh.md)

## Summary

Requirements pipeline is an opt-in Web plugin for managing requirements, Git checkouts, versioned role prompts, and agent invocations in one profile.

## Table of Contents

- [Enable the plugin](#enable-the-plugin)
- [Use the pipeline](#use-the-pipeline)
- [Dev Note](#dev-note)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="enable-the-plugin"></a>
## Enable the plugin

Install the local archive into the Web profile of DSH `0.4.0-rc.1`.

```sh
dsh plugin --profile web add /absolute/path/to/deepseek-ai-dsh-requirements-pipeline-0.4.0-rc.1.tgz
```

Start or restart the Web profile and open **Requirements pipeline** from the sidebar. Role invocation uses the model and agent preset configured in that profile.

To migrate an existing installation, run the same command for the original profile with its original Harness home. The plugin reads the existing `storages/requirements_pipeline.json` and accepts patches for the `requirements-pipeline` row. To uninstall, run `dsh plugin --profile web remove @deepseek-ai/dsh-requirements-pipeline`. Reinstalling into the same Harness home restores access to saved requirements and workflow settings.

To build the archive from the plugin source checkout, run `pnpm run build:artifacts`, then `pnpm --filter @deepseek-ai/dsh-requirements-pipeline pack`. The archive contains the compiled Host and Web Client, generated Remote artifacts, locale metadata, icon, and Cordis patch.

<a id="use-the-pipeline"></a>
## Use the pipeline

In **Workflows**, open a published version or clone a template. Drag an output to another node or select a destination under **Routes**. The canvas, node properties and simulation share the same draft. Choose **Save draft** to keep work in progress, **Publish version** to make it available for new requirements and **Make default** to preselect that version. Publishing leaves existing requirements on their pinned versions.

A condition selects one route from repository, criterion or priority facts. The simulation uses the same routing rules as the Host. Publication rejects unreachable nodes, cycles on forward routes, unmatched splits and code delivery paths that skip audit or acceptance. An explicit failure can return automatically when configured, twice by default. Unknown evidence and exhausted retries require owner review. A human approval records the owner's assessment without starting an Agent. Each parallel branch sees only its own upstream versions. Finish or roll back open branches before editing shared criteria. A join opens once all activated branches pass. A retry or rollback of one input preserves unaffected siblings, and the next review sees the replacement input. Use **Migrate workflow** in requirement details to map an idle visit to a compatible published node and pause it for manual resumption.

1. In **Repositories**, select **Add local repository**, then choose a Host directory with **Browse…** or enter its absolute path. Scan the directory and select the checkouts to register. If Git refuses a candidate marked by `.git`, the scan continues into its subdirectories. Inspect a checkout before updating or switching branches. **Batch update** checks selected checkouts and lists blockers before confirmation. Results appear below the repository table. Updates allow only fast-forwards; branch switching uses existing local branches.
2. In **Board**, search, filter by stage, or switch between board and list views. Scroll horizontally at the bottom of the board to reach more stages. Create a requirement with a priority and zero or more registered checkouts. The creation form and import preview use the same profile defaults. Imports register valid rows without starting work unless you select queueing. Duplicate titles are skipped. The board explains why work is waiting. The form previews the Host workspace. A single selected repository uses its root. Technical analysis and design with multiple repositories use a managed directory under `$DSH_HOME/sessions/.requirements-pipeline/workspaces`, with a link to each selected checkout. The form accepts an optional directory name for initial analysis. In Desktop and Web, pipeline Sessions appear under their working directory in the Workspace sidebar. Open a historical Session from the pipeline to group it under its recorded directory. In design or acceptance, use the chat icon at the lower right of the requirement card to open the active discussion or start a fresh one. The card’s **Current node conversations** action lists closed runs for that node. In the DSH conversation, use its header to see requirement progress, open the right-side Markdown preview, or end the discussion. Edit or generate a draft in the preview, then confirm the archive to close the conversation and advance. Ending a discussion leaves the stage unchanged. When you add a checkout to a repository-free discussion, open a new conversation to review and optionally reuse the earlier drafts. Each reply reserves the selected working trees through child Agent completion. An idle discussion releases them and checks the branch and commit again before the next reply. Design finalization and downstream execution require a primary checkout and at least one acceptance criterion. To delete a requirement, select the trash icon in the upper-right corner of its details and confirm **Delete requirement**. The board removes the requirement and its pipeline run records. Associated conversations and Git checkouts remain available. A requirement with an active run or workspace preparation cannot be deleted until that work finishes.
3. In **Workflows**, select a node and set **Allow automatic start**. The standard template enables analysis, development, rework and audit by default. Select **Role after completion** on the end node for an optional final invocation. Publish the changes and select the version when creating requirements. **Settings** controls concurrency and creation preferences. Its technical analysis and automatic audit switches apply to Standard delivery v1. Every automatic start, including initial analysis, requires the board switch or a scheduled start. A profile pause holds all automatic starts. Different checkouts can run concurrently within role limits. Starting a role and accepting its work are separate decisions. Design, audit and acceptance require owner review by default. Read the full reports, check each criterion, then approve, request information or return the work. Exceptions require a reason. Use the switch at the top right of an automation card to stop that stage, or **Disable all** in the board toolbar to stop all stages. Active invocations finish and scheduled rules remain in effect. Use card actions or multi-select to exclude individual requirements from automation.
4. On **Board**, open **Schedule** for all stages or use a column’s clock to filter by that stage. Schedule a daily or one-time start, drain or run window for a stage. A window ends on the next local day when its end time is earlier than its start. Overlapping windows stay active until the final end. A drain wins simultaneous actions. The Host uses the time zone shown in the rule and runs it even when the page is closed. Draining stops new automatic work for the stage without cancelling active runs or blocking manual runs. After a restart, the Host recovers active windows before dispatch, marks missed one-time actions and resumes recurring actions at the next occurrence. A nonexistent local endpoint skips that daily window. A repeated time uses its first occurrence.
5. In **Roles**, bind versioned prompts to a stage or an owner-defined execution role. Load the Host model catalog to choose a model and reasoning effort. A node overrides its role, which overrides the Host. Additional denied tools narrow permissions for the Agent and its children. Each claim pins the actual selection and preset, and retries reuse them. An unavailable selection fails visibly. **Run with current settings** uses the latest configuration after a failure. Retry preserves the original inputs and refuses changed revisions. The [factory role prompts](src/starter-role-prompts.ts) specify how each role gathers evidence, handles uncertainty, and reports results for the next stage. They seed `v1` when the pipeline has no saved state. On startup, the pipeline appends the current factory prompt to an unchanged factory history when the original trigger still uses its latest version. The upgrade retains the original prompt and preserves custom versions and bindings. **Dashboard** summarizes execution and approvals. Expand activity to see the actor, time, operation and reason. Load earlier invocations for the complete result, selected model and conversation. Retrying uses the original prompt version and input. Each retry starts a new Session.
6. In **Workflows**, use **Archive filename** or **Add document** on an execution node. Enter one Markdown filename per output. **Reset filename** restores the single output’s default name. The Host fixes the filenames when it reserves a run. Open a requirement to view its original text and criteria. Right-click the board card or open its actions menu to open a conversation, run or advance a stage, or block or return the requirement. Stage history shows each stage entered and the recorded actor. Successful terminal reports are available immediately. Editing adds a version and invalidates the previous review. Each document tab reads the Markdown file for the node. Use **Edit** to change the file and **Preview** to check the draft before saving. If a historical run has no file, the tab shows that it is missing and lets you add the content. Files are kept under `$DSH_HOME/data/requirements-pipeline/documents`. Use **Revision history** to read, compare and download earlier Markdown. Editing preserves the original and invalidates dependent review tokens.

A node can require test command evidence, a new commit, a PR or MR, or successful checks. The Host records checkout commits, changed files and working tree status. Test output is reported by the Agent. Link an HTTPS change request in requirement details to let the installed Forge provider read its status. The provider receives the linked request identity when the node settles, when you refresh evidence and before approval. Only requests matching the checkout’s origin repository and clean head commit qualify. The optional read timeout defaults to 30 seconds (`forgeTimeoutMs`). Creating, merging and rerunning checks remain owner actions outside the pipeline.

7. Open **Roll back to previous stage** in the requirement card menu. Rollback stops active work and leaves history and archived files available. The previous stage waits for manual execution. The initial stage has no rollback target. If the current visit recorded repository commits, **Create Git recovery branches** creates local branches at those commits. Switch to one explicitly from **Repositories** after reviewing the checkout. Recovery branches preserve the original branch and working files. Legacy archives with only a recorded filename can be filled in from their document tab, or regenerated by rolling back and running the stage again.

## Dev Note

The Host owns workflow decisions and commits to profile storage. Four published starters cover the standard flow, quick fixes, parallel repository work and research. Each requirement pins one immutable version. Publishing a new version or disabling a template preserves every existing reference. The Host backs up the original profile in `requirements_pipeline_v1_backup` or `requirements_pipeline_v2_backup` before upgrading `requirements_pipeline` to storage version 3. These local backups remain in the profile’s storage directory until you remove them. Requirements from version 1 wait for manual resumption. Version 2 retains its existing workflow references and queue controls. See the [upgrade guide](../../../docs/upgrade-guide/v0.4.0-rc.1/requirements-pipeline/guide.md). The Web Client subscribes to committed revisions through the generated Remote API. If the connection drops, the Client keeps the last board read-only and reopens its subscription when the Gateway reconnects. A fresh snapshot resumes editing without discarding local workflow drafts. The Client never resubmits commands on reconnection. A Host refusal requires an explicit retry. See the [requirements pipeline API](../../../docs/subsystems/requirements-pipeline.md) and [Client resources](../../../docs/subsystems/client-resources.md) for subscription lifetimes.

## Model Experience

### Role invocation

#### What the model sees

Initial technical analysis runs in the prepared workspace and includes its path, repository list, and selected primary repository in the Session prompt. Design discussions use the selected repository workspace or the profile's default workspace when no repository is selected. Design and technical analysis can read all selected repositories. Development and later stages use the primary checkout. Invocations use the pinned model and Agent preset. The Session receives the bound prompt, execution instructions, the requirement, and saved file excerpts in `archivedDocuments`. A standalone finalization call may also receive recent discussion from the same visit in `currentNodeDiscussion`. The discussion’s **Generate draft** action asks the current Agent to save an editable document with `save_pipeline_draft`. The owner’s confirmation publishes those exact saved drafts. A terminal role writes each archive with `save_pipeline_document` and calls `submit_pipeline_result` with a verdict, criterion evidence and test observations. Missing or contradictory evidence prevents automatic advancement.

#### Token effect

The selected prompt and requirement context contribute input tokens on each invocation. By default the request includes excerpts from up to twelve upstream archives at up to 4,000 characters each. Set `excerptFiles` and `excerptCharacters` to adjust the preview budget. The input lists every pinned document and flags truncated previews. The Agent can call `read_pipeline_document` for the complete text, which adds the returned content to the Session.

#### KV Cache effect

Each invocation sends a model request. Each retry starts a fresh Session with the original binding and input. Prompt or requirement changes can alter its input prefix. The plugin does not manage provider cache reuse between invocations.

## Known Limitations and Deferred Work

- Records belong to one profile. The Host does not support force-stop, saved lane ordering, hiding or withdrawing requirements, image attachments or worktree isolation. An import commits valid rows together. Other batch commands can partially succeed. Repository operation history covers the open view only.
- Existing discussion records from before this release become read-only history. Start a fresh discussion from the card. A Host restart marks unfinished invocations as interrupted and preserves unclaimed analysis. An ongoing discussion whose first reply had finished can be restored when opened. A failed preparation remains visible in the requirement and invocation history. The Chat Session becomes available after workspace preparation succeeds.
