// @vitest-environment jsdom
/** Sidebar launcher pins: defaults seed the More menu, explicit choices persist, and Plugins is fixed. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPanelPins, PANEL_PINS_STORAGE_KEY } from '../src/client/panel-pins.ts'

const LEGACY_KEY = 'dsh.slot.manual-order.sidebar.panellist.v1'

afterEach(() => { localStorage.clear(); vi.restoreAllMocks() })

describe('sidebar panel pins', () => {
  it('persists explicit choices and restores them in a new instance', () => {
    const pins = createPanelPins()
    const listener = vi.fn()
    pins.unpinned.subscribe(listener)
    const initial = pins.unpinned.getSnapshot()
    expect(initial).toEqual([])
    expect(pins.unpinned.getSnapshot()).toBe(initial)
    pins.setPinned('notes', false)
    pins.setPinned('tasks', false)
    expect(pins.unpinned.getSnapshot()).toEqual(['notes', 'tasks'])
    expect(JSON.parse(localStorage.getItem(PANEL_PINS_STORAGE_KEY) ?? '{}'))
      .toEqual({ overrides: { notes: false, tasks: false } })
    expect(listener).toHaveBeenCalledTimes(2)
    expect(createPanelPins().unpinned.getSnapshot()).toEqual(['notes', 'tasks'])
    pins.setPinned('notes', true)
    expect(pins.unpinned.getSnapshot()).toEqual(['tasks'])
    expect(createPanelPins().unpinned.getSnapshot()).toEqual(['tasks'])
  })

  it('seeds default-unpinned ids and honors a stored override', () => {
    const defaults = ['mcp', 'skills']
    const pins = createPanelPins({ defaultUnpinned: defaults })
    expect(pins.unpinned.getSnapshot()).toEqual(['mcp', 'skills'])
    pins.setPinned('mcp', true)
    expect(pins.unpinned.getSnapshot()).toEqual(['skills'])
    expect(JSON.parse(localStorage.getItem(PANEL_PINS_STORAGE_KEY) ?? '{}'))
      .toEqual({ overrides: { mcp: true } })
    expect(createPanelPins({ defaultUnpinned: defaults }).unpinned.getSnapshot()).toEqual(['skills'])
  })

  it('ignores Plugins and repeated choices without republishing', () => {
    const pins = createPanelPins()
    pins.setPinned('notes', false)
    const snapshot = pins.unpinned.getSnapshot()
    const listener = vi.fn()
    pins.unpinned.subscribe(listener)
    pins.setPinned('plugins', false)
    pins.setPinned('notes', false)
    pins.setPinned('absent', true)
    expect(pins.unpinned.getSnapshot()).toBe(snapshot)
    expect(listener).not.toHaveBeenCalled()
  })

  it('keeps ids of panels that are not registered', () => {
    const pins = createPanelPins()
    pins.setPinned('removed-plugin', false)
    pins.setPinned('notes', false)
    expect(pins.unpinned.getSnapshot()).toEqual(['removed-plugin', 'notes'])
  })

  it('ignores a legacy stored list and falls back from malformed storage', () => {
    localStorage.setItem(LEGACY_KEY, JSON.stringify({ unpinned: ['notes'] }))
    const pins = createPanelPins()
    const snapshot = pins.unpinned.getSnapshot()
    expect(snapshot).toEqual([])
    expect(pins.unpinned.getSnapshot()).toBe(snapshot)

    localStorage.setItem(PANEL_PINS_STORAGE_KEY, '{not json')
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(createPanelPins({ defaultUnpinned: ['mcp'] }).unpinned.getSnapshot()).toEqual(['mcp'])
    expect(error).toHaveBeenCalledOnce()

    localStorage.setItem(PANEL_PINS_STORAGE_KEY, JSON.stringify({ overrides: { mcp: 'yes', skills: false } }))
    expect(createPanelPins({ defaultUnpinned: ['mcp'] }).unpinned.getSnapshot()).toEqual(['mcp', 'skills'])
  })
})
