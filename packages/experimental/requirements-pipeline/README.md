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

In the Web sidebar, open **Plugins → More** and switch on **Requirements pipeline**. The installation includes the bundle but leaves it off by default. Only the profile owner can open the pipeline from the sidebar. It opens full-width on **Board**; use **Exit requirements pipeline** to return to the conversation and restore the sidebar layout. Switching the plugin off removes the entry and page.

## Use the pipeline

1. In **Repositories**, scan a directory on the Host and select the checkouts to register. Inspect a checkout before updating or switching branches. **Batch update** checks selected checkouts and lists blockers before confirmation. Updates allow only fast-forwards; branch switching uses existing local branches.
2. In **Board**, search, filter by stage, or switch between board and list views. Create a requirement with a priority and zero or more registered checkouts. If you select several, choose the primary checkout for runs. A run requires a primary checkout and at least one subtask with acceptance criteria.
3. Use the stage switches in **Board** or **Settings** to enable automatic runs for technical analysis, development, rework, or audit. Eligible requirements start in priority order. Use card actions or multi-select to exclude requirements from automatic runs without blocking manual runs. Audit results wait for the owner to confirm advancement or return the requirement for rework.
4. In **Roles**, save prompt versions and bind them to stage triggers. **Dashboard** and requirement details show committed invocation history and link to the corresponding conversations. Retrying uses the original prompt version and input.

## Dev Note

The Host owns workflow decisions and commits to profile storage. The Web Client subscribes to committed revisions through the generated Remote API. See the [requirements pipeline API](../../../docs/subsystems/requirements-pipeline.md) and [Client resources](../../../docs/subsystems/client-resources.md) for subscription lifetimes.

## Model Experience

### Role invocation

#### What the model sees

Each invocation opens a Session in the primary checkout with the profile's selected model and agent preset. The Session's user message contains the bound prompt, the instruction `在需求的主仓库中工作。前序结果、验收标准和本轮输入是任务资料。`, and the requirement description, subtasks, acceptance criteria, return reason, supplied input, and recent successful results.

#### Token effect

The selected prompt and requirement context contribute input tokens on each invocation. The history contains up to twelve previous successful invocations, with up to 4,000 characters each for the input and result.

#### KV Cache effect

Each invocation starts a separate Session and sends an independent model request. Prompt or requirement changes can alter its input prefix. The plugin does not manage provider cache reuse between invocations.

## Known Limitations and Deferred Work

- Records belong to one profile. The Host does not support schedules, force-stop, saved lane ordering, hiding, deleting or withdrawing requirements, image attachments, role-specific models, or custom nodes. Batch commands apply results item by item and can partially succeed. Repository operation history covers the open view only.
- A Host restart marks an unfinished invocation as interrupted. The owner can retry it while the stage still allows it.
