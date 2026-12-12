---
description: "Create images and videos in an authenticated Workspace and recover paid media tasks after a Host restart."
kind: "package-bundle"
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

Install the archive with the DSH 0.2.3-alpha.4 plugin command and start or restart the Web profile.

```sh
dsh plugin --profile web add /absolute/path/to/deepseek-ai-dsh-media-generation-0.2.3-alpha.4.tgz
```

Open **Settings → Media generation models → Edit media settings**. Under **Use existing models**, select a provider and a model from **Models**, then choose the image or video operations that the provider supports. The picker offers OpenAI-compatible routes with an explicit configured API key, a base URL at the API origin or `/v1`, and no custom request headers. The media plugin links to the existing key. If the route or key reference changes, review the link before generating again. You can also add a separate BeeAPI-compatible connection with its own key. Choose a default per operation or use the first eligible model. [Infinite canvas](../../workspace/media-canvas/README.md) and Chat tools use the same media settings.

For an existing profile, keep its `DSH_HOME`, profile name, and workspaces. The plugin uses the same `media-generation` configuration row and storage directory under the profile. If the earlier version saved image and video models in the general provider list, add those models in the media settings editor. For work already submitted through a connection from that list, check the result in the original environment before retiring the connection.

`downloadOrigins` lists exact HTTPS origins for credential-free image downloads. Enable `remoteCancellation` when verified for the selected channel. Media Web routes authorize the owner and Workspace, and JSON writes require the same origin as the Web page.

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
