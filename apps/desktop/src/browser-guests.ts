/** Main-process ownership and fixed isolation policy for Sidebar webview guests. */
import { randomUUID } from 'node:crypto'
import { app, session, type BrowserWindow, type Session, type WebContents } from 'electron'
import type {
  DesktopBrowserLeaseId, DesktopBrowserOpenRequest, DesktopBrowserReservation, DesktopBrowserScreenshot,
} from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'
import { DESKTOP_IPC } from './ipc.ts'

interface GuestLease {
  readonly owner: WebContents
  readonly partition: string
  attached: boolean
  guest?: WebContents
  releaseInput?: () => void
}

interface PickedRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

interface PickedPayload {
  readonly text: string
  readonly selector: string
  readonly url: string
  readonly title: string
  readonly comment: string
  readonly dom: string
  readonly fallbackDom: string
  readonly marker?: string
  readonly capture: boolean
  readonly rect?: PickedRect
}

/** One CSS property returned by the DevTools CSS domain. */
interface CdpCssProperty {
  readonly name?: string
  readonly value?: string
  readonly important?: boolean
  readonly disabled?: boolean
}

/** One declaration block returned by the DevTools CSS domain. */
interface CdpCssStyle {
  readonly cssProperties?: readonly CdpCssProperty[]
}

/** One CSS rule returned by the DevTools CSS domain. */
interface CdpCssRule {
  readonly selectorList?: { readonly text?: string }
  readonly style?: CdpCssStyle
  readonly origin?: string
  readonly media?: readonly { readonly text?: string }[]
}

/** One rule match returned by the DevTools CSS domain. */
interface CdpRuleMatch {
  readonly rule: CdpCssRule
}

/** The matched-style subset used to reconstruct class rules. */
interface CdpMatchedStyles {
  readonly matchedCSSRules?: readonly CdpRuleMatch[]
  readonly inherited?: readonly {
    readonly matchedCSSRules?: readonly CdpRuleMatch[]
  }[]
}

/** @param property - one CSS property. @returns its declaration, or undefined for a disabled/nameless property. */
function declaration(property: CdpCssProperty): string | undefined {
  if (property.disabled === true || property.name === undefined || property.value === undefined) return undefined
  return `${property.name}: ${property.value}${property.important === true ? ' !important' : ''}`
}

/** @param rule - one matched CSS rule. @returns a standalone rule with its media context, or undefined when empty. */
function serializeRule(rule: CdpCssRule): string | undefined {
  const selector = rule.selectorList?.text?.trim()
  const declarations = (rule.style?.cssProperties ?? []).map(declaration).filter((value): value is string => value !== undefined)
  if (selector === undefined || selector === '' || declarations.length === 0) return undefined
  const block = `${selector} { ${declarations.join('; ')} }`
  const media = (rule.media ?? [])
    .map(item => item.text)
    .filter((text): text is string => text !== undefined && text !== '')
  return media.length === 0 ? block : `@media ${media.join(' and ')} { ${block} }`
}

/** @param matched - CSS domain response. @returns bounded author rules, or undefined when none were captured. */
function serializeMatchedCss(matched: CdpMatchedStyles): string | undefined {
  const rules = [
    ...(matched.matchedCSSRules ?? []),
    ...(matched.inherited ?? []).flatMap(entry => entry.matchedCSSRules ?? []),
  ]
  const seen = new Set<string>()
  const output: string[] = []
  let size = 0
  for (const match of rules) {
    if (match.rule.origin === 'user-agent') continue
    const text = serializeRule(match.rule)
    if (text === undefined || seen.has(text)) continue
    if (size + text.length > 8000) break
    seen.add(text)
    output.push(text)
    size += text.length + 1
  }
  return output.length === 0 ? undefined : output.join('\n')
}

/**
 * Capture the same matched CSS rules the DevTools Styles panel shows.
 * The picker leaves a temporary attribute so CDP can resolve the element.
 * @param guest - picking guest.
 * @param marker - temporary attribute value set by the picker.
 * @returns bounded author CSS, or undefined when the debugger is occupied or fails.
 */
