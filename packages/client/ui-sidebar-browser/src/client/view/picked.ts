/** Compose one picked browser block into the source text inserted into the composer. */
import type { DraftAttachmentId, InputActions } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { QuoteSummary } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { formatQuoteCitation } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { BrowserPickedSelection } from '../browser/BrowserFrame.ts'

/** @param text - picked block text. @returns its first non-empty line, bounded for a composer chip. */
function firstLine(text: string): string {
  return (text.split('\n').find(line => line.trim() !== '') ?? '').trim().slice(0, 120)
}

/**
 * Compose the model-visible quote text and the compact composer summary of one pick.
 * @param selection - approved block pick.
 * @returns the source text and a summary that renders only the excerpt.
 */
export function pickedQuote(selection: BrowserPickedSelection): { readonly text: string; readonly summary: QuoteSummary } {
  const sections = [selection.text, '', formatQuoteCitation(selection.url), formatQuoteCitation(selection.selector)]
  const css = selection.css === '' ? undefined : selection.css
  const html = css === undefined ? selection.fallbackDom : selection.dom
  if (html !== '') sections.push('', css === undefined ? 'HTML (computed CSS inlined):' : 'HTML:', '```html', html, '```')
  if (css !== undefined) sections.push('', 'CSS:', '```css', css, '```')
  const excerpt = firstLine(selection.text)
  return {
    text: sections.join('\n'),
    summary: {
      label: excerpt === '' ? selection.selector : excerpt,
      title: selection.title || selection.url,
      detail: selection.selector,
      body: '',
    },
  }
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
