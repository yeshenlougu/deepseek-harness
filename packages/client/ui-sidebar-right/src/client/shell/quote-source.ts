/** Model-visible citation and compact composer summary for Sidebar selections. */
import type { QuoteSummary, TextSelection } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { formatQuoteCitation } from '@deepseek-ai/dsh-client-ui-primitives/client'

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

/** One preview source and the selected line range, when the renderer exposes rows. */
interface SidebarQuoteLocation {
  readonly path: string
  readonly first: number | null
  readonly last: number | null
}

/** @param selection - admitted preview selection. @returns its source location, or undefined outside a marked preview. */
function locationOf(selection: TextSelection): SidebarQuoteLocation | undefined {
  const owner = selection.source.closest<HTMLElement>(`[${SOURCE_ATTRIBUTE}]`)
  const path = owner?.dataset.quoteSource
  if (path === undefined || path.trim() === '') return undefined
  const lines = lineElements(selection.source)
  return {
    path,
    first: lineNumber(selection.range.startContainer, lines),
    last: lineNumber(selection.range.endContainer, lines),
  }
}

/** @param location - preview source. @returns its line suffix, or an empty suffix without a complete range. */
function lineSuffix(location: SidebarQuoteLocation): string {
  const { first, last } = location
  return first === null || last === null ? '' : `:${first}${last === first ? '' : `-${last}`}`
}

/** @param path - file path. @returns its final segment. */
function basename(path: string): string {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return path.slice(index + 1) || path
}

/** @param excerpt - selected text. @returns its first non-empty visible line, bounded for a composer chip. */
function firstLine(excerpt: string): string {
  return (excerpt.split('\n').find(line => line.trim() !== '') ?? '').trim().slice(0, 120)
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
  const location = locationOf(selection)
  if (location === undefined) return excerpt
  return `${excerpt}\n\n${formatQuoteCitation(`${location.path}${lineSuffix(location)}`)}`
}

/**
 * Build the compact composer chip for one admitted selection.
 *
 * The label names the file and line range; the popover shows the complete
 * source location and the excerpt's first line. The model-visible quote text
 * stays {@link composeSidebarQuote}'s output.
 * @param excerpt - visible selected text.
 * @param selection - the admitted source and range.
 * @returns the summary, or undefined outside a marked preview.
 */
export function composeSidebarQuoteSummary(excerpt: string, selection: TextSelection): QuoteSummary | undefined {
  const location = locationOf(selection)
  if (location === undefined) return undefined
  const suffix = lineSuffix(location)
  const excerptLine = firstLine(excerpt)
  return {
    label: excerptLine === '' ? `${basename(location.path)}${suffix}` : excerptLine,
    title: `${location.path}${suffix}`,
    body: '',
  }
}
