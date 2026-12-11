/** Shared Markdown blockquote formatting. */
import { describe, expect, it } from 'vitest'
import { formatQuoteCitation, formatQuoteText } from '../src/client/markdown/quote-text.ts'

describe('blockquote formatting', () => {
  it('normalizes selected text and prefixes every line', () => {
    expect(formatQuoteText('first\r\n> nested\rthird')).toBe('> first\n> > nested\n> third')
  })

  it('cites a location as inline code unless the value contains a backtick', () => {
    expect(formatQuoteCitation('src/a.ts:1-2')).toBe('— `src/a.ts:1-2`')
    expect(formatQuoteCitation('src/a`b.ts')).toBe('— src/a`b.ts')
  })
})
