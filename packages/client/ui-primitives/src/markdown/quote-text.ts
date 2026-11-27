/** Shared Markdown blockquote formatting for browser text. */

/**
 * Project selected visible text as an ordinary Markdown blockquote.
 * @param text - selected visible text without quote markers.
 * @returns one `> `-prefixed line per normalized input line.
 */
export function formatQuoteText(text: string): string {
  return text.replace(/\r\n?/gu, '\n').split('\n').map(line => `> ${line}`).join('\n')
}

/**
 * Format one source location as the citation line of a quote.
 * @param location - file path with an optional line range, or a page URL.
 * @returns the location prefixed with an em dash, as inline code when the value cannot close the span.
 */
export function formatQuoteCitation(location: string): string {
  return `— ${location.includes('`') ? location : `\`${location}\``}`
}
