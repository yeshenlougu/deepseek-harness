/** Isolated-world element picker for Sidebar browser guests; page scripts cannot reach it. */
import { ipcRenderer } from 'electron'
import { DESKTOP_IPC } from './ipc.ts'

const MAX_TEXT = 20000
const MAX_COMMENT = 4000
const MAX_SELECTOR = 2000
const CARD_WIDTH = 300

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

function ensureHost(): void {
  if (host !== undefined || document.documentElement === null) return
  host = document.createElement('div')
  host.setAttribute('data-dsh-picker', '')
  Object.assign(host.style, { position: 'fixed', inset: '0', zIndex: '2147483647', pointerEvents: 'none' })
  shadow = host.attachShadow({ mode: 'closed' })
  outline = document.createElement('div')
  Object.assign(outline.style, {
    position: 'fixed', display: 'none', boxSizing: 'border-box', border: '1.5px solid #3b82f6',
    background: 'rgba(59, 130, 246, 0.16)', borderRadius: '3px', pointerEvents: 'none',
  })
  label = document.createElement('div')
  Object.assign(label.style, {
    position: 'fixed', display: 'none', maxWidth: '70vw', padding: '2px 6px', overflow: 'hidden',
    borderRadius: '3px', background: '#1d4ed8', color: '#fff', font: '12px/1.4 ui-monospace, monospace',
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

/** @param block - block the reader picked. */
function openCard(block: Element): void {
  if (shadow === undefined) return
  commenting = true
  highlight(block)
  const panel = document.createElement('div')
  Object.assign(panel.style, {
    position: 'fixed', width: `${CARD_WIDTH}px`, padding: '10px', pointerEvents: 'auto', color: '#111',
    background: '#fff', border: '1px solid #d4d4d8', borderRadius: '8px',
    boxShadow: '0 10px 30px rgba(0, 0, 0, 0.2)', font: '13px/1.5 system-ui, sans-serif',
  })
  const heading = document.createElement('div')
  heading.textContent = `评价 ${label?.textContent ?? ''}`
  Object.assign(heading.style, { marginBottom: '6px', fontWeight: '600' })
  const area = document.createElement('textarea')
  Object.assign(area.style, {
    width: '100%', minHeight: '66px', boxSizing: 'border-box', padding: '6px',
    border: '1px solid #c9c9cf', borderRadius: '5px', font: 'inherit', resize: 'vertical',
  })
  area.placeholder = '评价（必填）'
  const actions = document.createElement('div')
  Object.assign(actions.style, { display: 'flex', justifyContent: 'flex-end', gap: '6px', marginTop: '8px' })
  const reject = document.createElement('button')
  reject.type = 'button'
  reject.textContent = '取消'
  Object.assign(reject.style, { padding: '3px 10px', border: '1px solid #c9c9cf', borderRadius: '5px', background: '#fff', cursor: 'pointer' })
  const confirm = document.createElement('button')
  confirm.type = 'button'
  confirm.textContent = '引用'
  confirm.disabled = true
  Object.assign(confirm.style, { padding: '3px 10px', border: '0', borderRadius: '5px', background: '#1d4ed8', color: '#fff', cursor: 'pointer' })
  area.addEventListener('input', () => { confirm.disabled = area.value.trim() === '' })
  reject.addEventListener('click', () => { closeCard() })
  confirm.addEventListener('click', () => {
    const comment = area.value.trim().slice(0, MAX_COMMENT)
    if (comment === '') return
    ipcRenderer.send(DESKTOP_IPC.browserPickerPicked, {
      url: location.href, title: document.title, selector: selectorOf(block), text: textOf(block), comment,
    })
    closeCard()
  })
  actions.append(reject, confirm)
  panel.append(heading, area, actions)
  shadow.append(panel)
  card = panel
  const place = (): void => {
    if (card !== panel) return
    const rect = block.getBoundingClientRect()
    const left = Math.min(Math.max(8, rect.right + 8), Math.max(8, innerWidth - CARD_WIDTH - 8))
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
