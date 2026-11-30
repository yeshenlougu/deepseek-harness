/**
 * Skills panel state: the preset × workspace scope, the grouped snapshot, and
 * the search query. Group order follows the layer priority; empty layers are
 * hidden and each group sorts by skill name.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import { defineStore, type EngineStoreHandle, type EngineStoreInstance } from '@deepseek-ai/dsh-client-store'
import type { SkillInventory, SkillInventoryEntry, SkillInventoryLayer } from '@deepseek-ai/dsh-api-session-controller/types'

/** Browser-local key holding the chosen preset and workspace. */
export const SKILL_SCOPE_STORAGE_KEY = 'dsh.skills.scope.v1'

/** Layer order, also the precedence explanation the group headings carry. */
export const LAYER_ORDER: readonly SkillInventoryLayer[] = [
  'project-dsh',
  'project-agents',
  'custom',
  'user-dsh',
  'user-agents',
  'bundled',
  'runtime',
]

/** One preset option the scope selector offers. */
export interface SkillPresetOption {
  readonly id: string
  readonly name?: string
  readonly isDefault: boolean
}

/** The scope the panel reads. */
export interface SkillScope {
  /** Chosen preset; omitted reads the Host default preset. */
  readonly presetId?: string
  /** Chosen workspace; omitted reads the Host default directory. */
  readonly cwd?: string
}

/** Skills of one discovery layer. */
export interface SkillGroup {
  readonly layer: SkillInventoryLayer
  readonly entries: readonly SkillInventoryEntry[]
}

/** What the skills panel reads. */
export interface SkillsPanelState {
  phase: 'loading' | 'ready' | 'error'
  scope: SkillScope
  /** Preset options; empty when the roster is unavailable to this caller. */
  presets: readonly SkillPresetOption[]
  /** Preset the Host actually read; `null` when no roster is composed. */
  presetId: string | null
  /** Workspace the Host actually read, including the Host default. */
  cwd: string | null
  groups: readonly SkillGroup[]
  entries: readonly SkillInventoryEntry[]
  error?: string
  /** Preset composition failure; the list then holds the global layer. */
  broken?: string
  query: string
  expanded: readonly string[]
}

/** Writes the skills panel performs; the component receives only these. */
type SkillsPanelActions = {
  relayLoaded: (draft: SkillsPanelState) => void
  load: (draft: SkillsPanelState, inventory: SkillInventory) => void
  fail: (draft: SkillsPanelState, reason: string) => void
  setPresets: (draft: SkillsPanelState, presets: readonly SkillPresetOption[]) => void
  setScope: (draft: SkillsPanelState, scope: SkillScope) => void
  setQuery: (draft: SkillsPanelState, query: string) => void
  toggleExpanded: (draft: SkillsPanelState, name: string) => void
}

/**
 * Group entries by layer in precedence order, hiding empty layers and sorting each group by name.
 * @param entries - winning skills in any order.
 * @returns non-empty groups in layer order.
 */
export function groupByLayer(entries: readonly SkillInventoryEntry[]): SkillGroup[] {
  const byLayer = new Map<SkillInventoryLayer, SkillInventoryEntry[]>()
  for (const entry of entries) {
    const bucket = byLayer.get(entry.layer)
    if (bucket === undefined) byLayer.set(entry.layer, [entry])
    else bucket.push(entry)
  }
  const groups: SkillGroup[] = []
  for (const layer of LAYER_ORDER) {
    const bucket = byLayer.get(layer)
    if (bucket === undefined || bucket.length === 0) continue
    groups.push({ layer, entries: [...bucket].sort((left, right) => left.name.localeCompare(right.name)) })
  }
  return groups
}

/**
 * Read the stored scope, tolerating absent or malformed browser storage.
 * @param storage - storage seam; defaults to `localStorage` in a browser.
 * @returns the stored scope, or an empty scope.
 */
export function readStoredScope(storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage === 'undefined' ? undefined : localStorage): SkillScope {
  if (storage === undefined) return {}
  try {
    const raw = storage.getItem(SKILL_SCOPE_STORAGE_KEY)
    if (raw === null) return {}
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return {}
    const record = parsed as { presetId?: unknown; cwd?: unknown }
    return {
      ...typeof record.presetId === 'string' && record.presetId !== '' ? { presetId: record.presetId } : {},
      ...typeof record.cwd === 'string' && record.cwd !== '' ? { cwd: record.cwd } : {},
    }
  } catch (error) {
    console.error('skills scope rehydration failed:', error)
    return {}
  }
}

/**
 * Persist the chosen scope; storage failures leave the in-memory choice intact.
 * @param scope - the chosen preset and workspace.
 * @param storage - storage seam; defaults to `localStorage` in a browser.
 */
