// @vitest-environment jsdom
/** Skills panel rendering: grouped rows, search, scope selection, failure banners, and path copying. */
import { useSyncExternalStore } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { SkillInventoryEntry } from '@deepseek-ai/dsh-api-session-controller/types'
import { SkillsPage, type SkillsPanelFace, type SkillsPanelProps } from '../src/client/skills/page.tsx'
import { createSkillsStore } from '../src/client/skills/store.ts'
import { inventoryLocales } from '../src/client/locales.ts'

const { zh } = inventoryLocales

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

function setup(readOnly = false, management?: SkillsPanelFace['management']) {
  const instance = createSkillsStore(readOnly ? { cwd: '/private/saved' } : {}).create()
  const face = { refresh: vi.fn(), selectPreset: vi.fn(), pickDirectory: vi.fn(), copyPath: vi.fn(), home: '/home/me' }
  const props = {
    ...management === undefined ? {} : { management },
    t: makeTranslate(zh),
    useStore: <T,>(selector: (state: ReturnType<typeof instance.getSnapshot>) => T) => useSyncExternalStore(
      listener => instance.subscribe(listener),
      () => selector(instance.getSnapshot()),
    ),
    actions: instance.actions,
    useRemoteAccess: () => !readOnly,
    ...face,
  }
  const slotProps: Partial<SkillsPanelProps> = props
  return { instance, face, view: render(<SkillsPage {...slotProps as SkillsPanelProps} />) }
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
      instance.actions.setPresets([{ id: 'standard', isDefault: true }, { id: 'ptc', name: 'PTC', isDefault: false }])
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

  it('shows redacted inventory to viewers without exposing scope or management actions', () => {
    const management = { open: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() }
    const { instance, face, view } = setup(true, management)
    act(() => {
      instance.actions.setPresets([{ id: 'standard', isDefault: true }])
      const { path: _path, ...redacted } = entry('alpha', { layer: 'user-dsh' })
      instance.actions.load({ presetId: 'standard', cwd: null, entries: [redacted] })
    })
    expect(view.getByText(zh.readOnly)).toBeTruthy()
    expect(view.queryByText('/private/saved')).toBeNull()
    expect(view.queryByRole('button', { name: zh.skillCreate })).toBeNull()
    fireEvent.click(view.getByRole('button', { name: /alpha/ }))
    expect(view.queryByRole('button', { name: zh.copyPath })).toBeNull()
    expect(view.queryByRole('button', { name: zh.skillEdit })).toBeNull()
    expect(view.queryByRole('button', { name: zh.skillRemove })).toBeNull()
    expect(view.getByText(zh.pathHidden)).toBeTruthy()
    expect(face.copyPath).not.toHaveBeenCalled()
  })

  it('keeps the draft when creating a skill with an occupied name', async () => {
    const create = vi.fn().mockResolvedValueOnce({ ok: false, error: { code: 'skillManagement/conflict' } })
      .mockResolvedValueOnce({ ok: true, value: undefined })
    const { face, view } = setup(false, { create, open: vi.fn(), update: vi.fn(), remove: vi.fn() })
    fireEvent.click(view.getByRole('button', { name: zh.skillCreate }))
    const modal = within(view.getByRole('dialog'))
    expect(modal.getByText(zh.skillCreateLocation)).toBeTruthy()
    fireEvent.change(modal.getByLabelText(zh.skillName), { target: { value: 'review' } })
    fireEvent.change(modal.getByLabelText(zh.skillDescription), { target: { value: 'Review the change.' } })
    fireEvent.change(modal.getByLabelText(zh.skillInstructions), { target: { value: 'Draft instructions.' } })
    fireEvent.click(modal.getByRole('button', { name: zh.skillSave }))
    expect((await modal.findByRole('alert')).textContent).toContain(zh.skillNameConflict)
    fireEvent.change(modal.getByLabelText(zh.skillName), { target: { value: 'review-new' } })
    fireEvent.click(modal.getByRole('button', { name: zh.skillSave }))
    expect(await view.findByText(zh.skillSaved)).toBeTruthy()
    expect(create).toHaveBeenLastCalledWith({ name: 'review-new', content: expect.stringContaining('Draft instructions.') })
    expect(face.refresh).toHaveBeenCalledOnce()
  })

  it('loads and submits the observed revision; a stale edit leaves its draft visible', async () => {
    const open = vi.fn().mockResolvedValue({ ok: true, value: { content: 'Original instructions', revision: 'rev-1' } })
    const update = vi.fn().mockResolvedValue({ ok: false, error: { code: 'skillManagement/conflict' } })
    const { instance, face, view } = setup(false, { open, update, create: vi.fn(), remove: vi.fn() })
    const local = entry('alpha', { layer: 'user-dsh' })
    act(() => { instance.actions.load({ presetId: null, cwd: '/work', entries: [local] }) })
    fireEvent.click(view.getByRole('button', { name: /alpha/ }))
    fireEvent.click(view.getByRole('button', { name: zh.skillEdit }))
    const textarea = await view.findByLabelText(zh.skillInstructions)
    if (!(textarea instanceof HTMLTextAreaElement)) throw new Error('Expected an instruction editor')
    const modal = within(view.getByRole('dialog'))
    fireEvent.change(textarea, { target: { value: 'Changed instructions' } })
    fireEvent.click(modal.getByRole('button', { name: zh.skillSave }))
    expect((await modal.findByRole('alert')).textContent).toContain(zh.skillConflict)
    expect(textarea.value).toBe('Changed instructions')
    expect(modal.getByRole<HTMLButtonElement>('button', { name: zh.skillSave }).disabled).toBe(true)
    expect(update).toHaveBeenCalledWith({ name: 'alpha', inventoryPath: local.path, revision: 'rev-1', content: 'Changed instructions' })
    expect(face.refresh).not.toHaveBeenCalled()
  })
})
