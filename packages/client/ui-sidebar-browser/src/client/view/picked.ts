/** Compose one picked browser block into the source text inserted into the composer. */
import type { DraftAttachmentId, InputActions } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { formatQuoteCitation } from '@deepseek-ai/dsh-client-ui-primitives'
import type { BrowserPickedSelection } from '../browser/BrowserFrame.ts'

/**
 * Compose the model-visible quote text of one pick.
 * @param selection - approved block pick.
 * @returns the excerpt, source annotations, HTML source, and matched CSS.
 */
export function pickedQuote(selection: BrowserPickedSelection): string {
  const sections = [selection.text, '', formatQuoteCitation(selection.url), formatQuoteCitation(selection.selector)]
  const css = selection.css === '' ? undefined : selection.css
  const html = css === undefined ? selection.fallbackDom : selection.dom
  if (html !== '') sections.push('', css === undefined ? 'HTML (computed CSS inlined):' : 'HTML:', '```html', html, '```')
  if (css !== undefined) sections.push('', 'CSS:', '```css', css, '```')
  return sections.join('\n')
}

/**
 * Add a pick's requested screenshot to the draft, releasing drafts the composer refused.
 * @param selection - approved block pick.
 * @param inputActions - current Session composer actions.
 * @param create - creates browser-owned image drafts.
 * @param release - discards drafts that never reached the composer.
 */
export function applyPickedScreenshot(selection: BrowserPickedSelection, inputActions: InputActions,
  create: (file: File) => readonly DraftAttachmentId[], release: (ids: readonly DraftAttachmentId[]) => void): void {
  if (selection.screenshot === undefined) return
  const bytes = new Uint8Array(selection.screenshot.data.length)
  bytes.set(selection.screenshot.data)
  const ids = create(new File([bytes], 'page-block.png', { type: selection.screenshot.mime }))
  if (ids.length > 0 && !inputActions.addAttachments(ids)) release(ids)
}
