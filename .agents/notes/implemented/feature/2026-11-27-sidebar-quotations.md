# Agent Note: Sidebar quotations share the Chat selection pipeline

Status: implemented

English | [中文](2026-11-27-sidebar-quotations.zh.md)

## Problem

Quoting worked only inside the conversation transcript. Markdown, code, and plain-text previews in the right Sidebar had no selection action, HTML previews could not read their sandboxed selection, and Desktop browser pages had no way to quote a page block. The quote text also lost its source, so the reader and the model could not tell where an excerpt came from.

## Decision

`ui-primitives` owns the area-independent selection machinery: `useTextInteraction` tracks pointer, keyboard, and context-menu selection, validates `data-text-interaction-source` regions inside one positioned root, dismisses stale selections, and places the owner's absolute surface. It exposes an external-selection channel through `EXTERNAL_TEXT_SELECTION_EVENT`, so a document the area cannot observe directly can offer a composed quote and one viewport rect through the same admission path. `formatQuoteCitation` owns the trailing `— \`location\`` line.

The conversation registry remains the admission point. `ui-chat` keeps its existing `conversation.chat.text-interaction` seat, and `ui-sidebar-right` adds `sidebar.right.pane.text-interaction` (keyed, session). Each Sidebar tab body wrapper owns one interaction root and surface, injects the Session's `uiConversation.interactions` dispatch, and passes `composeSidebarQuote` so a file excerpt gains its path and, where the renderer exposes line rows, its line range. `message-quotes` registers the same keyed action in both seats.

Document previews mark quotable regions and their source: Markdown uses `textInteractionSource`, code and plain text mark their body, and the preview root carries `data-quote-source`. The interactive HTML preview runs a selection relay in the sandboxed document's generated bootstrap and posts text plus rects; `HtmlBody` validates the originating `contentWindow`, maps the anchor, appends the file citation, and dispatches the shared external-selection event. The static HTML preview offers no quoting because it runs no scripts.

Desktop Browser tabs add a page-side block picker: a sandboxed guest preload outlines the hovered element, names it with `tag.class`, normalizes a click to the nearest visible block, collects a required comment in a card beside the block, and reports the pick over lease-scoped IPC. The toolbar toggle is published through `BrowserFrameState.pickerEnabled`; the client composes the picked text with the page URL, CSS selector, a bounded HTML source snapshot with original classes, and matched author CSS rules captured through `webContents.debugger` and `CSS.getMatchedStylesForNode`; when the debugger is occupied, it falls back to the preload's computed-CSS-inlined snapshot. It then inserts a quote whose chip shows the block excerpt and the comment as text; the full markup, CSS, and source remain in the quote node for the model. An optional screenshot checkbox asks the main process to capture the block's visible region with `capturePage`; the PNG becomes a browser-owned image draft attachment in the same composer. The picker stays on for further blocks and ends on Escape or full navigation. Web Browser tabs have no picker because their cross-origin iframe cannot be read.

Quotes remain ordinary Markdown text. A file quote is the excerpt followed by blank-line-separated `— \`path:lines\``; a web quote adds `— \`url\`` and `— \`selector\``. Sidebar and browser quotes pass a `QuoteSummary` whose label is the excerpt, so the composer chip shows only readable text while the quote node keeps the full source, HTML, and CSS. Nothing is stored outside the message, so the source is logged and model-visible without a new session event or draft field. The [rich-text quote decision](2026-08-26-web-rich-text-quotes.md) still owns composer atomicity, draft spans, and persistence; this note widens which areas admit selections and how their source text is composed.

## Alternatives considered

**Duplicate the selection hook in the Sidebar.** Rejected: two copies of DOM hit-testing, placement, and dismissal would drift, and the duplication gate would flag them.

**Import the Chat implementation from `ui-chat`.** Rejected: client package rules forbid one feature plugin from runtime-importing another; the static export from `ui-primitives` keeps one owner.

**Reuse Chrome DevTools' element picker through CDP.** Rejected: it adds a page-debugging channel, conflicts with an open DevTools target, and needs a protocol spike for packaged guests. The required interaction effect is achievable with a small isolated preload, so the product does not depend on DevTools behavior.

**Show the comment box in the app instead of the page.** Rejected: an in-page card keeps the comment beside the block without overlaying the webview from the host, where Electron compositing makes overlays unreliable.

**Store quote sources as structured session metadata.** Rejected: the model must see the source to use it, and a Markdown citation line already reaches both the user message and the model without changing the session format or the SDK projections.

## Consequences

- `ui-sidebar-right` now injects `uiConversation` for the Session interaction registry, and `message-quotes` keeps a type-only dependency on the Sidebar's slot declaration.
- Areas opt in by marking sources and their citation attribute; unmarked transcript and preview regions keep their previous behavior.
- HTML preview quoting is limited to the interactive mode and to the preview's own document; child frames and closed shadow roots are not traversed.
- Desktop block picking covers the guest's top document only. It depends on a sandboxed preload, lease-scoped IPC, main-process payload validation, and the conversation service's browser-owned draft attachments.
- DOM text enlarges the model-visible quote up to 12000 characters and matched CSS up to 8000 characters; screenshots are opt-in, bounded to 4 MB, and capture only the visible block region.
- CDP style capture is best-effort: an attached DevTools session or a failed command falls back to inline computed CSS, and user-agent rules are omitted.
- Quotes are plain text: source annotation cannot be revised or localized independently after insertion, and the composer shows the same text the model receives.
- Sidebar and browser quote chips show the excerpt only; the full markup and CSS stay in the quote node and are editable only by removing the quote.
- The shared hook now serves two feature areas; its tests cover selection, context menus, external selections, placement, and dismissal.

## Testing

Shared hook and citation formatting are pinned in `ui-primitives` tests with per-file 100% coverage. `ui-sidebar-right` tests mount the real seat, select a marked body, and assert the composed source text. `message-quotes` covers both keyed registrations and their disposal. Document Preview covers preview markers and the HTML relay's source validation, rect mapping, empty offer, and malformed payloads. Browser tests cover the toolbar picker toggle, pick insertion and comment, Electron picker state and forwarding, and Desktop main-process validation. Repository typecheck, `build:artifacts`, and `test:gui` cover the assembled path.
