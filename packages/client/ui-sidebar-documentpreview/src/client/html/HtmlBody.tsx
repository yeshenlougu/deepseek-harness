/** Static or interactive HTML in an opaque iframe, without parent application access. */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { EXTERNAL_TEXT_SELECTION_EVENT, formatQuoteCitation } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { parseFileAddress } from '@deepseek-ai/dsh-util-workspace-path'
import type { DocumentPreviewProps } from '../document/contract.ts'
import { LoadingIndicator } from '../LoadingIndicator.tsx'
import { createHtmlDocument } from './bootstrap.ts'
import { createBasicHtmlDocument } from './basic-document.ts'
import { packHtml } from './pack.ts'
import { createReadHtmlRelative } from './read-relative.ts'
import type { ReadHtmlRelated } from './read-relative.ts'
import type {} from './locales.ts'
import css from './HtmlBody.module.css'

/** Standard document inputs plus this renderer's dictionary. */
export type HtmlBodyProps = DocumentPreviewProps & PropsLocale<'documentHtml'> & InjectFace<HtmlBodyInjected>

/** Related-file reader and accepted preview mode supplied by the plugin. */
export interface HtmlBodyInjected {
  hooks: { interactivePreview: ObservableSnapshot<boolean> }
  /** Ordinary Remote callback bound by this renderer's Slot inject. */
  readonly readRelated: ReadHtmlRelated
}

type FrameInput = Pick<HtmlBodyProps, 'resourceAddress' | 'readRelated' | 'addResource' | 'setResources'> & {
  readonly data: Uint8Array<ArrayBuffer>
  readonly signal: AbortSignal
  readonly frameName: string
}

type FrameState = Pick<FrameInput, 'data' | 'readRelated'> & { readonly url: string | undefined }

/** One selection rect relayed from the sandboxed document. */
interface QuoteRect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

/** One selection message relayed from the sandboxed document. */
interface QuoteMessage {
  readonly dshQuote: true
  readonly text: string
  readonly rects: readonly QuoteRect[]
}

/** @param value - untrusted relay value. @returns whether it is one finite selection rect. */
function isQuoteRect(value: unknown): value is QuoteRect {
  if (typeof value !== 'object' || value === null) return false
  if (!('left' in value) || !('top' in value) || !('right' in value) || !('bottom' in value)) return false
  return [value.left, value.top, value.right, value.bottom]
    .every(number => typeof number === 'number' && Number.isFinite(number))
}

/** @param value - untrusted postMessage payload. @returns whether it is a quote selection relay. */
function isQuoteMessage(value: unknown): value is QuoteMessage {
  if (typeof value !== 'object' || value === null) return false
  if (!('dshQuote' in value) || value.dshQuote !== true) return false
  if (!('text' in value) || typeof value.text !== 'string') return false
  if (!('rects' in value) || !Array.isArray(value.rects)) return false
  return value.rects.every(isQuoteRect)
}

/** @param path - file path. @returns its final segment. */
function basename(path: string): string {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return path.slice(index + 1) || path
}

/** @param text - selected text. @returns its first non-empty line, bounded for a composer chip. */
function firstLine(text: string): string {
  return (text.split('\n').find(line => line.trim() !== '') ?? '').trim().slice(0, 120)
}

/** One mounted file owns its root Blob; replacing content also replaces the browsing context. */
function HtmlFrame({ data, resourceAddress, readRelated, addResource, setResources, signal, frameName, t }: FrameInput & { t: HtmlBodyProps['t'] }): ReactNode {
  const [frame, setFrame] = useState<FrameState>()
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const quotePath = parseFileAddress(resourceAddress)?.path ?? resourceAddress
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const element = frameRef.current
      if (element === null || event.source !== element.contentWindow || !isQuoteMessage(event.data)) return
      const bounds = element.getBoundingClientRect()
      const first = event.data.rects[0]
      const rect = first === undefined
        ? { left: bounds.left, top: bounds.top, right: bounds.left, bottom: bounds.top }
        : {
          left: bounds.left + first.left, top: bounds.top + first.top,
          right: bounds.left + first.right, bottom: bounds.top + first.bottom,
        }
      const text = event.data.text === ''
        ? ''
        : `${event.data.text}\n\n${formatQuoteCitation(quotePath)}`
      const summary = event.data.text === ''
        ? undefined
        : {
          label: firstLine(event.data.text) === '' ? basename(quotePath) : firstLine(event.data.text),
          title: quotePath, body: '',
        }
      element.dispatchEvent(new CustomEvent(EXTERNAL_TEXT_SELECTION_EVENT, {
        bubbles: true, detail: { text, rect, ...(summary === undefined ? {} : { summary }) },
      }))
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [quotePath])
  useEffect(() => {
    const controller = new AbortController()
    const resources = new Set<string>()
    const readRelative = createReadHtmlRelative(readRelated, resourceAddress, signal, (address) => {
      resources.add(address)
      addResource(address)
    })
    let url: string | undefined
    void (async () => {
      try {
        const bundle = await packHtml(data, readRelative, controller.signal)
        controller.signal.throwIfAborted()
        const html = createHtmlDocument(bundle)
        url = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
        setFrame({ data, readRelated, url })
      } catch {
        if (!controller.signal.aborted) setFrame({ data, readRelated, url: undefined })
      } finally {
        if (!controller.signal.aborted && !signal.aborted) setResources([...resources])
      }
    })()
    return () => {
      controller.abort()
      if (url !== undefined) URL.revokeObjectURL(url)
    }
  }, [data, readRelated, resourceAddress, addResource, setResources, signal])

  if (frame?.data !== data || frame.readRelated !== readRelated) {
    return <LoadingIndicator label={t('loading')} />
  }
  if (frame.url === undefined) return <p className={css.status} role="alert">{t('failed')}</p>
  return <iframe ref={frameRef} key={frame.url} name={frameName} className={css.frame} src={frame.url} sandbox="allow-scripts" title={t('frame')} data-html-preview />
}

/**
 * Render complete HTML with the standard file and tab hooks.
 * @param props - document bytes, hooks, related-file reader and locale.
 * @returns an isolated HTML document, or nothing for text delivery.
 */
export function HtmlBody({
  content, resourceAddress, readRelated, useTabInfo, useInteractivePreview, addResource, setResources, t,
}: HtmlBodyProps): ReactNode {
  const interactivePreview = useInteractivePreview(value => value)
  const { tab } = useTabInfo()
  useEffect(() => {
    if (!interactivePreview) setResources([])
  }, [interactivePreview, setResources])
  if (content.kind !== 'bytes') return null
  const frameName = `dsh-sidebar-html-${tab.id}`
  if (!interactivePreview) return <BasicHtmlFrame data={content.data} frameName={frameName} t={t} />
  return <HtmlFrame key={resourceAddress} data={content.data} resourceAddress={resourceAddress}
    readRelated={readRelated} signal={tab.signal} frameName={frameName} addResource={addResource} setResources={setResources} t={t} />
}

/** Static preview mounts a separate browsing context so a mode change retires running scripts. */
function BasicHtmlFrame({ data, frameName, t }: Pick<FrameInput, 'data' | 'frameName'> & { t: HtmlBodyProps['t'] }): ReactNode {
  const html = useMemo(() => {
    try {
      return createBasicHtmlDocument(data)
    } catch {
      // Malformed UTF-8 files cannot produce a document.
      return undefined
    }
  }, [data])
  if (html === undefined) return <p className={css.status} role="alert">{t('failed')}</p>
  return <iframe name={frameName} className={css.frame} srcDoc={html} sandbox="" title={t('frame')} data-html-preview />
}
