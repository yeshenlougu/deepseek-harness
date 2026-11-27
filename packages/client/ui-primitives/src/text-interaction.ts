/** Area-local text gestures, action ownership, dismissal, and content-relative placement. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { readTextSelection, selectedText } from './text-selection.ts'
import type { TextSelection } from './text-selection.ts'
import type { QuoteSummary } from './QuotePreview.tsx'

/** Browser gesture offered to text interaction consumers. */
export type TextInteractionTrigger = 'selection' | 'contextmenu'

/** Synchronous browser gesture; reading text does not imply source-data offsets. */
export interface TextInteractionGesture {
  readonly trigger: TextInteractionTrigger
  readonly hasSelection: boolean
  readonly readText: () => string | null
  /** Cancel the originating browser event during dispatch only. */
  readonly preventDefault: () => void
}

/** Area-local actions provided to the currently selected plugin component. */
export interface TextInteractionSurface {
  readonly trigger: TextInteractionTrigger
  readonly dismiss: () => void
  readonly readText: () => string | null
  readonly clearSelection: () => void
  /** @returns the compact composer presentation of the current quote; the text stays model-visible. */
  readonly readSummary?: () => QuoteSummary | undefined
  /** Insert the composed text verbatim instead of a quote node; used where source visibility matters. */
  readonly plainText?: boolean
}

/**
 * Build the model-visible quote text of one admitted selection.
 *
 * The area owns any source annotation because only it knows where its content
 * came from. Returning the excerpt unchanged quotes it exactly as selected.
 */
export type TextQuoteComposer = (excerpt: string, selection: TextSelection) => string

/**
 * Build the compact composer presentation of one admitted selection.
 *
 * The summary never reaches the model; it replaces the long inline excerpt with
 * a short label and popover details while the composed text stays the quote.
 */
export type TextQuoteSummaryComposer = (excerpt: string, selection: TextSelection) => QuoteSummary | undefined

/** Browser event that offers a selection owned by an area-independent document, such as an iframe. */
export const EXTERNAL_TEXT_SELECTION_EVENT = 'dsh-external-text-selection'

/** One selection anchor in viewport coordinates. */
export interface ExternalQuoteRect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

/** An area-independent selection, already composed into its model-visible quote text. */
export interface ExternalQuoteSelection {
  /** Complete quote text; empty clears the open external surface. */
  readonly text: string
  /** First visible selection rect in viewport coordinates. */
  readonly rect: ExternalQuoteRect
  /** Optional compact composer presentation. */
  readonly summary?: QuoteSummary
}

/** Current area-owned surface and its actions. */
export interface TextInteractionBinding extends Omit<TextInteractionSurface, 'trigger'> {
  readonly active: { readonly id: string; readonly trigger: TextInteractionTrigger } | null
  /** The binding always answers; areas without a summary return undefined. */
  readonly readSummary: () => QuoteSummary | undefined
  /**
   * Admit a selection that did not come from this document's own selection.
   * @param selection - composed quote text and its anchor in viewport coordinates.
   * @returns whether a registered interaction opened its surface.
   */
  readonly openExternal: (selection: ExternalQuoteSelection) => boolean
}

type Target = SelectionTarget | ContextMenuTarget | ExternalTarget

interface SelectionTarget {
  readonly kind: 'selection'
  readonly source: HTMLElement
  readonly selection: TextSelection
  readonly text: string
  readonly point: null
}

interface ContextMenuTarget {
  readonly kind: 'contextmenu'
  readonly source: HTMLElement
  readonly selection: TextSelection | null
  readonly text: string | null
  readonly point: { readonly x: number; readonly y: number }
}

interface ExternalTarget {
  readonly kind: 'external'
  readonly text: string
  readonly anchor: ExternalQuoteRect
  readonly summary?: QuoteSummary
}

interface Bounds { left: number; top: number; right: number; bottom: number }

function rectBounds(rect: DOMRect): Bounds {
  return { left: rect.left, top: rect.top, right: rect.left + rect.width, bottom: rect.top + rect.height }
}

function intersects(a: Bounds, b: Bounds): boolean {
  return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom
}

