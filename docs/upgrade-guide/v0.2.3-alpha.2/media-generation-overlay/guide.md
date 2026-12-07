---
kind: upgrade-guide
description: "Web profiles with a media-generation overlay must target the shipped media row and enable Infinite canvas separately."
---

# Migrate a media-generation overlay

English | [中文](guide.zh.md)

## Change

Web ships the media service, Chat tools, and browser routes. Infinite canvas is an optional plugin and the media service's `enableCanvas` field has been removed. Profiles using a custom media overlay need to update that overlay.

## Migration

1. In your profile patch or `--patch` file, replace the `insert` for `media-generation` with a top-level `- id: media-generation` override. Keep its `config` and delete `enableCanvas`. Keep the existing `directory` value to continue using the same media and canvas data.
2. Remove inserts for `media-generation-tools` and `media-generation-web`. See the [BeeAPI overlay](../../../../packages/llm/media-generation/src/examples/beeapi.patch.yml) for the override form.
3. Start Web. Check **Settings → Models → Media generation models** for your configured models. To restore canvas access, turn on **Infinite canvas** from **More** beside **Experimental plugins** on the **Plugins** page, then open it from the sidebar.
4. If your old overlay changed `pollIntervalMs` and you want the same canvas polling interval, set it on the `media-canvas` row as well.
