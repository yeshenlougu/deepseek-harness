/** Isolated-world element picker for Sidebar browser guests; page scripts cannot reach it. */
import { ipcRenderer } from 'electron'
import { DESKTOP_IPC } from './ipc.ts'

const MAX_TEXT = 20000
const MAX_COMMENT = 4000
const MAX_SELECTOR = 2000
const CARD_WIDTH = 320

/** Colors that follow the page's color scheme without reading application tokens. */
interface Palette {
  readonly surface: string
  readonly text: string
  readonly muted: string
  readonly border: string
  readonly field: string
  readonly accent: string
  readonly accentText: string
  readonly shadow: string
  readonly outline: string
  readonly fill: string
}

/** @returns the surface and accent palette for the current page color scheme. */
function palette(): Palette {
  const dark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches
  return dark
    ? {
      surface: '#1f1f22', text: '#f4f4f5', muted: '#a1a1aa', border: '#3f3f46', field: '#18181b',
      accent: '#3b82f6', accentText: '#ffffff', shadow: '0 12px 32px rgba(0, 0, 0, 0.45)',
      outline: '#60a5fa', fill: 'rgba(96, 165, 250, 0.18)',
    }
    : {
      surface: '#ffffff', text: '#18181b', muted: '#52525b', border: '#d4d4d8', field: '#ffffff',
      accent: '#2563eb', accentText: '#ffffff', shadow: '0 12px 32px rgba(24, 24, 27, 0.18)',
      outline: '#3b82f6', fill: 'rgba(59, 130, 246, 0.14)',
    }
}

let host: HTMLDivElement | undefined
let shadow: ShadowRoot | undefined
let outline: HTMLDivElement | undefined
let label: HTMLDivElement | undefined
let card: HTMLDivElement | undefined
let target: Element | undefined
let active = false
let commenting = false
let positionCard: (() => void) | undefined

/** @param element - hovered element. @returns its CSS escape, or a conservative fallback. */
function escape(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/[^a-zA-Z0-9_-]/gu, '\\$&')
}

/** @param element - hovered element. @returns its nearest block container. */
function blockOf(element: Element): Element {
  let node: Element | null = element
  while (node !== null && node !== document.documentElement) {
    const display = getComputedStyle(node).display
    if (/^(block|flow-root|flex|grid|table|table-cell|list-item)$/u.test(display)) return node
    node = node.parentElement
  }
  return element
}

/** @param element - selected block. @returns a bounded CSS selector path. */
function selectorOf(element: Element): string {
  const parts: string[] = []
  let node: Element | null = element
  while (node !== null && node !== document.documentElement && parts.length < 8) {
    const current: Element = node
    const tag = current.tagName.toLowerCase()
    if (current.id !== '') {
      parts.unshift(`${tag}#${escape(current.id)}`)
      break
    }
    const className = current.classList.item(0)
    let index = ''
    const container: Element | null = current.parentElement
    if (container !== null) {
      const same: Element[] = [...container.children].filter(child => child.tagName === current.tagName)
      if (same.length > 1) index = `:nth-of-type(${same.indexOf(current) + 1})`
    }
    parts.unshift(`${tag}${className === null ? '' : `.${escape(className)}`}${index}`)
    node = container
  }
  return parts.join(' > ').slice(0, MAX_SELECTOR)
}

/** @param block - selected block. @returns its visible text. */
function textOf(block: Element): string {
  const text = block instanceof HTMLElement ? block.innerText : block.textContent ?? ''
  return text.trim().slice(0, MAX_TEXT)
}

/** @param block - selected block. @returns a bounded, human-readable style summary. */
function styleSummary(block: Element): string {
  const style = getComputedStyle(block)
  const rect = block.getBoundingClientRect()
  const parts = [`box ${Math.round(rect.width)}x${Math.round(rect.height)}`]
  for (const property of [
    'display', 'position', 'color', 'background-color', 'font-family', 'font-size', 'font-weight',
    'line-height', 'margin', 'padding', 'border', 'border-radius', 'gap', 'flex-direction',
    'align-items', 'justify-content', 'text-align', 'box-shadow', 'overflow',
  ]) {
    const value = style.getPropertyValue(property)
    if (value !== '') parts.push(`${property}: ${value}`)
  }
  return parts.join('; ').slice(0, 1600)
}

