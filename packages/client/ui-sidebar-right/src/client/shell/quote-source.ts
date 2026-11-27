/** Model-visible citation for a selection made inside a Sidebar tab body. */
import type { TextSelection } from '@deepseek-ai/dsh-client-ui-primitives'

/** Source attribute a preview root carries for quoting. */
const SOURCE_ATTRIBUTE = 'data-quote-source'
/** Line rows the plain-text preview renders. */
const PLAIN_LINE = '[data-textpreview-line]'
/** Line spans the code preview's `<pre>` renders. */
const CODE_LINE = 'pre span.line'

/**
 * List the selectable source lines of one preview body.
 * @param source - marked text source the selection belongs to.
 * @returns line elements in source order; Markdown has none.
 */
function lineElements(source: HTMLElement): HTMLElement[] {
  const plain = source.closest('[data-textpreview-plain]')
  if (plain !== null) return [...source.querySelectorAll<HTMLElement>(PLAIN_LINE)]
  const code = source.closest('[data-code-preview]')
  if (code !== null) return [...source.querySelectorAll<HTMLElement>(CODE_LINE)]
  return []
}

/**
 * Resolve the one-based line number of a selection endpoint.
 * @param container - range endpoint node.
 * @param lines - ordered line elements of the same source.
 * @returns the line number, or null outside a line row.
 */
function lineNumber(container: Node, lines: readonly HTMLElement[]): number | null {
  const line = lines.find(candidate => candidate.contains(container))
  if (line === undefined) return null
  const attributed = line.getAttribute('data-textpreview-line')
  return attributed === null ? lines.indexOf(line) + 1 : Number(attributed)
}

/** @param value - path or URL. @returns it as inline code when it cannot close the span. */
function inlineCode(value: string): string {
  return value.includes('`') ? value : `\`${value}\``
}

/**
 * Append the source location to an admitted selection.
 *
 * A preview root marks the file it renders with `data-quote-source`; text and
 * code bodies also expose line rows, so their citation carries the selected
 * range. Markdown keeps the path alone because rendered blocks have no stable
 * source line.
 * @param excerpt - visible selected text.
 * @param selection - the admitted source and range.
 * @returns the excerpt followed by a blank line and its citation.
 */
export function composeSidebarQuote(excerpt: string, selection: TextSelection): string {
  const owner = selection.source.closest<HTMLElement>(`[${SOURCE_ATTRIBUTE}]`)
  const path = owner?.dataset.quoteSource
  if (path === undefined || path.trim() === '') return excerpt
  const lines = lineElements(selection.source)
  const first = lineNumber(selection.range.startContainer, lines)
  const last = lineNumber(selection.range.endContainer, lines)
  const location = first === null || last === null
    ? path
    : `${path}:${first}${last === first ? '' : `-${last}`}`
  return `${excerpt}\n\n— ${inlineCode(location)}`
}
