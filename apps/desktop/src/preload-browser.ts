/** Lease-scoped browser operations and one main-process event subscription per window. */
import { ipcRenderer } from 'electron'
import type { DesktopBrowserBridge, DesktopBrowserLeaseId, DesktopBrowserPicked } from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'
import { DESKTOP_IPC } from './ipc.ts'

interface Subscription<T> {
  readonly listeners: Set<T>
}

/** @returns browser operations that expose neither IPC nor Electron objects. */
export function createDesktopBrowserBridge(): DesktopBrowserBridge {
  const opened = new Map<DesktopBrowserLeaseId, Subscription<(url: string) => void>>()
  const picked = new Map<DesktopBrowserLeaseId, Subscription<(picked: DesktopBrowserPicked) => void>>()
  const stopped = new Map<DesktopBrowserLeaseId, Subscription<() => void>>()
  ipcRenderer.on(DESKTOP_IPC.browserOpenRequested, (_event, request: unknown) => {
    if (typeof request !== 'object' || request === null || !('lease' in request) || !('url' in request)
      || typeof request.lease !== 'string' || typeof request.url !== 'string') return
    const callbacks = opened.get(request.lease as DesktopBrowserLeaseId)
    if (callbacks === undefined) return
    for (const callback of [...callbacks.listeners]) {
      try { callback(request.url) }
      catch (error) { console.error('Desktop browser link handler failed', error) }
    }
  })
  ipcRenderer.on(DESKTOP_IPC.browserPickerPicked, (_event, request: unknown) => {
    const selection = readPicked(request)
    if (selection === undefined) return
    const callbacks = picked.get(selection.lease)
    if (callbacks === undefined) return
    for (const callback of [...callbacks.listeners]) {
      try { callback(selection) }
      catch (error) { console.error('Desktop browser pick handler failed', error) }
    }
  })
  ipcRenderer.on(DESKTOP_IPC.browserPickerStopped, (_event, request: unknown) => {
    if (typeof request !== 'object' || request === null || !('lease' in request) || typeof request.lease !== 'string') return
    const callbacks = stopped.get(request.lease as DesktopBrowserLeaseId)
    if (callbacks === undefined) return
    for (const callback of [...callbacks.listeners]) {
      try { callback() }
      catch (error) { console.error('Desktop browser picker stop handler failed', error) }
    }
  })
  const subscribe = <T>(map: Map<DesktopBrowserLeaseId, Subscription<T>>, lease: DesktopBrowserLeaseId, listener: T): (() => void) => {
    let entry = map.get(lease)
    if (entry === undefined) { entry = { listeners: new Set() }; map.set(lease, entry) }
    entry.listeners.add(listener)
    return () => {
      entry?.listeners.delete(listener)
      if (entry?.listeners.size === 0 && map.get(lease) === entry) map.delete(lease)
    }
  }
  return {
    acquire: workspace => ipcRenderer.invoke(DESKTOP_IPC.browserAcquire, workspace) as ReturnType<DesktopBrowserBridge['acquire']>,
    release: lease => ipcRenderer.invoke(DESKTOP_IPC.browserRelease, lease) as Promise<void>,
    onOpenRequested: (lease, listener) => subscribe(opened, lease, listener),
    setPicker: (lease, enabled) => ipcRenderer.invoke(DESKTOP_IPC.browserPickerSet, lease, enabled) as Promise<void>,
    onPicked: (lease, listener) => subscribe(picked, lease, listener),
    onPickerStopped: (lease, listener) => subscribe(stopped, lease, listener),
  }
}

/** @param value - untrusted bridge payload. @returns one complete pick, or undefined when any field is missing. */
function readPicked(value: unknown): DesktopBrowserPicked | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  if (!('lease' in value) || typeof value.lease !== 'string') return undefined
  if (!('text' in value) || typeof value.text !== 'string') return undefined
  if (!('selector' in value) || typeof value.selector !== 'string') return undefined
  if (!('url' in value) || typeof value.url !== 'string') return undefined
  if (!('title' in value) || typeof value.title !== 'string') return undefined
  if (!('comment' in value) || typeof value.comment !== 'string') return undefined
  return {
    lease: value.lease as DesktopBrowserLeaseId,
    text: value.text, selector: value.selector, url: value.url, title: value.title, comment: value.comment,
  }
}