async function captureCss(guest: WebContents, marker: string): Promise<string | undefined> {
  let css: string | undefined
  if (!guest.debugger.isAttached()) {
    try {
      guest.debugger.attach('1.3')
      try {
        await guest.debugger.sendCommand('DOM.enable')
        await guest.debugger.sendCommand('CSS.enable')
        const expression = `document.querySelector('[data-dsh-pick="${marker}"]')`
        const evaluated = await guest.debugger.sendCommand('Runtime.evaluate', {
          expression, returnByValue: false,
        }) as { readonly result?: { readonly objectId?: string } }
        const objectId = evaluated.result?.objectId
        if (objectId !== undefined) {
          const requested = await guest.debugger.sendCommand('DOM.requestNode', { objectId }) as {
            readonly nodeId?: number
          }
          if (requested.nodeId !== undefined) {
            const matched = await guest.debugger.sendCommand('CSS.getMatchedStylesForNode', {
              nodeId: requested.nodeId,
            }) as CdpMatchedStyles
            css = serializeMatchedCss(matched)
          }
        }
      } catch (error) {
        console.error('Desktop browser CSS capture failed', error)
      } finally {
        try { guest.debugger.detach() } catch { /* the debugger may already be detached */ }
      }
    } catch (error) {
      console.error('Desktop browser debugger attach failed', error)
    }
  }
  await guest.executeJavaScript(
    `document.querySelector('[data-dsh-pick="${marker}"]')?.removeAttribute('data-dsh-pick')`,
  ).catch(() => { /* the page may have navigated or been destroyed */ })
  return css
}

/** @param value - untrusted guest pick payload. @returns bounded fields, or undefined when any field is unsafe. */
function readPicked(value: unknown): PickedPayload | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const text = 'text' in value && typeof value.text === 'string' ? value.text.slice(0, 20000) : undefined
  const selector = 'selector' in value && typeof value.selector === 'string' ? value.selector.slice(0, 2000) : undefined
  const title = 'title' in value && typeof value.title === 'string' ? value.title.slice(0, 512) : undefined
  const comment = 'comment' in value && typeof value.comment === 'string' ? value.comment.slice(0, 4000).trim() : undefined
  const url = 'url' in value && typeof value.url === 'string' ? value.url : undefined
  const dom = 'dom' in value && typeof value.dom === 'string' ? value.dom.slice(0, 12000) : ''
  const fallbackDom = 'fallbackDom' in value && typeof value.fallbackDom === 'string'
    ? value.fallbackDom.slice(0, 12000)
    : dom
  const marker = 'marker' in value && typeof value.marker === 'string' && /^[a-zA-Z0-9-]{1,64}$/u.test(value.marker)
    ? value.marker
    : undefined
  const capture = 'capture' in value && value.capture === true
  if (text === undefined || selector === undefined || title === undefined || comment === undefined || comment === ''
    || url === undefined || url.length > 4096 || !URL.canParse(url)) return undefined
  const parsed = new URL(url)
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username !== '' || parsed.password !== '') return undefined
  const rect = 'rect' in value ? readRect(value.rect) : undefined
  return {
    text, selector, title, comment, url, dom, fallbackDom, capture,
    ...(marker === undefined ? {} : { marker }),
    ...(rect === undefined ? {} : { rect }),
  }
}

/** @param value - untrusted capture rectangle. @returns finite positive dimensions. */
function readRect(value: unknown): PickedRect | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  if (!('x' in value) || !('y' in value) || !('width' in value) || !('height' in value)) return undefined
  const { x, y, width, height } = value
  if (typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number') return undefined
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return undefined
  return width <= 0 || height <= 0 ? undefined : { x, y, width, height }
}

/** @param guest - picking guest. @param rect - viewport rectangle. @returns a bounded PNG capture, or undefined. */
async function capture(guest: WebContents, rect: PickedRect): Promise<DesktopBrowserScreenshot | undefined> {
  try {
    const image = await guest.capturePage({
      x: Math.max(0, Math.round(rect.x)),
      y: Math.max(0, Math.round(rect.y)),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    })
    const png = image.toPNG()
    if (png.length === 0 || png.length > 4_000_000) return undefined
    const captured = image.getSize()
    return { data: new Uint8Array(png), mime: 'image/png', width: captured.width, height: captured.height }
  } catch (error) {
    console.error('Desktop browser screenshot failed', error)
    return undefined
  }
}

/** Owns workspace storage partitions independently from individual tab guests. */
export class DesktopBrowserGuests {
  private readonly partitions = new Map<string, string>()
  private readonly leases = new Map<DesktopBrowserLeaseId, GuestLease>()

  /** @param hostUrl - current authenticated DSH Host, which guests cannot request. */
  constructor(private readonly hostUrl: () => string | undefined, private readonly preload: string) {}

