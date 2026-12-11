/** Carrier-neutral page navigation and observable state. */
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { BrowserTarget } from './url.ts'

/** A loading failure, optionally carrying the underlying browser's diagnostic. */
export interface BrowserLoadError {
  readonly code: number | undefined
  readonly description: string | undefined
}

/** State consumed by common browser chrome, without DOM or carrier identifiers. */
export interface BrowserFrameState {
  readonly target: BrowserTarget | undefined
  readonly address: 'empty' | 'requested' | 'observed' | 'unknown'
  readonly loading: boolean
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  readonly error: BrowserLoadError | undefined
  /** Undefined when this provider does not expose a sandbox control. */
  readonly sandboxEnabled: boolean | undefined
  /** Undefined when this provider has no element picker. */
  readonly pickerEnabled: boolean | undefined
}

/** Optional iframe policy control, not an Electron process-sandbox switch. */
export interface BrowserSandboxControl {
  /** @param enabled - whether the provider's embedding sandbox is enforced. */
  setEnabled(enabled: boolean): void
}

/** One block the reader picked in a guest page. */
export interface BrowserPickedSelection {
  /** Visible text of the selected block. */
  readonly text: string
  /** CSS selector path of the selected block. */
  readonly selector: string
  /** Page address at pick time. */
  readonly url: string
  /** Page title at pick time. */
  readonly title: string
  /** The reader's required evaluation of the block. */
  readonly comment: string
  /** Bounded HTML source with original classes and no injected styles. */
  readonly dom: string
  /** Bounded HTML source with computed CSS inlined, used when the debugger is unavailable. */
  readonly fallbackDom: string
  /** Matched author CSS rules captured through CDP; absent when unavailable. */
  readonly css?: string
  /** Optional capture requested from the comment card. */
  readonly screenshot?: { readonly data: Uint8Array; readonly mime: 'image/png'; readonly width: number; readonly height: number }
}

/** Element-picker control for a provider whose guest can run the page-side picker. */
export interface BrowserPickerControl {
  /** @param enabled - whether the guest should accept block picks. */
  setEnabled(enabled: boolean): void
  /** @param listener - consumer of one approved pick. @returns unsubscribe callback. */
  onPicked(listener: (selection: BrowserPickedSelection) => void): () => void
  /** @param listener - consumer of a picker the page ended itself. @returns unsubscribe callback. */
  onStopped(listener: () => void): () => void
}

/** Navigation owns page lifetime; mounting and hiding belong to BrowserPresentation. */
export interface BrowserFrame extends HostObservable<BrowserFrameState> {
  readonly sandbox?: BrowserSandboxControl
  readonly picker?: BrowserPickerControl
  /** @param target - validated HTTP(S) address; loading failures are published in state. */
  loadUrl(target: BrowserTarget): void
  /** Move backward when the provider reports an available entry. */
  goBack(): void
  /** Move forward when the provider reports an available entry. */
  goForward(): void
  /** Reload the current address without creating a new history entry. */
  reload(): void
  /** @returns after the page, listeners and pending initialization have been released; repeated calls join disposal. */
  dispose(): Promise<void>
}

/**
 * Create idle navigation state without a page target.
 * @returns state before any page has been requested.
 */
export function emptyBrowserFrame(): BrowserFrameState {
  return { target: undefined, address: 'empty', loading: false, canGoBack: false, canGoForward: false,
    error: undefined, sandboxEnabled: undefined, pickerEnabled: undefined }
}