/** @param block - selected block. @returns the visible portion of its viewport rectangle, or undefined off screen. */
function visibleRect(block: Element): { x: number; y: number; width: number; height: number } | undefined {
  const rect = block.getBoundingClientRect()
  const x = Math.max(0, rect.left)
  const y = Math.max(0, rect.top)
  const width = Math.min(rect.width, innerWidth - x)
  const height = Math.min(rect.height, innerHeight - y)
  return width <= 0 || height <= 0 ? undefined : { x, y, width, height }
}

function ensureHost(): void {
  if (host !== undefined || document.documentElement === null) return
  const colors = palette()
  host = document.createElement('div')
  host.setAttribute('data-dsh-picker', '')
  Object.assign(host.style, { position: 'fixed', inset: '0', zIndex: '2147483647', pointerEvents: 'none' })
  shadow = host.attachShadow({ mode: 'closed' })
  outline = document.createElement('div')
  Object.assign(outline.style, {
    position: 'fixed', display: 'none', boxSizing: 'border-box', border: `1.5px solid ${colors.outline}`,
    background: colors.fill, borderRadius: '3px', pointerEvents: 'none',
  })
  label = document.createElement('div')
  Object.assign(label.style, {
    position: 'fixed', display: 'none', maxWidth: '70vw', padding: '2px 6px', overflow: 'hidden',
    borderRadius: '3px', background: colors.accent, color: colors.accentText,
    font: '12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace',
    textOverflow: 'ellipsis', whiteSpace: 'nowrap', pointerEvents: 'none',
  })
  shadow.append(outline, label)
  document.documentElement.append(host)
}