  /**
   * Reserve one guest in a workspace's process-lifetime partition.
   * @param owner - authenticated primary application WebContents.
   * @param workspace - workspace identity received over IPC.
   * @returns opaque lease and the partition approved for it.
   */
  acquire(owner: WebContents, workspace: unknown): DesktopBrowserReservation {
    if (typeof workspace !== 'string' || workspace.length === 0 || workspace.length > 4096) {
      throw new Error('desktop browser: a workspace storage identity is required')
    }
    let partition = this.partitions.get(workspace)
    if (partition === undefined) {
      partition = `dsh-sidebar-browser-${randomUUID()}`
      this.configureSession(session.fromPartition(partition))
      this.partitions.set(workspace, partition)
    }
    const lease = randomUUID() as DesktopBrowserLeaseId
    this.leases.set(lease, { owner, partition, attached: false })
    return { lease, partition }
  }

  /**
   * Release only a lease issued to this application window; workspace storage survives.
   * @param owner - authenticated IPC sender.
   * @param id - lease received over IPC.
   */
  async release(owner: WebContents, id: unknown): Promise<void> {
    if (typeof id !== 'string') throw new Error('desktop browser: invalid guest lease')
    const key = id as DesktopBrowserLeaseId
    const lease = this.leases.get(key)
    if (lease === undefined) return
    if (lease.owner !== owner) throw new Error('desktop browser: guest belongs to another window')
    lease.releaseInput?.()
    this.leases.delete(key)
    const guest = lease.guest
    if (guest !== undefined && !guest.isDestroyed()) {
      const destroyed = new Promise<void>((resolve) => { guest.once('destroyed', resolve) })
      guest.close({ waitForBeforeUnload: false })
      await destroyed
    }
  }

