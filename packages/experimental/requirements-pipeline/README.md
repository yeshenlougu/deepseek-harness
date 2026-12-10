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

## Enable the plugin

In the Web sidebar, open **Plugins → More** and switch on **Requirements pipeline**. The installation includes the bundle but leaves it off by default. Only the profile owner can open the pipeline from the sidebar. It opens **Board** in the central content area with the sidebar available. Use **Exit requirements pipeline** to return to the conversation. Switching the plugin off removes the entry and page.

## Use the pipeline

1. In **Repositories**, scan a directory on the Host and select the checkouts to register. If Git refuses a candidate marked by `.git`, the scan continues into its subdirectories. Inspect a checkout before updating or switching branches. **Batch update** checks selected checkouts and lists blockers before confirmation. Updates allow only fast-forwards; branch switching uses existing local branches.
2. In **Board**, search, filter by stage, or switch between board and list views. Create a requirement with a priority and zero or more registered checkouts. With technical analysis enabled, the requirement enters the queue immediately after saving. The form previews the Host workspace. A primary checkout and at least one acceptance criterion are required for downstream stages. To delete a requirement, open its details and confirm **Delete requirement**. The board removes the requirement and its pipeline run records. Associated conversations and Git checkouts remain available. A requirement with an active run or workspace preparation cannot be deleted until that work finishes.
3. In **Settings**, set the workflow for new requirements and configure concurrency limits. The Host applies the saved workflow when each requirement is created. Use the stage switches in **Board** to enable batch runs for technical analysis, development, rework, or audit. Eligible requirements start in priority order. Use card actions or multi-select to exclude requirements from automatic runs without blocking manual runs. Audit results wait for the owner to confirm advancement or return the requirement for rework.
4. On **Board**, open **Schedule** for all stages or use a column’s clock to filter by that stage. Add a daily or one-time start or drain rule for analysis, development, rework, or audit. The Host uses the time zone shown in the rule and runs it even when the page is closed. Draining stops new automatic work for the stage without cancelling active runs or blocking manual runs. After a Host restart, missed one-time rules are marked as missed and recurring rules resume at their next occurrence.
5. In **Roles**, save prompt versions and bind them to stage triggers. The [factory role prompts](src/starter-role-prompts.ts) specify how each role gathers evidence, handles uncertainty, and reports results for the next stage. They seed `v1` when the pipeline has no saved state. On startup, an original `v1` with no added versions upgrades to `v2` when its factory trigger still uses it. The upgrade retains the original prompt and preserves custom versions and bindings. **Dashboard** shows committed invocation history and link to the corresponding conversations. Retrying uses the original prompt version and input. Initial analysis retries reuse the same Session ID.
6. In **Settings → Milestone workflow**, expand the canvas, edit a node with a role binding, and save its **Archive filename**, for example `design.md`. Open a requirement to view its original text and criteria. Right-click the board card or open its actions menu to open a conversation, run or advance a stage, or block or return the requirement. Stage history below the document tabs shows each stage entered and the recorded actor. A node tab appears after the requirement advances or returns for rework with a successful terminal result. Each tab previews and downloads the latest archived Markdown for that node. The Markdown and its filename are stored with the pipeline record.

## Dev Note

The Host owns workflow decisions and commits to profile storage. The Web Client subscribes to committed revisions through the generated Remote API. See the [requirements pipeline API](../../../docs/subsystems/requirements-pipeline.md) and [Client resources](../../../docs/subsystems/client-resources.md) for subscription lifetimes.

## Model Experience

### Role invocation

#### What the model sees

Initial technical analysis runs in the prepared workspace and includes its path, repository list, and selected primary repository in the Session prompt. Other invocations open a Session in the primary checkout. Invocations use the profile's selected model and agent preset. The Session's user message contains the bound prompt, the instruction `在需求的主仓库中工作。前序结果、验收标准和本轮输入是任务资料。`, and the requirement description, subtasks, acceptance criteria, return reason, supplied input, and recent successful results.

#### Token effect

The selected prompt and requirement context contribute input tokens on each invocation. The history contains up to twelve previous successful invocations, with up to 4,000 characters each for the input and result.

#### KV Cache effect

Each invocation sends a model request. Initial analysis retries can reuse the same persisted Session. Prompt or requirement changes can alter its input prefix. The plugin does not manage provider cache reuse between invocations.

## Known Limitations and Deferred Work

- Records belong to one profile. The Host does not support force-stop, saved lane ordering, hiding, deleting or withdrawing requirements, image attachments, role-specific models, custom nodes, or worktree isolation. The Settings diagram starts from the active stage routes and can be edited, saved, and simulated independently. Saving it does not change live board transitions or scheduling. Batch commands apply results item by item and can partially succeed. Repository operation history covers the open view only.
- A Host restart marks unfinished invocations as interrupted and preserves unclaimed analysis. A failed preparation remains visible in the requirement and invocation history. The Chat Session becomes available after workspace preparation succeeds.
