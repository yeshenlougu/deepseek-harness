// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import type { TextSelection } from '@deepseek-ai/dsh-client-ui-primitives'
import { composeSidebarQuote, composeSidebarQuoteSummary } from '../src/client/shell/quote-source.ts'

afterEach(() => { document.body.innerHTML = '' })

function mount(html: string): HTMLElement {
  document.body.innerHTML = html
  const root = document.body.firstElementChild
  if (!(root instanceof HTMLElement)) throw new Error('expected a mounted element')
  return root
}

function range(start: Node, startOffset: number, end: Node, endOffset: number): Range {
  const selection = document.createRange()
  selection.setStart(start, startOffset)
  selection.setEnd(end, endOffset)
  return selection
}

function selectionOf(source: HTMLElement, rangeValue: Range): TextSelection {
  return { source, range: rangeValue }
}

describe('sidebar quote source', () => {
  it('leaves an excerpt without a marked source unchanged', () => {
    const root = mount('<div><p>alpha</p></div>')
    const source = root.querySelector('p')!
    expect(composeSidebarQuote('alpha', selectionOf(source, range(source.firstChild!, 0, source.firstChild!, 5))))
      .toBe('alpha')
  })

  it('returns no summary outside a marked preview', () => {
    const root = mount('<div><p>alpha</p></div>')
    const source = root.querySelector('p')!
    expect(composeSidebarQuoteSummary('alpha', selectionOf(source, range(source.firstChild!, 0, source.firstChild!, 5))))
      .toBeUndefined()
  })

  it('uses the final Windows path segment and skips leading blank lines in the summary', () => {
    const source = mount(
      '<div data-quote-source="C:\\work\\src\\a.txt"><div data-textpreview-plain data-text-interaction-source="">'
      + '<div data-textpreview-line="1">alpha</div></div></div>',
    ).querySelector<HTMLElement>('[data-text-interaction-source]')!
    const line = source.querySelector('div[data-textpreview-line]')!
    expect(composeSidebarQuoteSummary('\n  beta', selectionOf(source, range(line.firstChild!, 0, line.firstChild!, 5))))
      .toEqual({ label: 'a.txt:1', title: 'C:\\work\\src\\a.txt:1', body: 'beta' })
  })

  it('keeps a trailing-separator path and an empty excerpt summary coherent', () => {
    const source = mount(
      '<div data-quote-source="src/dir/"><div data-textpreview-plain data-text-interaction-source="">'
      + '<div data-textpreview-line="1">alpha</div></div></div>',
    ).querySelector<HTMLElement>('[data-text-interaction-source]')!
    const line = source.querySelector('div[data-textpreview-line]')!
    expect(composeSidebarQuoteSummary('', selectionOf(source, range(line.firstChild!, 0, line.firstChild!, 5))))
      .toEqual({ label: 'src/dir/:1', title: 'src/dir/:1', body: '' })
  })

  it('quotes Markdown with the file path alone', () => {
    const source = mount(
      '<div data-quote-source="workspace/notes.md"><div data-document-markdown data-text-interaction-source=""><p>alpha <b>beta</b></p></div></div>',
    ).querySelector<HTMLElement>('[data-text-interaction-source]')!
    const paragraph = source.querySelector('p')!
    const text = composeSidebarQuote('alpha beta', selectionOf(source, range(paragraph.firstChild!, 0, paragraph.lastChild!.firstChild!, 4)))
    expect(text).toBe('alpha beta\n\n— `workspace/notes.md`')
  })

  it('adds the selected plain-text line range', () => {
    const source = mount(
      '<div data-quote-source="src/a.txt"><div data-textpreview-plain data-text-interaction-source="">'
      + '<div data-textpreview-line="1">alpha</div><div data-textpreview-line="2">beta</div><div data-textpreview-line="3">gamma</div>'
      + '</div></div>',
    ).querySelector<HTMLElement>('[data-text-interaction-source]')!
    const lines = source.querySelectorAll('div[data-textpreview-line]')
    const text = composeSidebarQuote('alpha\nbeta', selectionOf(source, range(lines[0]!.firstChild!, 0, lines[1]!.firstChild!, 4)))
    expect(text).toBe('alpha\nbeta\n\n— `src/a.txt:1-2`')
    expect(composeSidebarQuoteSummary('alpha\nbeta', selectionOf(source, range(lines[0]!.firstChild!, 0, lines[1]!.firstChild!, 4))))
      .toEqual({ label: 'a.txt:1-2', title: 'src/a.txt:1-2', body: 'alpha' })
  })

  it('collapses one plain-text line to a single number', () => {
    const source = mount(
      '<div data-quote-source="src/a.txt"><div data-textpreview-plain data-text-interaction-source="">'
      + '<div data-textpreview-line="4">delta</div></div></div>',
    ).querySelector<HTMLElement>('[data-text-interaction-source]')!
    const line = source.querySelector('div[data-textpreview-line]')!
    expect(composeSidebarQuote('delta', selectionOf(source, range(line.firstChild!, 0, line.firstChild!, 5))))
      .toBe('delta\n\n— `src/a.txt:4`')
  })

  it('numbers code lines by their rendered order', () => {
    const source = mount(
      '<div data-quote-source="src/a.ts"><div data-code-preview data-text-interaction-source="">'
      + '<pre><code><span class="line">alpha</span><span class="line">beta</span><span class="line">gamma</span></code></pre>'
      + '</div></div>',
    ).querySelector<HTMLElement>('[data-text-interaction-source]')!
    const lines = source.querySelectorAll('pre span.line')
    expect(composeSidebarQuote('beta\ngamma', selectionOf(source, range(lines[1]!.firstChild!, 0, lines[2]!.firstChild!, 5))))
      .toBe('beta\ngamma\n\n— `src/a.ts:2-3`')
  })

  it('falls back to the path when an endpoint is outside a line row', () => {
    const source = mount(
      '<div data-quote-source="src/a.txt"><div data-textpreview-plain data-text-interaction-source="">'
      + '<p>intro</p><div data-textpreview-line="1">alpha</div>'
      + '</div></div>',
    ).querySelector<HTMLElement>('[data-text-interaction-source]')!
    const intro = source.querySelector('p')!
    expect(composeSidebarQuote('intro', selectionOf(source, range(intro.firstChild!, 0, intro.firstChild!, 5))))
      .toBe('intro\n\n— `src/a.txt`')
  })

  it('falls back to the path when the line row is not part of the listed source', () => {
    const source = mount(
      '<div data-quote-source="src/a.txt"><div data-textpreview-plain>'
      + '<div data-textpreview-line="1"><span data-text-interaction-source="">alpha</span></div>'
      + '<div data-textpreview-line="2">beta</div>'
      + '</div></div>',
    ).querySelector<HTMLElement>('[data-text-interaction-source]')!
    expect(composeSidebarQuote('alpha', selectionOf(source, range(source.firstChild!, 0, source.firstChild!, 5))))
      .toBe('alpha\n\n— `src/a.txt`')
  })

  it('falls back to the path when a code line sits outside the highlighted pre', () => {
    const source = mount(
      '<div data-quote-source="src/a.ts"><div data-code-preview data-text-interaction-source="">'
      + '<span class="line">stray</span><pre><code><span class="line">alpha</span></code></pre>'
      + '</div></div>',
    ).querySelector<HTMLElement>('[data-text-interaction-source]')!
    const stray = source.querySelector('span.line')!
    expect(composeSidebarQuote('stray', selectionOf(source, range(stray.firstChild!, 0, stray.firstChild!, 5))))
      .toBe('stray\n\n— `src/a.ts`')
  })

  it('keeps a path that cannot use inline code unwrapped', () => {
    const source = mount(
      '<div data-quote-source="src/a`b.md"><div data-document-markdown data-text-interaction-source=""><p>alpha</p></div></div>',
    ).querySelector<HTMLElement>('[data-text-interaction-source]')!
    const paragraph = source.querySelector('p')!
    expect(composeSidebarQuote('alpha', selectionOf(source, range(paragraph.firstChild!, 0, paragraph.firstChild!, 5))))
      .toBe('alpha\n\n— src/a`b.md')
  })

  it('ignores an empty source attribute', () => {
    const source = mount(
      '<div data-quote-source="  "><div data-document-markdown data-text-interaction-source=""><p>alpha</p></div></div>',
    ).querySelector<HTMLElement>('[data-text-interaction-source]')!
    const paragraph = source.querySelector('p')!
    expect(composeSidebarQuote('alpha', selectionOf(source, range(paragraph.firstChild!, 0, paragraph.firstChild!, 5))))
      .toBe('alpha')
  })
})