  /**
   * Install attachment checks before the application document can create a webview.
   * @param window - primary application window.
   * @param attachInput - attaches native input after guest ownership is verified and returns its disposer.
   */
  bind(window: BrowserWindow, attachInput: (guest: WebContents, name: DesktopBrowserLeaseId) => () => void): void {
    const owner = window.webContents
    owner.on('will-attach-webview', (event, preferences, params) => {
      const id = typeof params.src === 'string' && params.src.startsWith('about:blank#')
        ? params.src.slice('about:blank#'.length) : ''
      const lease = this.leases.get(id as DesktopBrowserLeaseId)
      if (lease === undefined || lease.owner !== owner || lease.attached || params.partition !== lease.partition) {
        event.preventDefault()
        return
      }
      lease.attached = true
      // Keep Electron's allowpopups dispatch flag; the guest handler still denies native windows.
      for (const key of Object.keys(preferences)) {
        if (key !== 'disablePopups') Reflect.deleteProperty(preferences, key)
      }
      Object.assign(preferences, {
        partition: lease.partition,
        preload: this.preload,
        nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
        contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false,
        webviewTag: false, plugins: false, navigateOnDragDrop: false, disableDialogs: true,
        devTools: !app.isPackaged,
      })
      params.httpreferrer = ''
    })
    owner.on('did-attach-webview', (_event, guest) => {
      let attachedLease: DesktopBrowserLeaseId | undefined
      // The first document is an inert about:blank carrying the approved lease.
      // Bind on the main-process event before the renderer can navigate the ready guest.
      guest.once('dom-ready', () => {
        const url = guest.getURL()
        const id = (url.startsWith('about:blank#') ? url.slice('about:blank#'.length) : '') as DesktopBrowserLeaseId
        const lease = this.leases.get(id)
        if (lease === undefined || lease.owner !== owner || lease.guest !== undefined) {
          guest.close({ waitForBeforeUnload: false })
          return
        }
        lease.guest = guest
        attachedLease = id
        lease.releaseInput = attachInput(guest, id)
        guest.once('destroyed', () => { lease.releaseInput?.(); this.leases.delete(id) })
      })
      guest.setWindowOpenHandler(({ url, postBody }) => {
        const lease = attachedLease === undefined ? undefined : this.leases.get(attachedLease)
        if (attachedLease !== undefined && lease?.guest === guest && lease.owner === owner && !owner.isDestroyed()
          && postBody === undefined && this.allowedNavigation(url)) {
          const request: DesktopBrowserOpenRequest = { lease: attachedLease, url: new URL(url).href }
          owner.send(DESKTOP_IPC.browserOpenRequested, request)
        }
        return { action: 'deny' }
      })
      guest.on('will-frame-navigate', (event) => {
        if (event.isMainFrame && !this.allowedNavigation(event.url)) event.preventDefault()
      })
      guest.on('will-redirect', (event, url, _inPlace, mainFrame) => {
        if (mainFrame && !this.allowedNavigation(url)) event.preventDefault()
      })
      guest.on('will-attach-webview', (event) => { event.preventDefault() })
      guest.on('login', (event, _details, _authInfo, callback) => { event.preventDefault(); callback() })
    })
    const releaseAll = (): void => {
      for (const [id, lease] of this.leases) {
        if (lease.owner === owner) void this.release(owner, id).catch((error: unknown) => { console.error(error) })
      }
    }
    owner.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) releaseAll()
    })
    owner.on('render-process-gone', releaseAll)
    owner.once('destroyed', releaseAll)
  }

  /**
   * Apply the page-side element picker to one owned guest.
   * @param owner - authenticated IPC sender.
   * @param id - lease received over IPC.
   * @param enabled - whether the guest should accept block picks.
   */
  setPicker(owner: WebContents, id: unknown, enabled: unknown): void {
    if (typeof enabled !== 'boolean') throw new Error('desktop browser: invalid picker state')
    const lease = this.owned(owner, id)
    lease?.guest?.send(DESKTOP_IPC.browserPickerSet, enabled)
  }

  /**
   * Forward one validated block pick to its owning window, capturing an
   * optional screenshot before delivery.
   * @param sender - guest WebContents that picked the block.
   * @param payload - pick payload received from that guest.
   */
  async picked(sender: WebContents, payload: unknown): Promise<void> {
    const entry = this.guestLease(sender)
    if (entry === undefined) return
    const picked = readPicked(payload)
    if (picked === undefined) return
    const [id, lease] = entry
    if (lease.owner.isDestroyed()) return
    const guest = lease.guest !== undefined && !lease.guest.isDestroyed() ? lease.guest : undefined
    const [css, screenshot] = await Promise.all([
      picked.marker !== undefined && guest !== undefined
        ? captureCss(guest, picked.marker)
        : Promise.resolve(undefined),
      picked.capture && picked.rect !== undefined && guest !== undefined
        ? capture(guest, picked.rect)
        : Promise.resolve(undefined),
    ])
    lease.owner.send(DESKTOP_IPC.browserPickerPicked, {
      lease: id, text: picked.text, selector: picked.selector, url: picked.url, title: picked.title,
      comment: picked.comment, dom: picked.dom, fallbackDom: picked.fallbackDom,
      ...(css === undefined ? {} : { css }),
      ...(screenshot === undefined ? {} : { screenshot }),
    })
  }

  /**
   * Report a picker the guest ended itself, such as on Escape.
   * @param sender - guest WebContents that ended its picker.
   */
  stopped(sender: WebContents): void {
    const entry = this.guestLease(sender)
    if (entry === undefined) return
    const [id, lease] = entry
    if (!lease.owner.isDestroyed()) lease.owner.send(DESKTOP_IPC.browserPickerStopped, { lease: id })
  }

  private owned(owner: WebContents, id: unknown): GuestLease | undefined {
    if (typeof id !== 'string') throw new Error('desktop browser: invalid guest lease')
    const lease = this.leases.get(id as DesktopBrowserLeaseId)
    if (lease !== undefined && lease.owner !== owner) throw new Error('desktop browser: guest belongs to another window')
    return lease
  }

  private guestLease(sender: WebContents): [DesktopBrowserLeaseId, GuestLease] | undefined {
    return [...this.leases.entries()].find(([, lease]) => lease.guest === sender)
  }

  private configureSession(browserSession: Session): void {
    browserSession.setPermissionRequestHandler((_contents, _permission, callback) => { callback(false) })
    browserSession.setPermissionCheckHandler(() => false)
    browserSession.setDevicePermissionHandler(() => false)
    browserSession.setDisplayMediaRequestHandler((_request, callback) => { callback({}) })
    browserSession.on('will-download', (event) => { event.preventDefault() })
    browserSession.webRequest.onBeforeRequest((details, callback) => {
      const url = new URL(details.url)
      const network = ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)
      callback({ cancel: network
        ? url.username !== '' || url.password !== '' || this.isApplicationHost(url)
        : !['about:', 'data:', 'blob:'].includes(url.protocol) })
    })
  }

  private allowedNavigation(value: string): boolean {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && url.username === '' && url.password === ''
      && !this.isApplicationHost(url)
  }

  private isApplicationHost(url: URL): boolean {
    const value = this.hostUrl()
    if (value === undefined) return false
    const host = new URL(value)
    return url.port === host.port
      && (url.hostname === host.hostname || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  }
}
