// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en } from '../src/client/locale.ts'
import { SettingsWorkflow } from '../src/client/settings-workflow.tsx'
import type { Commands, T } from '../src/client/view.ts'
import { initialWorkflowDiagram, type WorkflowDiagramNode } from '../src/workflow-diagram.ts'

afterEach(cleanup)

const t: T = (key, params) => en[key].replace(/\{(\w+)\}/gu, (token, name: string) => String(params?.[name] ?? token))
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const input = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name })
const select = (name: string) => screen.getByRole<HTMLSelectElement>('combobox', { name })
const nodeLabel = (name: string, kind: string) => t('workflowNodeLabel', { name, kind })
const success = async (): Promise<RemoteResult<void>> => ({ ok: true, value: undefined })

function renderWorkflow(save: Commands['setWorkflowDiagram'] = success, readOnly = false) {
  const diagram = initialWorkflowDiagram()
  function Harness() {
    const [expanded, setExpanded] = useState(false)
    return <SettingsWorkflow diagram={diagram} t={t} save={save} readOnly={readOnly}
      expanded={expanded} onExpandedChange={setExpanded} />
  }
  return render(<Harness />)
}

function edit() {
  fireEvent.click(button(en.workflowExpand))
  fireEvent.click(button(en.workflowEdit))
}

