// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { en } from '../src/client/locale.ts'
import { Settings } from '../src/client/settings.tsx'
import type { T } from '../src/client/view.ts'
import { maxPipelineConcurrency } from '../src/milestones.ts'

const translate: T = (key, params) => en[key].replace(/\{(\w+)\}/gu, (token, name: string) => String(params?.[name] ?? token))
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const quota = (name: string) => screen.getByRole<HTMLInputElement>('spinbutton', { name })
const defaultAnalysis = () => screen.getByRole<HTMLButtonElement>('switch', { name: en.settingsDefaultAnalysis })
const designMode = (name: string) => within(screen.getByRole('radiogroup', { name: en.settingsDefaultDesign }))
  .getByRole<HTMLInputElement>('radio', { name })
const succeeded = async (): Promise<RemoteResult<void>> => ({ ok: true, value: undefined })
const commands = () => ({ setDefaults: vi.fn(succeeded), setConcurrency: vi.fn(succeeded), setWorkflowDiagram: vi.fn(succeeded) })

const step = (direction: 'settingsIncreaseLimit' | 'settingsDecreaseLimit', role: string) => button(translate(direction, { role }))

afterEach(cleanup)

describe('pipeline settings', () => {
  it('saves defaults independently while leaving a pending concurrency edit', async () => {
    const pending = Promise.withResolvers<RemoteResult<void>>()
    const actions = { ...commands(), setDefaults: vi.fn(() => pending.promise) }
    const props = { t: translate, commands: actions, readOnly: false, active: true }
    const { rerender } = render(<Settings {...props} state={{}} />)
    fireEvent.click(button(en.settingsBalanced))
    expect(quota(en.settingsAnalystLimit).value).toBe('3')
    expect(quota(en.settingsDesignerLimit).value).toBe('3')
    expect(screen.getByText('10 of 10 slots allocated')).toBeTruthy()

    fireEvent.click(defaultAnalysis())
    expect(designMode(en.settingsInteractiveDesign).checked).toBe(true)
    fireEvent.click(designMode(en.settingsAutomaticDesign))
    expect(designMode(en.settingsAutomaticDesign).checked).toBe(true)
    fireEvent.click(button(en.settingsSaveDefaults))
    const defaults = { analysis: false, design: 'automatic', audit: true } as const
    expect(actions.setDefaults).toHaveBeenCalledWith(defaults)
    expect(actions.setConcurrency).not.toHaveBeenCalled()
    expect(button(en.settingsSaving).disabled).toBe(true)
    expect(button(en.settingsSaveConcurrency).disabled).toBe(false)
    await act(async () => { pending.resolve({ ok: true, value: undefined }) })
    rerender(<Settings {...props} state={{ defaults }} />)
    expect(screen.getByText(en.settingsDefaultsSaved)).toBeTruthy()
    expect(defaultAnalysis().getAttribute('aria-checked')).toBe('false')
    expect(quota(en.settingsAnalystLimit).value).toBe('3')
  })

  it('steps individual limits, honors the limits and worktree restrictions, and applies presets to the draft', () => {
    const actions = commands()
    render(<Settings t={translate} commands={actions} state={{}} active readOnly={false} />)
    const worktrees = screen.getByRole<HTMLButtonElement>('switch', { name: en.settingsWorktrees })
    expect(worktrees.disabled).toBe(true)
    expect(worktrees.getAttribute('aria-checked')).toBe('false')
    expect(document.getElementById(worktrees.getAttribute('aria-describedby') ?? '')?.textContent).toBe(en.settingsWorktreesUnavailable)
    for (const role of [en.settingsDeveloperLimit, en.settingsReworkLimit]) {
      expect(quota(role).disabled).toBe(false)
      expect(quota(role).value).toBe('1')
      expect(step('settingsDecreaseLimit', role).disabled).toBe(true)
      expect(step('settingsIncreaseLimit', role).disabled).toBe(false)
    }

    const analyst = quota(en.settingsAnalystLimit)
    fireEvent.click(step('settingsIncreaseLimit', en.settingsAnalystLimit))
    expect(analyst.value).toBe('3')
    expect(screen.getByText('9 of 10 slots allocated')).toBeTruthy()
    fireEvent.click(step('settingsDecreaseLimit', en.settingsAnalystLimit))
    fireEvent.click(step('settingsDecreaseLimit', en.settingsAnalystLimit))
    expect(analyst.value).toBe('1')
    expect(step('settingsDecreaseLimit', en.settingsAnalystLimit).disabled).toBe(true)
    const global = quota(en.settingsGlobalLimit)
    fireEvent.change(global, { target: { value: String(maxPipelineConcurrency - 1) } })
    fireEvent.click(step('settingsIncreaseLimit', en.settingsGlobalLimit))
    expect(global.value).toBe(String(maxPipelineConcurrency))
    expect(step('settingsIncreaseLimit', en.settingsGlobalLimit).disabled).toBe(true)
    fireEvent.change(analyst, { target: { value: '' } })
    expect(screen.getByText(en.settingsQuotaPending)).toBeTruthy()
    fireEvent.click(step('settingsIncreaseLimit', en.settingsAnalystLimit))
    expect(analyst.value).toBe('1')

    fireEvent.click(button(en.settingsBalanced))
    expect(screen.getByText('10 of 10 slots allocated')).toBeTruthy()
    fireEvent.click(button(en.settingsConservative))
    expect(screen.getByText('8 of 10 slots allocated')).toBeTruthy()
    expect(button(en.settingsSaveConcurrency).disabled).toBe(true)
    expect(actions.setConcurrency).not.toHaveBeenCalled()
  })

  it('rejects invalid limits locally and retains a valid draft after a refused save', async () => {
    const actions = { ...commands(), setConcurrency: vi.fn(async (): Promise<RemoteResult<void>> => ({
      ok: false, error: new RemoteError('requirementsPipeline/refused', 'Invalid limits', { reason: 'invalid' }),
    })) }
    const props = { t: translate, commands: actions, state: {}, active: true }
    const { rerender } = render(<Settings {...props} readOnly={false} />)
    fireEvent.change(quota(en.settingsGlobalLimit), { target: { value: '7' } })
    expect(screen.getByText(en.settingsQuotaExceeded)).toBeTruthy()
    expect(button(en.settingsSaveConcurrency).disabled).toBe(true)
    expect(actions.setConcurrency).not.toHaveBeenCalled()
    fireEvent.change(quota(en.settingsGlobalLimit), { target: { value: '12.5' } })
    expect(screen.getByText('Enter a whole number from 1 to 50.')).toBeTruthy()
    expect(button(en.settingsSaveConcurrency).disabled).toBe(true)
    fireEvent.change(quota(en.settingsGlobalLimit), { target: { value: '12' } })
    fireEvent.click(button(en.settingsSaveConcurrency))
    expect(actions.setConcurrency).toHaveBeenCalledWith({ global: 12, analysis: 2, design: 2, development: 1, rework: 1, audit: 2 })
    expect((await screen.findByRole('alert')).textContent).toBe(en.invalidRequest)
    expect(quota(en.settingsGlobalLimit).value).toBe('12')
    rerender(<Settings {...props} readOnly />)
    expect(quota(en.settingsGlobalLimit).disabled).toBe(true)
    expect(step('settingsIncreaseLimit', en.settingsGlobalLimit).disabled).toBe(true)
    expect(defaultAnalysis().disabled).toBe(true)
    expect(designMode(en.settingsAutomaticDesign).disabled).toBe(true)
  })

  it('expands within Settings and retains drafts when the forms reappear', () => {
    render(<Settings t={translate} commands={commands()} state={{}} active readOnly={false} />)
    fireEvent.click(defaultAnalysis())
    fireEvent.click(button(en.settingsBalanced))
    fireEvent.click(button(en.workflowExpand))
    expect(screen.queryByRole('heading', { name: en.settingsTitle })).toBeNull()
    expect(screen.queryByRole('form', { name: en.settingsDefaults })).toBeNull()
    expect(screen.queryByRole('form', { name: en.settingsConcurrency })).toBeNull()
    fireEvent.click(button(en.workflowCollapse))
    expect(defaultAnalysis().getAttribute('aria-checked')).toBe('false')
    expect(quota(en.settingsAnalystLimit).value).toBe('3')
  })
})
