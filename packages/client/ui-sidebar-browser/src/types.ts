/** Type-only Electron bridge declarations shared by the desktop shell and browser provider. */
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Main-issued identity of one guest reservation. */
export type DesktopBrowserLeaseId = Branded<'DesktopBrowserLeaseId'>

/** A guest's approved, process-local storage partition. */
export interface DesktopBrowserReservation {
  readonly lease: DesktopBrowserLeaseId
  readonly partition: string
}

/** Main-approved request to open an HTTP(S) page from an existing guest. */
export interface DesktopBrowserOpenRequest {
  readonly lease: DesktopBrowserLeaseId
  readonly url: string
}

/** One screenshot captured for a picked block. */
export interface DesktopBrowserScreenshot {
  readonly data: Uint8Array
  readonly mime: 'image/png'
  readonly width: number
  readonly height: number
}

/** Main-approved element pick from one guest. */
export interface DesktopBrowserPicked {
  readonly lease: DesktopBrowserLeaseId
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
  readonly screenshot?: DesktopBrowserScreenshot
}

/** Origin-scoped operations; no Electron objects or arbitrary IPC cross this interface. */
export interface DesktopBrowserBridge {
  /** @param workspace - resolved storage account. @returns one approved guest reservation. */
  acquire(workspace: string): Promise<DesktopBrowserReservation>
  /** @param lease - the caller's reservation. @returns after its guest has been destroyed. */
  release(lease: DesktopBrowserLeaseId): Promise<void>
  /** @param lease - originating guest. @param listener - approved URL consumer. @returns unsubscribe callback. */
  onOpenRequested(lease: DesktopBrowserLeaseId, listener: (url: string) => void): () => void
  /** @param lease - the caller's guest. @param enabled - whether its element picker is active. */
  setPicker(lease: DesktopBrowserLeaseId, enabled: boolean): Promise<void>
  /** @param lease - originating guest. @param listener - approved picked element. @returns unsubscribe callback. */
  onPicked(lease: DesktopBrowserLeaseId, listener: (picked: DesktopBrowserPicked) => void): () => void
  /** @param lease - originating guest. @param listener - picker ended inside the page. @returns unsubscribe callback. */
  onPickerStopped(lease: DesktopBrowserLeaseId, listener: () => void): () => void
}
