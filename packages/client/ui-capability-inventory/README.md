---
description: "Read-only MCP server and skill inventory panels for the dsh web client: what the profile mounts, connection state, and the skills one preset and workspace resolve."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-capability-inventory

English | [中文](README.zh.md)

## Summary

The Web client answers "what is mounted here" from two panels. **MCP servers** lists every server the profile sees — Settings entries, plugin registrations, and profile-patch rows — with its source, transport, redacted endpoint, live connection status, tool count, and header names. **Skills** lists what one preset and workspace resolve, grouped by discovery layer with each skill's invocation policy. Both read-only panels start in the sidebar's More menu, can be pinned, and also appear in Settings. A share viewer sees both lists but gets no actions and no absolute paths.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Dev Note](#dev-note)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Open **MCP servers** from the sidebar's More menu, a pinned sidebar icon, or Settings. Each row names its server, source, transport, endpoint, and status. Expand a row for the Loader entry id, plugin fiber phase, header names, and the restart and test-connection actions. A failed or closed managed server can be restarted; a profile row explains that it must be edited in the profile instead. Status changes arrive over one stream and replace the row in place, so the list never reorders under the pointer.

Open **Skills** to see what the current preset and workspace resolve. The scope selector chooses another preset and another workspace directory; both choices persist in this browser. Groups follow the discovery layers (`project-dsh` through `bundled`, then runtime registrations), empty layers are hidden, and the search box filters names, descriptions, and usage guidance. Expand a skill for its provider, guidance, and instruction-file path with a copy action.

## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The panels read two Host Remotes: `mcpManager/inventory` (plus its `watchInventory` stream) and `skills/inventory`. Both are registered as `reader-global-read` endpoints, so a share viewer may read them; the skill inventory clears the absolute path on the Host for a non-owner caller.

The MCP store sorts a snapshot once by severity, then name. A stream push merges by server name: known rows keep their position, new rows append, and removed rows disappear. The skills store groups by the layer the Host projects and keeps the search query, while the page filters the groups through the shared text-search index.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [MCP subsystem](../../../docs/subsystems/mcp.md) — the manager boundary, profile rows, and connection state machine.
- [Skills subsystem](../../../docs/subsystems/skills.md) — discovery layers and precedence.
- [dsh-client-ui-ux](../../../.agents/skills/dsh-client-ui-ux/SKILL.md) — theme, layout, and state rules this package follows.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The sidebar's slot registry has no registration metadata channel, so the panels that start in the More menu are listed in `ui-sidebar`'s `DEFAULT_UNPINNED_PANEL_IDS`; a new panel with a non-default pin state needs an entry there. The MCP inventory projects a profile row's `entry.options.config` through a whitelist and never forwards header values, environment values, argument contents, URL credentials, query, or fragment.

</details>

-----

<a id="model-experience"></a>
## Model Experience

None, as the read-only inventory panels add no model input.

#### KV Cache effect

None; the package assembles and sends no model request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Shadowed skills are not listed** — the Host registry returns the winning skill per name, so a lower layer hidden by an override never appears.
- **No authorization action** — mcp-manager publishes no authorization Remote, so the MCP rows offer restart and probe only.
- **Read-only projections** — adding, editing, enabling, or removing a server or skill stays in Settings and the profile patch.
