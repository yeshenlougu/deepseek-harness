// @vitest-environment jsdom
/** Skills panel store: layer grouping, the stored scope, and the panel's writes. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SkillInventoryEntry, SkillInventoryLayer } from '@deepseek-ai/dsh-api-session-controller/types'
import {
  LAYER_ORDER, SKILL_SCOPE_STORAGE_KEY, createSkillsStore, groupByLayer, readStoredScope, writeStoredScope,
} from '../src/client/skills/store.ts'

function entry(name: string, layer: SkillInventoryLayer): SkillInventoryEntry {
  return {
    name,
    description: `${name} description`,
    layer,
    priority: 100,
    provider: 'skill-filesystem',
    modelInvocable: true,
    userInvocable: true,
  }
}

afterEach(() => { localStorage.clear(); vi.restoreAllMocks() })

describe('skill inventory layers', () => {
  it('keeps the precedence order', () => {
    expect(LAYER_ORDER).toEqual(['project-dsh', 'project-agents', 'custom', 'user-dsh', 'user-agents', 'bundled', 'runtime'])
  })

  it('groups by layer, hides empty layers, and sorts each group by name', () => {
    const groups = groupByLayer([
      entry('zulu', 'bundled'),
      entry('alpha', 'custom'),
      entry('beta', 'bundled'),
      entry('gamma', 'project-dsh'),
    ])
    expect(groups.map(group => group.layer)).toEqual(['project-dsh', 'custom', 'bundled'])
    expect(groups[2]?.entries.map(item => item.name)).toEqual(['beta', 'zulu'])
  })
})

describe('skills panel store', () => {
  it('loads a snapshot with its groups and scope', () => {
    const store = createSkillsStore({ presetId: 'standard' }).create()
    expect(store.getSnapshot().scope).toEqual({ presetId: 'standard' })
    store.actions.load({
      presetId: 'standard',
      cwd: '/work',
      broken: 'cannot compose',
      entries: [entry('alpha', 'custom'), entry('beta', 'custom')],
    })
    const state = store.getSnapshot()
    expect(state.phase).toBe('ready')
    expect(state.cwd).toBe('/work')
    expect(state.broken).toBe('cannot compose')
    expect(state.groups.map(group => group.layer)).toEqual(['custom'])
    expect(state.groups[0]?.entries.map(item => item.name)).toEqual(['alpha', 'beta'])

    store.actions.load({ presetId: 'standard', cwd: '/work', entries: [] })
    expect(store.getSnapshot().broken).toBeUndefined()
  })

  it('writes the query, presets, scope, expansion, load, and failure', () => {
    const store = createSkillsStore().create()
    store.actions.setPresets([{ id: 'standard', isDefault: true }])
    expect(store.getSnapshot().presets).toEqual([{ id: 'standard', isDefault: true }])
    store.actions.setScope({ cwd: '/work' })
    expect(store.getSnapshot().scope).toEqual({ cwd: '/work' })
    store.actions.setQuery('alpha')
    expect(store.getSnapshot().query).toBe('alpha')
    store.actions.toggleExpanded('alpha')
    expect(store.getSnapshot().expanded).toEqual(['alpha'])
    store.actions.toggleExpanded('alpha')
    expect(store.getSnapshot().expanded).toEqual([])

    store.actions.fail('boom')
    expect(store.getSnapshot().phase).toBe('error')
    store.actions.relayLoaded()
    expect(store.getSnapshot().phase).toBe('loading')
  })
})

describe('skills scope persistence', () => {
  it('round-trips the chosen preset and workspace', () => {
    expect(readStoredScope()).toEqual({})
    writeStoredScope({ presetId: 'standard', cwd: '/work' })
    expect(JSON.parse(localStorage.getItem(SKILL_SCOPE_STORAGE_KEY) ?? '{}')).toEqual({ presetId: 'standard', cwd: '/work' })
    expect(readStoredScope()).toEqual({ presetId: 'standard', cwd: '/work' })
  })

  it('ignores malformed storage and non-string fields', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    localStorage.setItem(SKILL_SCOPE_STORAGE_KEY, '{broken')
    expect(readStoredScope()).toEqual({})
    expect(error).toHaveBeenCalledOnce()
    localStorage.setItem(SKILL_SCOPE_STORAGE_KEY, JSON.stringify({ presetId: 1, cwd: '' }))
    expect(readStoredScope()).toEqual({})
  })
})