function sameRange(a: Range | null, b: Range | null): boolean {
  return a === b || (a !== null && b !== null && a.startContainer === b.startContainer
    && a.startOffset === b.startOffset && a.endContainer === b.endContainer && a.endOffset === b.endOffset)
}

/**
 * Recognize the detail of an external selection event.
 * @param value - untrusted event detail.
 * @returns whether it carries quote text, one finite viewport rect, and a well-formed optional summary.
 */
function isExternalQuoteSelection(value: unknown): value is ExternalQuoteSelection {
  if (typeof value !== 'object' || value === null) return false
  if (!('text' in value) || typeof value.text !== 'string') return false
  if (!('rect' in value) || typeof value.rect !== 'object' || value.rect === null) return false
  const rect = value.rect
  if (!('left' in rect) || !('top' in rect) || !('right' in rect) || !('bottom' in rect)) return false
  if ('summary' in value && value.summary !== undefined && !isQuoteSummary(value.summary)) return false
  return [rect.left, rect.top, rect.right, rect.bottom]
    .every(number => typeof number === 'number' && Number.isFinite(number))
}

/**
 * Recognize a compact quote summary supplied by an area.
 * @param value - untrusted summary value.
 * @returns whether it carries the required readable fields.
 */
function isQuoteSummary(value: unknown): value is QuoteSummary {
  if (typeof value !== 'object' || value === null) return false
  if (!('label' in value) || typeof value.label !== 'string') return false
  if (!('title' in value) || typeof value.title !== 'string') return false
  if (!('body' in value) || typeof value.body !== 'string') return false
  return !('detail' in value) || value.detail === undefined || typeof value.detail === 'string'
}

function available(root: HTMLElement, target: Target): boolean {
  if (target.kind === 'external') return root.isConnected && target.text.trim() !== ''
  if (!root.isConnected || !root.contains(target.source) || !target.source.hasAttribute('data-text-interaction-source')) return false
  const view = root.ownerDocument.defaultView
  /* v8 ignore if -- Mounted browser content always has an owner window. */
  if (view === null) return false
  for (let node: HTMLElement | null = target.source; node !== null; node = node.parentElement) {
    const style = view.getComputedStyle(node)
    if (node.hidden || node.inert || node.hasAttribute('data-text-interaction-exclude')
      || style.display === 'none' || style.visibility === 'hidden') return false
  }
  return target.selection === null || (target.source.contains(target.selection.range.startContainer)
    && target.source.contains(target.selection.range.endContainer) && selectedText(target.selection) === target.text)
}

function composerSeat(root: HTMLElement): HTMLElement | null {
  return root.closest('[data-conversation-scroll]')?.querySelector<HTMLElement>('[data-composer-seat]') ?? null
}

function visibleBounds(root: HTMLElement, source: HTMLElement, view: Window): Bounds {
  const rootRect = rectBounds(root.getBoundingClientRect())
  const bounds: Bounds = {
    left: Math.max(0, rootRect.left), right: Math.min(view.innerWidth, rootRect.right), top: 0, bottom: view.innerHeight,
  }
  for (let node: HTMLElement | null = source; node !== null; node = node.parentElement) {
    const style = view.getComputedStyle(node)
    const rect = rectBounds(node.getBoundingClientRect())
    if (/(auto|scroll|hidden|clip)/u.test(style.overflowX)) {
      bounds.left = Math.max(bounds.left, rect.left)
      bounds.right = Math.min(bounds.right, rect.right)
    }
    if (/(auto|scroll|hidden|clip)/u.test(style.overflowY)) {
      bounds.top = Math.max(bounds.top, rect.top)
      bounds.bottom = Math.min(bounds.bottom, rect.bottom)
    }
  }
  const composer = composerSeat(root)?.getBoundingClientRect()
  if (composer !== undefined && composer.height > 0
    && composer.right > bounds.left && composer.left < bounds.right) {
    bounds.bottom = Math.min(bounds.bottom, composer.top)
  }
  return bounds
}

/**
 * Own text interactions for one positioned content area and its local surface.
 * @param rootRef - existing content element with position: relative.
 * @param surfaceRef - absolute surface inside that element; only the selected Slot consumer is mounted.
 * @param dispatchInteraction - framework-injected plugin gesture dispatch.
 * @param registeredIds - live registered owners used to dismiss removed plugins.
 * @param composeQuote - optional source-aware text for the admitted excerpt; omitted quotes it verbatim.
 * @param composeSummary - optional compact composer presentation; it never reaches the model.
 * @returns current owner and area-local selection actions.
 */