/** @param element - element to outline and name. */
function highlight(element: Element): void {
  if (outline === undefined || label === undefined) return
  const rect = element.getBoundingClientRect()
  Object.assign(outline.style, {
    display: 'block', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`,
  })
  const className = element.classList.item(0)
  const tag = element.tagName.toLowerCase()
  label.textContent = className === null ? tag : `${tag}.${className}`
  Object.assign(label.style, {
    display: 'block',
    left: `${Math.max(0, rect.left)}px`,
    top: `${rect.top >= 22 ? rect.top - 20 : rect.top + rect.height + 4}px`,
  })
}

function closeCard(): void {
  card?.remove()
  card = undefined
  positionCard = undefined
  commenting = false
}

/** Remove the hover outline and name so a screenshot captures the page, not the picker. */
function clearHighlight(): void {
  if (outline !== undefined) outline.style.display = 'none'
  if (label !== undefined) label.style.display = 'none'
}

/** @param block - block the reader picked. */
function openCard(block: Element): void {
  if (shadow === undefined) return
  const colors = palette()
  commenting = true
  highlight(block)
  const panel = document.createElement('div')
  Object.assign(panel.style, {
    position: 'fixed', width: `${CARD_WIDTH}px`, maxWidth: 'calc(100vw - 16px)', maxHeight: 'calc(100vh - 16px)',
    overflow: 'auto', padding: '12px', pointerEvents: 'auto', color: colors.text,
    background: colors.surface, border: `1px solid ${colors.border}`, borderRadius: '10px',
    boxShadow: colors.shadow, font: '13px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif',
  })
  const heading = document.createElement('div')
  heading.textContent = `评价 ${label?.textContent ?? ''}`
  Object.assign(heading.style, { marginBottom: '8px', fontWeight: '600' })
  const area = document.createElement('textarea')
  Object.assign(area.style, {
    width: '100%', minHeight: '76px', boxSizing: 'border-box', padding: '8px', color: colors.text,
    background: colors.field, border: `1px solid ${colors.border}`, borderRadius: '6px',
    font: 'inherit', resize: 'vertical', outline: 'none',
  })
  area.placeholder = '评价（必填）'
  area.addEventListener('focus', () => {
    area.style.borderColor = colors.accent
    area.style.boxShadow = `0 0 0 3px ${colors.fill}`
  })
  area.addEventListener('blur', () => { area.style.borderColor = colors.border; area.style.boxShadow = 'none' })
  const options = document.createElement('label')
  Object.assign(options.style, {
    display: 'flex', alignItems: 'center', gap: '6px', marginTop: '8px', color: colors.muted,
    font: '12px/1.4 inherit', cursor: 'pointer', userSelect: 'none',
  })
  const screenshot = document.createElement('input')
  screenshot.type = 'checkbox'
  screenshot.checked = false
  options.append(screenshot, document.createTextNode('附带截图'))
  const actions = document.createElement('div')
  Object.assign(actions.style, { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '10px' })
  const reject = document.createElement('button')
  reject.type = 'button'
  reject.textContent = '取消'
  Object.assign(reject.style, {
    padding: '4px 12px', border: `1px solid ${colors.border}`, borderRadius: '6px',
    background: 'transparent', color: colors.muted, cursor: 'pointer', font: 'inherit',
  })
  const confirm = document.createElement('button')
  confirm.type = 'button'
  confirm.textContent = '引用'
  confirm.disabled = true
  Object.assign(confirm.style, {
    padding: '4px 12px', border: '0', borderRadius: '6px', background: colors.accent,
    color: colors.accentText, cursor: 'pointer', font: 'inherit', opacity: '0.5',
  })
  area.addEventListener('input', () => {
    confirm.disabled = area.value.trim() === ''
    confirm.style.opacity = confirm.disabled ? '0.5' : '1'
  })
  reject.addEventListener('click', () => { closeCard() })
  confirm.addEventListener('click', () => {
    const comment = area.value.trim().slice(0, MAX_COMMENT)
    if (comment === '') return
    const rect = visibleRect(block)
    closeCard()
    clearHighlight()
    ipcRenderer.send(DESKTOP_IPC.browserPickerPicked, {
      url: location.href, title: document.title, selector: selectorOf(block), text: textOf(block), comment,
      dom: block.outerHTML.slice(0, 4000), styles: styleSummary(block),
      capture: screenshot.checked && rect !== undefined,
      ...(rect === undefined ? {} : { rect }),
    })
  })
  actions.append(reject, confirm)
  panel.append(heading, area, options, actions)
  shadow.append(panel)
  card = panel
  const place = (): void => {
    if (card !== panel) return
    const rect = block.getBoundingClientRect()
    const left = Math.min(Math.max(8, rect.right + 8), Math.max(8, innerWidth - panel.offsetWidth - 8))
    const top = Math.min(Math.max(8, rect.top), Math.max(8, innerHeight - panel.offsetHeight - 8))
    Object.assign(panel.style, { left: `${left}px`, top: `${top}px` })
  }
  positionCard = place
  place()
  area.focus()
}

/** @param event - pointer event. @returns the page element under the pointer. */
function hit(event: MouseEvent): Element | undefined {
  const element = document.elementFromPoint(event.clientX, event.clientY)
  if (element === null || element === host || element.closest('[data-dsh-picker]') !== null) return undefined
  return element
}

function onMove(event: MouseEvent): void {
  if (commenting) return
  const element = hit(event)
  if (element === undefined) return
  target = element
  highlight(element)
}

function onClick(event: MouseEvent): void {
  if (host !== undefined && event.composedPath().includes(host)) return
  event.preventDefault()
  event.stopImmediatePropagation()
  if (commenting) return
  const element = hit(event)
  if (element === undefined) return
  openCard(blockOf(element))
}

function onKey(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopImmediatePropagation()
  if (commenting) closeCard()
  else stop(true)
}

function onScroll(): void {
  if (commenting) positionCard?.()
  else if (target !== undefined && target.isConnected) highlight(target)
}

function start(): void {
  if (active) return
  active = true
  ensureHost()
  document.addEventListener('mousemove', onMove, true)
  document.addEventListener('click', onClick, true)
  document.addEventListener('keydown', onKey, true)
  window.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', onScroll)
}

/** @param notify - whether the page ended the picker itself rather than the app disabling it. */
function stop(notify: boolean): void {
  if (!active) return
  active = false
  closeCard()
  document.removeEventListener('mousemove', onMove, true)
  document.removeEventListener('click', onClick, true)
  document.removeEventListener('keydown', onKey, true)
  window.removeEventListener('scroll', onScroll, true)
  window.removeEventListener('resize', onScroll)
  host?.remove()
  host = undefined
  shadow = undefined
  outline = undefined
  label = undefined
  target = undefined
  if (notify) ipcRenderer.send(DESKTOP_IPC.browserPickerStopped, {})
}

ipcRenderer.on(DESKTOP_IPC.browserPickerSet, (_event, enabled: unknown) => {
  if (enabled === true) start()
  else stop(false)
})
