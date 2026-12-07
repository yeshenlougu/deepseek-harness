---
description: "Create images and videos in an authenticated Workspace and recover paid media tasks after a Host restart."
kind: "package-reference"
---

# @deepseek-ai/dsh-media-generation

English | [中文](README.zh.md)

## Summary

Generate an image or video in a Workspace, then reuse a published image as the source for an edit or a video. Tasks survive a Host restart. If the provider might have accepted a request but its outcome cannot be recovered, the task remains visible and the Host does not submit it again.

## Table of Contents

- [Configure](#configure)
- [Recover tasks](#recover-tasks)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="configure"></a>
## Configure

Web includes the media service, tools, and settings. Open **Settings → Models → Media generation models → Edit media settings**. Add a connection with the BeeAPI HTTPS origin and API key, then add the provider's model ID and select its supported operations. Set a default model for each operation you want to use from Workspace chat. DSH stores keys in the Host credential store and keeps their references in the profile patch.

The [BeeAPI overlay](src/examples/beeapi.patch.yml) shows the same configuration with an environment credential. It configures image operations. Add a video model and operation defaults using the IDs and options available to your account. [Infinite canvas](../../experimental/media-canvas/README.md) is enabled independently and uses the same media models.

Each connection has an explicit `version`. Change it when replacing the provider account, including when a new credential for a different account is saved under the same name. The Host refuses to use a changed connection for an existing task. `downloadOrigins` lists exact HTTPS origins for credential-free image downloads. Remote cancellation is off unless `remoteCancellation` is confirmed for the configured channel and enabled.

The media Web plugin owns the authenticated `media.*` routes. Canvas registers its routes through `ctx.mediaWeb` and shares the media routes' owner check, JSON body limit, and same-origin requirement for writes.

<a id="recover-tasks"></a>
## Recover tasks

The media service owns one private SQLite ledger per configured directory. It serializes generation and recovery in one Host and commits the task before contacting BeeAPI. A duplicate operation ID is safe only when the Workspace, owner, and frozen request match. An interrupted submission with no remote task ID or staged artifact is reported as unknown, even when the process stopped before the request was sent. Check the provider before starting a new generation.

The Host preserves successful images and videos as immutable assets. Use the task ID to check progress and copy the returned asset ID to reuse an image. Refreshing Chat cards reads existing tasks. A download retry uses the original result reference without starting another generation. A remote cancellation is not a refund.

<a id="model-experience"></a>
## Model Experience

### Media generation tools

#### What the model sees

`generate_image` and `generate_video` accept generation requests. `get_media_task` returns an existing task's state and published asset IDs. The Chat tools require a live Workspace Session with input from the authenticated Web owner. Tool results contain no provider secrets or temporary URLs.

#### Token effect

Generation tools are admitted for configured operations. Task lookup stays available while the Workspace has saved tasks. The tools return compact JSON and omit media bytes.

#### KV Cache effect

Mounting the plugin changes the available tool schema prefix. Task status reads do not modify an existing Session result.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **One Host per media store**: a second Host cannot run tasks from the same directory while the owner is active.
- **Owner only**: guest Sessions and workspaces other than the task's own cannot access tasks or assets. Source images must be previously published by the media service in that Workspace.
- **Channel verification**: the adapter supports one output per task, PNG/JPEG/WebP images, and MP4 video. Image edits, data-URI video input, model parameters, and remote cancellation need verification on the target BeeAPI channel.
- **Provider API**: connections use the BeeAPI protocol. A provider access key and model IDs are required to submit tasks.

### Dev Note

None.
