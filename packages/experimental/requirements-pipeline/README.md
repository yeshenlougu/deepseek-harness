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

In the Web sidebar, open **Plugins → More** and switch on **Requirements pipeline**. The installation includes the bundle but leaves it off by default. Once enabled, **Requirements pipeline** opens from the sidebar. Only the profile owner can use it. Switching it off removes the sidebar entry and the page.

## Use the pipeline

1. In **Repositories**, discover checkouts under an absolute directory on the Host or register a checkout directly. Inspect its current branch, working tree status, and locally known upstream divergence. Fetch updates remote-tracking references. Update performs a fast-forward only. Branch switching uses existing local branches.
2. In **Requirements milestones**, search requirements or filter by stage. Create a requirement with a priority and zero or more registered checkouts. If you select several, choose the primary checkout for runs. You can change the associations before the first run. A run requires a primary checkout and at least one subtask with acceptance criteria.
3. Use the stage switches on **Requirements milestones** to enable automatic runs for technical analysis, development, rework, or audit. Among eligible requirements, higher priorities start first. You can also enable individual stages from a requirement’s milestone list. The card’s **Actions** menu lets you change priority, exclude a requirement from automatic runs, start it manually when eligible, or open its conversation. Excluding a requirement leaves manual runs available. Audit results wait for the owner to confirm advancement or return the requirement for rework.
4. In **Roles and templates**, save prompt versions and bind them to stage triggers. Design and acceptance offer discussion and finalization. **Dashboard** and the requirement detail show invocation history. Each invocation opens a separate conversation with the role prompt, requirement details, acceptance criteria, and relevant earlier results. Retrying uses the original prompt version and input.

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

- Records belong to one profile. Team sharing, automatic execution across multiple checkouts, schedules, and bulk actions are deferred.
- A Host restart marks an unfinished invocation as interrupted. The owner can retry it while the stage still allows it.