export function useTextInteraction(
  rootRef: RefObject<HTMLElement>, surfaceRef: RefObject<HTMLElement>,
  dispatchInteraction: (gesture: TextInteractionGesture) => string | null,
  registeredIds: readonly string[],
  composeQuote?: TextQuoteComposer,
  composeSummary?: TextQuoteSummaryComposer,
): TextInteractionBinding {
  const target = useRef<Target | null>(null)
  const [active, setActive] = useState<TextInteractionBinding['active']>(null)
  const dismiss = useCallback(() => {
    target.current = null
    if (surfaceRef.current !== null) surfaceRef.current.style.visibility = 'hidden'
    setActive(null)
  }, [surfaceRef])
  useEffect(dismiss, [registeredIds, dispatchInteraction, dismiss])
  const readText = useCallback(() => {
    const root = rootRef.current
    const current = target.current
    if (root === null || current === null || !available(root, current)) return null
    if (current.kind === 'external') return current.text
    if (current.selection === null) return null
    const excerpt = selectedText(current.selection)
    /* v8 ignore if -- available() compared this projection with the captured excerpt. */
    if (excerpt === null) return null
    return composeQuote === undefined ? excerpt : composeQuote(excerpt, current.selection)
  }, [composeQuote, rootRef])
  const readSummary = useCallback((): QuoteSummary | undefined => {
    const current = target.current
    if (current === null) return undefined
    if (current.kind === 'external') return current.summary
    if (current.kind === 'selection') return composeSummary?.(current.text, current.selection)
    return undefined
  }, [composeSummary])
  const clearSelection = useCallback(() => { rootRef.current?.ownerDocument.getSelection()?.removeAllRanges() }, [rootRef])
  const openExternal = useCallback((selection: ExternalQuoteSelection): boolean => {
    const root = rootRef.current
    const next: ExternalTarget = {
      kind: 'external', text: selection.text, anchor: selection.rect,
      ...(selection.summary === undefined ? {} : { summary: selection.summary }),
    }
    if (root === null || !available(root, next)) return false
    const id = dispatchInteraction({
      trigger: 'selection', hasSelection: true,
      readText: () => selection.text,
      preventDefault: () => {},
    })
    if (id === null) return false
    target.current = next
    setActive({ id, trigger: 'selection' })
    return true
  }, [dispatchInteraction, rootRef])

  const place = useCallback(() => {
    const root = rootRef.current
    const surface = surfaceRef.current
    const current = target.current
    if (root === null || surface === null || current === null) return
    if (!available(root, current)) { dismiss(); return }
    const view = root.ownerDocument.defaultView
    /* v8 ignore if -- Mounted browser content always has an owner window. */
    if (view === null) return
    const visible = visibleBounds(root, current.kind === 'external' ? root : current.source, view)
    let anchor: Bounds | undefined
    if (current.kind === 'external') {
      anchor = current.anchor
    } else if (current.kind === 'contextmenu') {
      const sourceRect = current.source.getBoundingClientRect()
      const pointX = sourceRect.left + current.point.x - current.source.scrollLeft
      const pointY = sourceRect.top + current.point.y - current.source.scrollTop
      anchor = { left: pointX, right: pointX + 1, top: pointY, bottom: pointY + 1 }
    } else {
      const selectionRects = [...current.selection.range.getClientRects()]
      const fallback = current.selection.range.getBoundingClientRect()
      const rects = selectionRects.length === 0 ? [fallback] : selectionRects
      anchor = rects.map(rectBounds).find(rect => intersects(rect, visible))
    }
    if (anchor === undefined || !intersects(anchor, visible) || visible.right <= visible.left || visible.bottom <= visible.top) {
      surface.style.visibility = 'hidden'
      return
    }
    const gap = 8
    surface.style.maxWidth = `${visible.right - visible.left}px`
    surface.style.maxHeight = `${visible.bottom - visible.top}px`
    const size = surface.getBoundingClientRect()
    const centered = current.kind !== 'contextmenu'
    const x = centered
      ? (Math.max(anchor.left, visible.left) + Math.min(anchor.right, visible.right) - size.width) / 2
      : anchor.left
    const above = anchor.top - gap - size.height
    const below = anchor.bottom + gap
    const preferredY = centered && above >= visible.top ? above : below
    const left = Math.max(visible.left, Math.min(x, visible.right - size.width))
    const top = Math.max(visible.top, Math.min(preferredY, visible.bottom - size.height))
    const rootRect = root.getBoundingClientRect()
    const scaleX = root.offsetWidth === 0 ? 1 : rootRect.width / root.offsetWidth
    const scaleY = root.offsetHeight === 0 ? 1 : rootRect.height / root.offsetHeight
    surface.style.left = `${(left - rootRect.left) / scaleX - root.clientLeft + root.scrollLeft}px`
    surface.style.top = `${(top - rootRect.top) / scaleY - root.clientTop + root.scrollTop}px`
    surface.style.visibility = 'visible'
  }, [dismiss, rootRef, surfaceRef])

  // The surface's measured dimensions are needed after its Slot owner renders, before paint.
  useLayoutEffect(place, [active, place])
  useEffect(() => {
    const root = rootRef.current
    const surface = surfaceRef.current
    if (root === null || surface === null) return
    const document = root.ownerDocument
    const view = document.defaultView
    /* v8 ignore if -- Mounted browser content always has an owner window. */
    if (view === null) return
    let pointerSelecting = false
    let keyboardSelecting = false
    let selectionChangedDuringGesture = false
    let previousRange: Range | null = null
    let frame: number | undefined
    const schedulePlacement = (): void => {
      if (target.current === null || frame !== undefined) return
      frame = view.requestAnimationFrame(() => { frame = undefined; place() })
    }
    const dispatch = (trigger: TextInteractionTrigger, next: SelectionTarget | ContextMenuTarget, event: Event): void => {
      if (!available(root, next)) return
      const id = dispatchInteraction({
        trigger, hasSelection: next.selection !== null,
        readText: () => next.text,
        preventDefault: () => { event.preventDefault() },
      })
      if (id === null) return
      target.current = next
      setActive({ id, trigger })
    }
    const updateSelection = (event: Event): void => {
      if (pointerSelecting || keyboardSelecting) { selectionChangedDuringGesture = true; return }
      if (target.current?.kind === 'contextmenu') return
      if (target.current !== null && surface.contains(document.activeElement)) return
      if (target.current?.kind === 'external') {
        if (readTextSelection(root, document.getSelection()) === null) return
        dismiss()
      }
      const selection = readTextSelection(root, document.getSelection())
      const range = selection?.range ?? null
      if (!selectionChangedDuringGesture && sameRange(previousRange, range)) return
      selectionChangedDuringGesture = false
      previousRange = range?.cloneRange() ?? null
      dismiss()
      if (selection === null) return
      const text = selectedText(selection)
      if (text === null) return
      dispatch('selection', {
        kind: 'selection', source: selection.source,
        selection: { ...selection, range: selection.range.cloneRange() }, text, point: null,
      }, event)
    }
    const insideSurface = (event: Event): boolean => event.composedPath().includes(surface)
    const pointerDown = (event: PointerEvent): void => {
      if (insideSurface(event)) return
      const selection = document.getSelection()
      previousRange = selection?.rangeCount === 1 ? selection.getRangeAt(0).cloneRange() : null
      dismiss()
      selectionChangedDuringGesture = false
      pointerSelecting = event.button === 0 && event.target instanceof Node && root.contains(event.target)
    }
    const pointerUp = (event: PointerEvent): void => {
      if (!pointerSelecting) return
      pointerSelecting = false
      updateSelection(event)
    }
    const cancel = (): void => { pointerSelecting = false; keyboardSelecting = false; dismiss() }
    const keyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { cancel(); return }
      if (insideSurface(event) || !(event.target instanceof Node) || !root.contains(event.target)) return
      if (event.key === 'Shift' || event.shiftKey) { keyboardSelecting = true; dismiss() }
    }
    const keyUp = (event: KeyboardEvent): void => {
      if (!keyboardSelecting || (event.key !== 'Shift' && event.shiftKey)) return
      keyboardSelecting = false
      updateSelection(event)
    }
    const contextMenu = (event: MouseEvent): void => {
      if (insideSurface(event)) return
      const element = event.target instanceof Element ? event.target : null
      const source = element?.closest<HTMLElement>('[data-text-interaction-source]')
      if (source === undefined || source === null || !root.contains(source)
        || element?.closest('[data-text-interaction-exclude], button, input, textarea, [contenteditable="true"]')) return
      pointerSelecting = false
      dismiss()
      const selected = readTextSelection(root, document.getSelection())
      const keyboard = event.clientX === 0 && event.clientY === 0
      const inSelection = selected?.source === source && (keyboard || [...selected.range.getClientRects()].some(rect =>
        event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom))
      const selection = inSelection ? selected : null
      const bounds = source.getBoundingClientRect()
      dispatch('contextmenu', {
        kind: 'contextmenu', source,
        selection: selection === null ? null : { ...selection, range: selection.range.cloneRange() },
        text: selection === null ? null : selectedText(selection),
        point: {
          x: (keyboard ? 0 : event.clientX - bounds.left) + source.scrollLeft,
          y: (keyboard ? 0 : event.clientY - bounds.top) + source.scrollTop,
        },
      }, event)
    }
    document.addEventListener('selectionchange', updateSelection)
    document.addEventListener('pointerdown', pointerDown, true)
    document.addEventListener('pointerup', pointerUp)
    document.addEventListener('pointercancel', cancel)
    document.addEventListener('keydown', keyDown)
    document.addEventListener('keyup', keyUp)
    document.addEventListener('scroll', schedulePlacement, true)
    root.addEventListener('contextmenu', contextMenu)
    view.addEventListener('resize', schedulePlacement)
    view.addEventListener('blur', cancel)
    return () => {
      document.removeEventListener('selectionchange', updateSelection)
      document.removeEventListener('pointerdown', pointerDown, true)
      document.removeEventListener('pointerup', pointerUp)
      document.removeEventListener('pointercancel', cancel)
      document.removeEventListener('keydown', keyDown)
      document.removeEventListener('keyup', keyUp)
      document.removeEventListener('scroll', schedulePlacement, true)
      root.removeEventListener('contextmenu', contextMenu)
      view.removeEventListener('resize', schedulePlacement)
      view.removeEventListener('blur', cancel)
      if (frame !== undefined) view.cancelAnimationFrame(frame)
    }
  }, [dismiss, place, rootRef, surfaceRef, dispatchInteraction])
  useEffect(() => {
    const root = rootRef.current
    if (root === null) return
    const onExternal = (event: Event): void => {
      if (!(event instanceof CustomEvent) || !isExternalQuoteSelection(event.detail)) return
      if (event.detail.text.trim() === '') {
        if (target.current?.kind === 'external') dismiss()
        return
      }
      openExternal(event.detail)
    }
    root.addEventListener(EXTERNAL_TEXT_SELECTION_EVENT, onExternal)
    return () => root.removeEventListener(EXTERNAL_TEXT_SELECTION_EVENT, onExternal)
  }, [dismiss, openExternal, rootRef])
  useEffect(() => {
    const root = rootRef.current
    const surface = surfaceRef.current
    if (active === null || root === null || surface === null) return
    const view = root.ownerDocument.defaultView
    /* v8 ignore if -- Mounted browser content always has an owner window. */
    if (view === null) return
    let frame: number | undefined
    const schedule = (): void => {
      if (frame !== undefined) return
      frame = view.requestAnimationFrame(() => { frame = undefined; place() })
    }
    const resize = new ResizeObserver(schedule)
    resize.observe(root)
    resize.observe(surface)
    const composer = composerSeat(root)
    if (composer !== null) resize.observe(composer)
    const mutations = new MutationObserver((records) => {
      if (records.some(record => !surface.contains(record.target))) schedule()
    })
    mutations.observe(root, { childList: true, subtree: true, characterData: true, attributes: true })
    return () => {
      resize.disconnect()
      mutations.disconnect()
      if (frame !== undefined) view.cancelAnimationFrame(frame)
    }
  }, [active, place, rootRef, surfaceRef])
  return { active, dismiss, readText, clearSelection, readSummary, openExternal }
}
