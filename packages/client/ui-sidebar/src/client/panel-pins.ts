/** Pin choices for the global panel launchers, with browser-local persistence. */
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'

/** Panel whose launcher always shows and never enters the customization list. */
export const FIXED_PANEL_ID = 'plugins'

/** Local-storage key holding the user's explicit pin choices. */
export const PANEL_PINS_STORAGE_KEY = 'dsh.sidebar.panelPins.v1'

/**
 * Panels whose launcher starts in the More menu instead of the sidebar. The
 * slot registry has no registration metadata channel, so the sidebar keeps
 * this table; a panel that wants another default needs it listed here.
 */
export const DEFAULT_UNPINNED_PANEL_IDS: readonly string[] = ['mcp', 'skills']

/** Browser storage the pin list persists through. */
type PinStorage = Pick<Storage, 'getItem' | 'setItem'>

/** Unpinned panel ids and their only mutation. */
export interface PanelPins {
  /** Unpinned panel ids; ids of panels that are not registered stay listed. */
  readonly unpinned: ObservableSnapshot<readonly string[]>
  /**
   * Pin or unpin one panel launcher; the fixed panel is ignored.
   * @param id - Panel id.
   * @param pinned - Whether the launcher is manually pinned.
   */
  readonly setPinned: (id: string, pinned: boolean) => void
}

/** Initial defaults and storage override for {@link createPanelPins}. */
export interface PanelPinsOptions {
  /** Panel ids unpinned unless the user overrode them. */
  readonly defaultUnpinned?: readonly string[]
  /** Storage seam; tests pass a stub, and browsers default to `localStorage`. */
  readonly storage?: PinStorage
}

/** Read the stored overrides, tolerating absent or malformed browser storage. */
function readOverrides(storage: PinStorage | undefined): Readonly<Record<string, boolean>> {
  if (storage === undefined) return {}
  try {
    const raw = storage.getItem(PANEL_PINS_STORAGE_KEY)
    if (raw === null) return {}
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return {}
    const overrides = (parsed as { overrides?: unknown }).overrides
    if (typeof overrides !== 'object' || overrides === null) return {}
    const kept: Record<string, boolean> = {}
    for (const [id, pinned] of Object.entries(overrides as Record<string, unknown>)) {
      if (typeof pinned === 'boolean') kept[id] = pinned
    }
    return kept
  } catch (error) {
    console.error('sidebar panel pins rehydration failed:', error)
    return {}
  }
}

/** Persist the explicit overrides; storage failures leave the in-memory choice intact. */
function writeOverrides(storage: PinStorage | undefined, overrides: Readonly<Record<string, boolean>>): void {
  if (storage === undefined) return
  try {
    storage.setItem(PANEL_PINS_STORAGE_KEY, JSON.stringify({ overrides }))
  } catch (error) {
    console.error('sidebar panel pins persistence failed:', error)
  }
}

/** Same list contents in the same order, so an unchanged choice keeps the snapshot reference. */
function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

/**
 * Create the panel pin list, seeding unpinned ids from the defaults and the
 * user's stored overrides. The snapshot keeps its reference until the list changes.
 * @param options - default-unpinned ids and the storage seam.
 * @returns Unpinned panel ids and the pin mutation.
 */
export function createPanelPins(options: PanelPinsOptions = {}): PanelPins {
  const defaults = new Set(options.defaultUnpinned ?? [])
  const storage = options.storage
    ?? (typeof localStorage === 'undefined' ? undefined : localStorage)
  let overrides = readOverrides(storage)
  const unpinnedOf = (): readonly string[] => {
    const ids = new Set<string>()
    for (const id of defaults) {
      if (overrides[id] !== true) ids.add(id)
    }
    for (const [id, pinned] of Object.entries(overrides)) {
      if (!pinned) ids.add(id)
    }
    ids.delete(FIXED_PANEL_ID)
    return [...ids]
  }
  const store = createSnapshotStore<{ overrides: Readonly<Record<string, boolean>>; readonly unpinned: readonly string[] }>({
    overrides,
    unpinned: unpinnedOf(),
  })
  return {
    unpinned: { getSnapshot: () => store.getSnapshot().unpinned, subscribe: listener => store.subscribe(listener) },
    setPinned: (id, pinned) => {
      if (id === FIXED_PANEL_ID || overrides[id] === pinned) return
      overrides = { ...overrides, [id]: pinned }
      writeOverrides(storage, overrides)
      const current = store.getSnapshot().unpinned
      const next = unpinnedOf()
      if (sameIds(current, next)) return
      store.set({ overrides, unpinned: next })
    },
  }
}
