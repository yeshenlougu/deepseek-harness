// @vitest-environment jsdom
/** Skills panel rendering: grouped rows, search, scope selection, failure banners, and path copying. */
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SkillInventoryEntry } from '@deepseek-ai/dsh-api-session-controller/types'
import { SkillsPage, type SkillsPanelProps } from '../src/client/skills/page.tsx'
import { createSkillsStore } from '../src/client/skills/store.ts'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

function entry(name: string, overrides: Partial<SkillInventoryEntry> = {}): SkillInventoryEntry {
  return {
    name,
    description: `${name} description`,
    layer: 'custom',
    priority: 300,
    provider: 'skill-filesystem',
    path: `/home/me/skills/${name}/SKILL.md`,
    modelInvocable: true,
    userInvocable: true,
    ...overrides,
  }
}

function setup(readOnly = false) {
  const instance = createSkillsStore().create()
  const face = { refresh: vi.fn(), selectPreset: vi.fn(), pickDirectory: vi.fn(), copyPath: vi.fn(), home: '/home/me' }
  const props: Partial<SkillsPanelProps> = {
    t: makeTranslate(zh),
    useStore: (selector: (state: ReturnType<typeof instance.getSnapshot>) => unknown) => {
      return useSyncExternalStore(
        listener => instance.subscribe(listener),
        () => selector(instance.getSnapshot()),
      )
    },
    actions: instance.actions,
    useRemoteAccess: () => !readOnly,
    usePanelInfo: () => ({ activePanelId: null }),
    ...face,
  }
  return { instance, face, view: render(<SkillsPage {...props as SkillsPanelProps} />) }
}

describe('skills panel', () => {
  it('groups skills by layer and expands a row with its folded path', () => {
    const { instance, face, view } = setup()
    act(() => {
      instance.actions.load({
        presetId: 'standard',
        cwd: '/home/me/work',
        entries: [entry('alpha'), entry('bundled-skill', { layer: 'bundled', priority: 600 })],
      })
    })
    expect(view.getByRole('heading', { name: new RegExp(zh.layerCustom) })).toBeTruthy()
    expect(view.getByRole('heading', { name: new RegExp(zh.layerBundled) })).toBeTruthy()

    fireEvent.click(view.getByRole('button', { name: /alpha/ }))
    expect(view.getByText('~/skills/alpha/SKILL.md')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: zh.copyPath }))
    expect(face.copyPath).toHaveBeenCalledWith('/home/me/skills/alpha/SKILL.md')
    expect(view.getByText(zh.copied)).toBeTruthy()
  })

  it('filters the groups through the search box', () => {
    const { instance, view } = setup()
    act(() => { instance.actions.load({ presetId: 'standard', cwd: '/work', entries: [entry('alpha'), entry('beta')] }) })
    fireEvent.change(view.getByRole('searchbox'), { target: { value: 'beta' } })
    expect(view.queryByRole('button', { name: /alpha/ })).toBeNull()
    expect(view.getByRole('button', { name: /beta/ })).toBeTruthy()
  })

  it('offers the presets and forwards a preset choice and a workspace pick', () => {
    const { instance, face, view } = setup()
    act(() => {
      instance.actions.setPresets([{ id: 'standard', isDefault: true }, { id: 'ptc', name: 'PTC' }])
      instance.actions.load({ presetId: 'standard', cwd: '/work', entries: [entry('alpha')] })
    })
    const select = view.getByRole('combobox', { name: zh.preset })
    fireEvent.change(select, { target: { value: 'ptc' } })
    expect(face.selectPreset).toHaveBeenCalledWith('ptc')
    fireEvent.change(select, { target: { value: '' } })
    expect(face.selectPreset).toHaveBeenLastCalledWith(undefined)
    const workspace = view.getByText('/work').closest('button')
    expect(workspace).not.toBeNull()
    fireEvent.click(workspace as HTMLButtonElement)
    expect(face.pickDirectory).toHaveBeenCalled()
  })

  it('shows the preset failure, the error with retry, and the unresolved-workspace state', () => {
    const { instance, face, view } = setup()
    act(() => { instance.actions.load({ presetId: 'standard', cwd: '/work', broken: 'cannot compose', entries: [] }) })
    expect(view.getByText(zh.brokenPreset.replace('{reason}', 'cannot compose'))).toBeTruthy()

    act(() => { instance.actions.fail('boom') })
    expect(view.getByText('boom')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: zh.retry }))
    expect(face.refresh).toHaveBeenCalled()

    act(() => { instance.actions.load({ presetId: null, cwd: null, entries: [] }) })
    expect(view.getByText(zh.emptySkillsCwd)).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: zh.chooseWorkspace }))
    expect(face.pickDirectory).toHaveBeenCalled()
  })

  it('hides the copy control and notes the hidden path for a shared viewer', () => {
    const { instance, face, view } = setup(true)
    act(() => {
      instance.actions.setPresets([{ id: 'standard', isDefault: true }])
      instance.actions.load({ presetId: 'standard', cwd: '/work', entries: [entry('alpha')] })
    })
    expect(view.getByText(zh.readOnly)).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: /alpha/ }))
    expect(view.queryByRole('button', { name: zh.copyPath })).toBeNull()
    expect(view.getByText(zh.pathHidden)).toBeTruthy()
    expect(face.copyPath).not.toHaveBeenCalled()
  })
})