export function writeStoredScope(scope: SkillScope, storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage === 'undefined' ? undefined : localStorage): void {
  if (storage === undefined) return
  try {
    storage.setItem(SKILL_SCOPE_STORAGE_KEY, JSON.stringify(scope))
  } catch (error) {
    console.error('skills scope persistence failed:', error)
  }
}

/**
 * Create the skills panel store.
 * @param scope - the persisted scope to start from.
 * @returns the registration-owned store handle.
 */
export function createSkillsStore(scope: SkillScope = {}): EngineStoreHandle<SkillsPanelState, SkillsPanelActions> {
  return defineStore({
    init: (): SkillsPanelState => ({
      phase: 'loading',
      scope,
      presets: [],
      presetId: null,
      cwd: null,
      groups: [],
      entries: [],
      query: '',
      expanded: [],
    }),
    actions: {
      relayLoaded: (draft) => {
        draft.phase = 'loading'
        delete draft.error
      },
      load: (draft, inventory) => {
        draft.phase = 'ready'
        draft.entries = inventory.entries
        draft.groups = groupByLayer(inventory.entries)
        draft.presetId = inventory.presetId
        draft.cwd = inventory.cwd
        delete draft.error
        if (inventory.broken === undefined) delete draft.broken
        else draft.broken = inventory.broken
      },
      fail: (draft, reason) => {
        draft.phase = 'error'
        draft.error = reason
      },
      setPresets: (draft, presets) => { draft.presets = presets },
      setScope: (draft, next) => { draft.scope = next },
      setQuery: (draft, query) => { draft.query = query },
      toggleExpanded: (draft, name) => {
        draft.expanded = draft.expanded.includes(name)
          ? draft.expanded.filter(entry => entry !== name)
          : [...draft.expanded, name]
      },
    },
  })
}

/**
 * The apply-world controller: owns the snapshot read and the scope selectors.
 * A slow read from a superseded scope is discarded.
 */
export class SkillsPanelController {
  private active = false
  private generation = 0

  /**
   * @param ctx - the browser context carrying the Remote client.
   * @param store - the page's shared store instance.
   */
  constructor(
    private readonly ctx: Context,
    private readonly store: EngineStoreInstance<SkillsPanelState, SkillsPanelActions>,
  ) {}

  /** Read the roster once, then the current scope's snapshot. */
  activate(): void {
    if (this.active) return
    this.active = true
    void this.loadPresets()
    void this.refresh()
  }

  /** Stop accepting late reads. */
  deactivate(): void {
    this.active = false
    this.generation += 1
  }

  /** Read the snapshot for the current scope. */
  async refresh(): Promise<void> {
    const generation = ++this.generation
    if (this.store.getSnapshot().phase !== 'ready') this.store.actions.relayLoaded()
    const scope = this.store.getSnapshot().scope
    let result: Awaited<ReturnType<Context['remote']['skills']['inventory']>>
    try {
      result = await this.ctx.remote.skills.inventory(scope)
    } catch (error: unknown) {
      if (generation === this.generation) this.store.actions.fail(String(error))
      return
    }
    if (generation !== this.generation) return
    if (!result.ok) {
      this.store.actions.fail(result.error.message)
      return
    }
    this.store.actions.load(result.value)
  }

  /**
   * Switch the preset and re-read.
   * @param presetId - chosen preset id, or the Host default when omitted.
   */
  selectPreset(presetId: string | undefined): void {
    const current = this.store.getSnapshot().scope
    this.applyScope({
      ...current.cwd === undefined ? {} : { cwd: current.cwd },
      ...presetId === undefined ? {} : { presetId },
    })
  }

  /** Open the Host directory picker and re-read the chosen workspace. */
  async pickDirectory(): Promise<void> {
    let result: Awaited<ReturnType<Context['remote']['directoryPicker']['pick']>>
    try {
      result = await this.ctx.remote.directoryPicker.pick()
    } catch (error: unknown) {
      this.store.actions.fail(String(error))
      return
    }
    if (!result.ok || result.value === null) return
    this.applyScope({ ...this.store.getSnapshot().scope, cwd: result.value })
  }

  private applyScope(scope: SkillScope): void {
    this.store.actions.setScope(scope)
    writeStoredScope(scope)
    void this.refresh()
  }

  private async loadPresets(): Promise<void> {
    try {
      const result = await this.ctx.remote.agentPresets.list()
      if (!result.ok || !this.active) return
      this.store.actions.setPresets(result.value.presets.map(preset => ({
        id: preset.id,
        ...preset.name === undefined ? {} : { name: preset.name },
        isDefault: preset.isDefault,
      })))
    } catch (error: unknown) {
      // A viewer cannot read the roster; the resolved preset id still names the scope.
      this.ctx.logger.error('agent preset roster read failed')
      this.ctx.logger.error(error)
    }
  }
}
