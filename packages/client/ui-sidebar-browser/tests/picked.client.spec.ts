// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import type { BrowserPickedSelection } from '../src/client/browser/BrowserFrame.ts'
import type { DraftAttachmentId, InputActions } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { applyPickedScreenshot, pickedQuote } from '../src/client/view/picked.ts'

function selection(overrides: Partial<BrowserPickedSelection> = {}): BrowserPickedSelection {
  return {
    text: '设置登录', selector: 'div#u1', url: 'https://www.baidu.com/', title: '百度一下', comment: '标题偏上',
    dom: '', fallbackDom: '', ...overrides,
  }
}

function inputActions(addAttachments: InputActions['addAttachments'] = vi.fn(() => true)): InputActions {
  return {
    insertQuote: vi.fn(() => true), captureInsertion: vi.fn(() => ({ start: 0, end: 0, draftRev: 0 })),
    insertText: vi.fn(() => true), setDraft: vi.fn(), persistDraft: vi.fn(),
    addAttachments, removeAttachment: vi.fn(), pruneAttachments: vi.fn(), submit: vi.fn(),
  }
}

describe('picked browser quote', () => {
  it('composes the raw HTML with matched class rules when CDP supplied them', () => {
    const result = pickedQuote(selection({
      dom: '<div class="card">设置登录</div>', fallbackDom: '<div class="card" style="display: block">设置登录</div>',
      css: '.card { display: block; color: red; }',
    }))
    expect(result.text).toBe('设置登录\n\n— `https://www.baidu.com/`\n— `div#u1`\n\nHTML:\n```html\n<div class="card">设置登录</div>\n```\n\nCSS:\n```css\n.card { display: block; color: red; }\n```')
    expect(result.summary).toEqual({
      label: '设置登录', title: '百度一下', detail: 'div#u1', body: '',
    })
  })

  it('falls back to inlined computed CSS without a CDP result', () => {
    const result = pickedQuote(selection({ dom: '<div class="card">设置登录</div>', fallbackDom: '<div class="card" style="display: block">设置登录</div>' }))
    expect(result.text).toContain('HTML (computed CSS inlined):\n```html\n<div class="card" style="display: block">设置登录</div>')
    expect(result.text).not.toContain('CSS:')
    expect(pickedQuote(selection({ css: '', dom: '', fallbackDom: '<div>fallback</div>' })).text)
      .toContain('HTML (computed CSS inlined):\n```html\n<div>fallback</div>')
  })

  it('omits empty optional sections and labels the chip with the excerpt', () => {
    const result = pickedQuote(selection({ text: '\n  ', dom: '', fallbackDom: '' }))
    expect(result.text).toBe('\n  \n\n— `https://www.baidu.com/`\n— `div#u1`')
    expect(result.summary.label).toBe('div#u1')
    expect(result.summary.body).toBe('')
  })

  it('falls back to the URL when the page has no title', () => {
    expect(pickedQuote(selection({ title: '' })).summary.title).toBe('https://www.baidu.com/')
  })

  it('leaves the composer untouched when no screenshot was requested', () => {
    const create = vi.fn(() => [])
    const release = vi.fn()
    const actions = inputActions()
    applyPickedScreenshot(selection(), actions, create, release)
    expect(create).not.toHaveBeenCalled()
    expect(actions.addAttachments).not.toHaveBeenCalled()
    expect(release).not.toHaveBeenCalled()
  })

  it('adds one image draft for a requested screenshot', () => {
    const create = vi.fn((_file: File) => ['draft-1' as DraftAttachmentId])
    const release = vi.fn()
    const actions = inputActions()
    applyPickedScreenshot(selection({
      screenshot: { data: new Uint8Array([1, 2, 3]), mime: 'image/png', width: 20, height: 10 },
    }), actions, create, release)
    expect(create).toHaveBeenCalledOnce()
    const file = create.mock.calls[0]![0] as File
    expect(file.name).toBe('page-block.png')
    expect(file.type).toBe('image/png')
    expect(actions.addAttachments).toHaveBeenCalledWith(['draft-1'])
    expect(release).not.toHaveBeenCalled()
  })

  it('releases drafts the composer refuses and leaves empty draft lists alone', () => {
    const release = vi.fn()
    const refused = inputActions(vi.fn(() => false))
    applyPickedScreenshot(selection({
      screenshot: { data: new Uint8Array([1]), mime: 'image/png', width: 1, height: 1 },
    }), refused, () => ['draft-2' as DraftAttachmentId], release)
    expect(release).toHaveBeenCalledWith(['draft-2'])

    const empty = inputActions()
    applyPickedScreenshot(selection({
      screenshot: { data: new Uint8Array([1]), mime: 'image/png', width: 1, height: 1 },
    }), empty, () => [], release)
    expect(empty.addAttachments).not.toHaveBeenCalled()
  })
})
