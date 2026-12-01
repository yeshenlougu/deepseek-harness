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
2. In **Requirements board**, create a requirement with one primary checkout and add subtasks and acceptance criteria. Select the requirement to track its milestones from technical analysis through design, development, audit, acceptance, and completion. Audit and acceptance can send a requirement to development rework, which returns it to audit.
3. On a requirement’s milestone, turn on automatic execution and advancement for technical analysis, development, audit, or rework. New requirements start in manual mode. An unsuccessful run stops at its milestone and can be retried. Turning automation off during a run lets the run finish and leaves advancement for the owner to confirm. Design and acceptance always require finalization and owner confirmation. Use **Roles and templates** to bind each trigger to a specific prompt version.
4. In **Dashboard**, review stage totals and invocation outcomes. The requirement detail records the input, prompt version, result, Session ID, and retry lineage. Retrying uses the original version and input.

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

- Records belong to one profile. Team sharing, multiple checkouts per requirement, schedules, and bulk actions are deferred.
- A Host restart marks an unfinished invocation as interrupted. The owner can retry it while the stage still allows it.
