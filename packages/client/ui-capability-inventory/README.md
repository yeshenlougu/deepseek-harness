---
description: "View MCP connection state, manage MCP servers configured in Settings, and edit user skills in the Web client."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-capability-inventory

English | [中文](README.zh.md)

## Summary

The Web client answers "what is mounted here" from two panels. **MCP servers** lists every server the profile sees — Settings entries, plugin registrations, and profile-patch rows — with its source, transport, redacted endpoint, live connection status, tool count, and header names. **Skills** lists what one preset and workspace resolve, grouped by discovery layer with each skill's invocation policy. Both panels start in the sidebar’s More menu, can be pinned, and also appear in Settings. Owners can manage Settings entries and user skill files. Share viewers can browse the lists with local paths hidden.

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

Open **MCP servers** from the sidebar's More menu, a pinned sidebar icon, or Settings. Each row names its server, source, transport, endpoint, and status. Expand a row for the Loader entry id, plugin fiber phase, header names, and the restart and test-connection actions. A failed or closed managed server can be restarted; a profile row explains that it must be edited in the profile instead. Use **Add server** to configure a server. Expand a Settings row to edit or enable it. Remove is available for servers defined in user Settings. Status changes update rows in place.

Open **Skills** to see what the current preset and workspace resolve. The scope selector chooses another preset and another workspace directory; both choices persist in this browser. Groups follow the discovery layers (`project-dsh` through `bundled`, then runtime registrations), empty layers are hidden, and the search box filters names, descriptions, and usage guidance. Expand a skill for its provider, guidance, and instruction-file path with a copy action. Use **Create skill** to write a personal skill. Expand a skill in the DSH user directory to edit or remove its instructions. Removing instructions preserves any files bundled with them.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The panels read two Host Remotes: `mcpManager/inventory` (plus its `watchInventory` stream) and `skills/inventory`. Share viewers receive the default skill scope with local paths hidden. Owner writes use Settings revisions for MCP and file revisions for skill instructions.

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

None, as the panels send no model input directly.

#### KV Cache effect

Saved changes may affect the tools and skills available in subsequent model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Shadowed skills are not listed** — the Host registry returns the winning skill per name, so a lower layer hidden by an override never appears.
- **MCP authorization** stays on the connector’s account page where the connector offers one.
- **Other sources** have their own configuration. Manage plugin MCP servers through their plugins, direct MCP rows through the profile patch, and project or bundled skills at their source.