describe('workflow settings editor', () => {
  it('shows the archive defaults and clears a saved filename override', async () => {
    const save = vi.fn<Commands['setWorkflowDiagram']>(success)
    renderWorkflow(save)
    edit()
    for (const [name, kind, file] of [
      [en.analysis, en.workflowStart, 'analysis.md'],
      [en.design, en.workflowMilestone, 'design.md'],
      [en.development, en.workflowMilestone, 'implementation.md'],
      [en.rework, en.workflowRework, 'rework.md'],
      [en.audit, en.workflowMilestone, 'audit.md'],
      [en.acceptance, en.workflowMilestone, 'review.md'],
      [en.done, en.workflowEnd, 'completion.md'],
    ] as const) {
      fireEvent.click(button(nodeLabel(name, kind)))
      expect(input(en.workflowDocumentName).value).toBe(file)
    }
    fireEvent.change(input(en.workflowDocumentName), { target: { value: 'handoff.md' } })
    fireEvent.click(button(en.workflowSave))
    expect(await screen.findByText(en.workflowSaved)).toBeTruthy()
    expect(save.mock.calls[0]?.[0].nodes.find((node: WorkflowDiagramNode) => node.id === 'done')?.documentName).toBe('handoff.md')
    fireEvent.change(input(en.workflowDocumentName), { target: { value: '' } })
    expect(input(en.workflowDocumentName).value).toBe('')
    fireEvent.click(button(en.workflowSave))
    expect(await screen.findByText(en.workflowSaved)).toBeTruthy()
    expect(save.mock.calls[1]?.[0].nodes.find((node: WorkflowDiagramNode) => node.id === 'done')).not.toHaveProperty('documentName')
    expect(input(en.workflowDocumentName).value).toBe('completion.md')
  })

  it('shows automation on every node and saves changes to the defaults', async () => {
    const save = vi.fn<Commands['setWorkflowDiagram']>(success)
    renderWorkflow(save)
    edit()
    for (const name of [en.analysis, en.development, en.rework, en.audit]) {
      const ordinary = name === en.rework ? en.workflowRework : en.workflowMilestone
      const kind = name === en.analysis ? en.workflowStart : ordinary
      fireEvent.click(button(nodeLabel(name, kind)))
      expect(screen.getByRole('switch', { name: en.workflowEnableAutomation, checked: true })).toBeTruthy()
    }
    for (const [name, kind] of [
      [en.design, en.workflowMilestone], [en.acceptance, en.workflowMilestone], [en.done, en.workflowEnd],
    ] as const) {
      fireEvent.click(button(nodeLabel(name, kind)))
      fireEvent.click(screen.getByRole('switch', { name: en.workflowEnableAutomation, checked: false }))
      expect(screen.getByRole('switch', { name: en.workflowEnableAutomation, checked: true })).toBeTruthy()
    }
    fireEvent.click(button(nodeLabel(en.analysis, en.workflowStart)))
    fireEvent.click(screen.getByRole('switch', { name: en.workflowEnableAutomation }))
    expect(screen.getByRole('switch', { name: en.workflowEnableAutomation, checked: false })).toBeTruthy()
    expect(save).not.toHaveBeenCalled()
    fireEvent.click(button(en.workflowSave))
    expect(await screen.findByText(en.workflowSaved)).toBeTruthy()
    expect(save.mock.calls[0]?.[0].nodes.find((node: WorkflowDiagramNode) => node.id === 'analysis')?.automatic).toBe(false)
    for (const id of ['design', 'acceptance', 'done']) {
      expect(save.mock.calls[0]?.[0].nodes.find((node: WorkflowDiagramNode) => node.id === id)?.automatic).toBe(true)
    }
  })

  it('restores mode focus and keeps a keyboard-edited draft until it is saved', async () => {
    const save = vi.fn<Commands['setWorkflowDiagram']>(success)
    renderWorkflow(save)
    edit()
    expect(document.activeElement).toBe(button(en.workflowFinish))
    const analysis = button(nodeLabel(en.analysis, en.workflowStart))
    fireEvent.keyDown(analysis, { key: 'ArrowDown', shiftKey: true })
    fireEvent.change(input(en.workflowName), { target: { value: 'Plan the requirement' } })
    fireEvent.keyDown(input(en.workflowName), { key: 'Escape' })
    expect(document.activeElement).toBe(button(en.workflowEdit))
    expect(screen.getByText(en.workflowResumeDraft)).toBeTruthy()
    fireEvent.keyDown(button(en.workflowEdit), { key: 'Escape' })
    expect(document.activeElement).toBe(button(en.workflowExpand))
    edit()
    expect(button(nodeLabel('Plan the requirement', en.workflowStart))).toBeTruthy()
    fireEvent.click(button(en.workflowSave))
    expect(await screen.findByText(en.workflowSaved)).toBeTruthy()
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0]?.[0].nodes.find((node: WorkflowDiagramNode) => node.id === 'analysis')).toMatchObject({ name: 'Plan the requirement', y: 74 })
    fireEvent.click(button(en.workflowCollapse))
    expect(screen.getByText('Plan the requirement')).toBeTruthy()
  })

  it('validates missing routes before saving and preserves edits when the Host refuses a save', async () => {
    const save = vi.fn<Commands['setWorkflowDiagram']>(async () => ({
      ok: false, error: new RemoteError('requirementsPipeline/refused', 'Rejected workflow', { reason: 'invalid' }),
    }))
    renderWorkflow(save)
    edit()
    fireEvent.click(button(en.workflowAdd))
    fireEvent.change(input(en.workflowName), { target: { value: 'Release review' } })
    fireEvent.change(input(en.workflowId), { target: { value: 'release-review' } })
    fireEvent.click(button(en.workflowAddSubmit))
    fireEvent.click(screen.getByRole('checkbox', { name: en.audit }))
    fireEvent.click(button(nodeLabel(en.analysis, en.workflowStart)))
    fireEvent.change(select(en.workflowPassDestination), { target: { value: 'release-review' } })
    fireEvent.click(button(en.workflowSave))
    expect(screen.getByRole('alert').textContent).toBe(en.workflowIssueMissingPass)
    expect(document.activeElement?.textContent).toBe('Release review')
    expect(save).not.toHaveBeenCalled()
    fireEvent.change(select(en.workflowPassDestination), { target: { value: 'design' } })
    fireEvent.click(button(en.workflowSave))
    expect((await screen.findByRole('alert')).textContent).toBe(en.invalidRequest)
    expect(input(en.workflowName).value).toBe('Release review')
    expect(save.mock.calls[0]?.[0].nodes.find((node: WorkflowDiagramNode) => node.id === 'release-review')?.roleStages).toEqual(['audit'])
    fireEvent.click(button(en.workflowReset))
    expect(screen.queryByRole('button', { name: nodeLabel('Release review', en.workflowMilestone) })).toBeNull()
    expect(button(en.workflowSave).disabled).toBe(true)
  })

  it('simulates pass, return, and restart without allowing a stale profile to save', () => {
    const save = vi.fn<Commands['setWorkflowDiagram']>(success)
    renderWorkflow(save, true)
    fireEvent.click(button(en.workflowExpand))
    expect(button(en.workflowEdit).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(button(en.workflowEdit))
    expect(screen.queryByRole('button', { name: en.workflowSave })).toBeNull()
    fireEvent.click(button(en.workflowSimulate))
    const inspector = screen.getByRole('complementary', { name: en.workflowSimulate })
    const pass = within(inspector).getByRole('button', { name: en.workflowPass })
    const returned = within(inspector).getByRole('button', { name: en.workflowReturn })
    expect(returned.getAttribute('aria-disabled')).toBe('true')
    for (let i = 0; i < 3; i++) fireEvent.click(pass)
    fireEvent.click(returned)
    expect(within(inspector).getByRole('status').textContent).toBe(t('workflowSimulationCurrent', { name: en.rework }))
    expect(within(inspector).getAllByRole('listitem').at(-1)?.textContent).toContain(en.workflowReturn)
    for (let i = 0; i < 3; i++) fireEvent.click(pass)
    expect(within(inspector).getByRole('status').textContent).toBe(en.workflowSimulationDone)
    expect(pass.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(button(en.workflowRestart))
    expect(within(inspector).getAllByRole('listitem')).toHaveLength(1)
    expect(save).not.toHaveBeenCalled()
  })
})
