---
description: "Enable an optional Workspace canvas to connect prompts, images, and videos and run them with configured media models."
kind: "package-bundle"
---

# @deepseek-ai/dsh-media-canvas

English | [中文](README.zh.md)

## Summary

Connect prompts, images, and video generation steps on an infinite Workspace canvas. Save a draft and run the full graph or the steps that lead to one node. Canvas is an optional experimental plugin and starts disabled.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

First [install and configure media generation](../../llm/media-generation/README.md#configure) in the DSH `0.4.0-rc.1` Web profile, then install the canvas archive into that profile.

```sh
dsh plugin --profile web add /absolute/path/to/deepseek-ai-dsh-media-canvas-0.4.0-rc.1.tgz
```

Start or restart Web. Open **Infinite canvas** from the sidebar and select a Workspace. The media plugin can keep processing accepted tasks after uninstalling the canvas. Reuse the same Harness home and profile to access saved drafts, runs, and assets after reinstalling.

Choose **Pictures** or **Videos**, select a model and operation, and enter a prompt. Image-based operations accept a published Workspace image. The form shows the options declared for the selected model and uses provider defaults for other parameters. Preview the result and reopen recent tasks from the same Workspace.

Open **Open graph** to connect nodes and save a draft. Canvas keeps one draft per Workspace and retains the exact saved revision for each run. Disabling Canvas hides the page and pauses node scheduling. Media tasks already accepted continue to run. Re-enabling Canvas restores the saved draft and resumes unfinished runs.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Maintainer details</summary>

The [bundle patch](cordis.patch.yml) mounts the Canvas plugin with the existing media executor and owner-only Web transport. Canvas stores its draft revisions and runs in `canvas.sqlite` inside the configured media storage directory. The plugin's `pollIntervalMs` setting controls how often it checks active runs and defaults to 2,000 milliseconds.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

[Configure media generation and recover tasks](../../llm/media-generation/README.md).

-----

<a id="model-experience"></a>
## Model Experience

None, as Canvas sends user-selected generation jobs to the media executor outside the agent request and adds zero agent input tokens.

#### KV Cache effect

Enabling Canvas leaves the agent's KV cache unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Canvas is available to the authenticated owner. Graph saves, run starts, and stop requests require a same-origin Web browser request.
- Each graph supports up to 256 nodes and 512 connections. Image inputs must reference assets already published in the same Workspace.

-----

<a id="dev-note"></a>
### Dev Note

None.
