// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, expect, it, vi } from 'vitest'
import { beginWorkflow, starterWorkflows, standardWorkflow } from '../src/graph.ts'
import { initialState } from './profile.client.ts'
import { Board } from '../src/client/board.tsx'
import { RollbackDialog } from '../src/client/rollback-dialog.tsx'
import { Roles } from '../src/client/roles.tsx'
import { en } from '../src/client/locale.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { Commands, T } from '../src/client/view.ts'
import type { InitialAnalysis, PipelineScheduleRule, PipelineState, RequirementId, RepositoryId, RoleProfile, Run, RunId } from '../src/types.ts'

const itemId = 'requirement-1' as RequirementId
const repoA = 'repo-a' as RepositoryId
const repoB = 'repo-b' as RepositoryId
const repoC = 'repo-c' as RepositoryId
const repositories = [
  { id: repoA, path: '/first/product' }, { id: repoB, path: '/first/api' }, { id: repoC, path: '/second/worker' },
]
const defaultRoot = '/host/default'
const analysisRoot = '/host/analysis'
const previewDefault = { ok: true, value: { kind: 'default', path: defaultRoot } } as const
const t: T = (key, params = {}) => en[key].replace(/\{(\w+)\}/gu, (token, name: string) => String(params[name] ?? token))

const unexpected = async (): Promise<never> => { throw new Error('Unexpected pipeline command') }

function visit(stage: string, number = 1) {
  return beginWorkflow(starterWorkflows()[0]!.versions[0]!.definition, { template: standardWorkflow, version: 1 },
    { priority: 'normal', repository: false, related: false, criteria: false }, stage, number - 1)
}

function fixture(overrides: Partial<Commands> = {}): Commands {
  return {
    createMilestone: unexpected, createWithAnalysis: unexpected, setRepositories: unexpected, addCriterion: unexpected,
    activity: unexpected, history: unexpected, runDetail: unexpected,
    documentHistory: unexpected, documentRevision: unexpected, linkChangeRequest: unexpected, refreshEvidence: unexpected,
    modelCatalog: unexpected, saveRole: unexpected,
    saveWorkflow: unexpected, setDefaultWorkflow: unexpected, disableWorkflow: unexpected,
    migrateWorkflow: unexpected, simulateWorkflow: unexpected, decideHuman: unexpected,
    pauseAutomation: unexpected, startRegistered: unexpected, previewCreation: unexpected, importRequirements: unexpected,
    block: unexpected, review: unexpected, setDefaults: unexpected, setConcurrency: unexpected,
    saveTemplate: unexpected, invoke: unexpected, setStageAutomatic: unexpected,
    addSchedule: unexpected, removeSchedule: unexpected, removeRequirement: unexpected,
    previewRollback: unexpected, prepareRollbackGit: unexpected, rollbackStage: unexpected,
    setPriority: unexpected, setAutoExcluded: unexpected,
    discover: unexpected, register: unexpected, inspect: unexpected, fetch: unexpected, change: unexpected,
    openSession: unexpected, openDesignDiscussion: unexpected, readDocument: unexpected, saveDocument: unexpected,
    previewAnalysis: async () => previewDefault,
    ...overrides,
  }
}

function openCreation(view: ReturnType<typeof render>) {
  fireEvent.click(view.getByRole('button', { name: en.create }))
  return within(view.getByRole('dialog', { name: en.create }))
}

function refusal(reason: 'workspace' | 'invalid' | 'running' | 'documentChanged') {
  return { ok: false, error: new RemoteError('requirementsPipeline/refused', 'Rejected by the Host', { reason }) } as const
}

afterEach(cleanup)

it('filters, limits and sorts cards independently with the board menus', () => {
  const state = initialState()
  state.requirements = Array.from({ length: 11 }, (_, index) => ({
    id: `requirement-${index}` as RequirementId, title: `Checkout ${index}`, description: '', repo: null,
    tasks: [], stage: 'design', workflow: visit('design'), visit: 1, block: '', feedback: '', automaticMilestones: [],
    waiting: index === 0 ? 'review' : 'manual', priority: index === 10 ? 'urgent' : 'normal',
  }))
  const view = render(<Board state={state} t={t} commands={fixture()} readOnly={false} />)
  const lane = within(view.getByRole('region', { name: en.design }))
  const choose = (label: string, value: string) => {
    fireEvent.click(view.getByRole('button', { name: name => name.startsWith(label + ' ') }))
    fireEvent.click(view.getByRole('menuitem', { name: value }))
  }
  expect(lane.getAllByRole('listitem')[0]!.textContent).toContain('Checkout 10')
  choose(en.boardLimit, t('boardPerLane', { count: 10 }))
  expect(lane.getAllByRole('listitem')).toHaveLength(10)
  choose(en.activityFilter, en.activityPending)
  expect(lane.getAllByRole('listitem')).toHaveLength(1)
  expect(lane.getByRole('button', { name: 'Checkout 0' })).toBeTruthy()
  choose(en.activityFilter, en.activityAll)
  choose(en.boardSort, en.boardLastInvocation)
  expect(lane.getAllByRole('listitem')[0]!.textContent).toContain('Checkout 0')
  choose(en.boardLimit, en.boardLimitAll)
  expect(lane.getAllByRole('listitem')).toHaveLength(11)
})

it('keeps older prompts available only for reading history when selecting role bindings', () => {
  const state = initialState()
  state.templates = [{ id: 'technical-analysis', versions: [
    { version: 1, prompt: 'First draft' }, { version: 2, prompt: 'Second draft' },
  ] }]
  const view = render(<Roles state={state} commands={fixture()} t={t} busy={false} action={vi.fn()} refresh={vi.fn()} />)
  fireEvent.click(view.getByRole('tab', { name: en.roleSource }))
  const source = within(view.getByRole('tabpanel', { name: en.roleSource }))
  fireEvent.click(source.getByRole('button', { name: en.roleVersionChoice + ' v2' }))
  fireEvent.click(view.getByRole('menuitem', { name: 'v1' }))
  expect(source.getByRole('textbox')).toHaveProperty('value', 'First draft')
  const bindings = t('roleBindingTitle', { stage: en.roleAnalysisName })
  fireEvent.click(view.getByRole('button', { name: bindings }))
  const dialog = within(view.getByRole('dialog', { name: bindings }))
  fireEvent.click(dialog.getByRole('button', { name: name => name.startsWith(en.run + ' ') }))
  expect(view.getAllByRole('menuitem').map(entry => entry.textContent)).toEqual([en.roleAnalysisName + ' · v2'])
})

it('opens the selected role only in a dialog and leaves prompt edits intact when dismissed', () => {
  const state = initialState()
  state.templates = [{ id: 'rework', versions: [{ version: 1, prompt: 'Rework the change' }] }]
  state.roles.rework = { calls: { run: { template: 'rework', version: 1 } } }
  const saveRole = vi.fn<Commands['saveRole']>()
  const props = { state, commands: fixture({ saveRole }), t, busy: false, action: vi.fn(), refresh: vi.fn() }
  const view = render(<Roles {...props} />)
  const prompt = view.getByRole('textbox', { name: en.roleMarkdown })
  fireEvent.change(prompt, { target: { value: 'Unsubmitted prompt' } })
  expect(view.queryByLabelText(en.roleProfileId)).toBeNull()
  expect(view.queryByRole('button', { name: en.roleCatalog })).toBeNull()
  const name = t('roleBindingTitle', { stage: en.roleReworkName })
  const edit = view.getByRole('button', { name })
  edit.focus()
  fireEvent.click(edit)
  const dialog = within(view.getByRole('dialog', { name }))
  expect(dialog.getByLabelText(en.roleProfileId)).toMatchObject({ value: 'rework', readOnly: true })
  expect(dialog.getByLabelText(en.roleProfileName)).toBe(document.activeElement)
  expect(dialog.getByRole('button', { name: en.flowRole + ' ' + en.rework })).toHaveProperty('disabled', true)
  expect(dialog.getByRole('button', { name: en.roleModelSave })).toHaveProperty('disabled', true)
  fireEvent.change(dialog.getByLabelText(en.roleDeny), { target: { value: 'extra_tool' } })
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(view.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(edit)
  expect(prompt).toHaveProperty('value', 'Unsubmitted prompt')
  fireEvent.click(edit)
  expect(view.getByLabelText(en.roleDeny)).toHaveProperty('value', '')
  view.rerender(<Roles {...props} active={false} />)
  expect(view.queryByRole('dialog')).toBeNull()
  expect(saveRole).not.toHaveBeenCalled()
})

it('saves both design bindings with the existing model, restrictions and revision in one request', async () => {
  const state = initialState()
  state.templates = ['design-chat', 'design-finalize'].map(id => ({
    id, versions: [{ version: 1, prompt: 'Earlier' }, { version: 2, prompt: 'Latest' }],
  }))
  const profile: RoleProfile = {
    id: 'design', name: 'design', stage: 'design', calls: state.roles.design.calls, revision: 3,
    model: { provider: 'fixture', model: 'writer', reasoningEffort: 'low' }, deniedTools: ['tool_a'],
  }
  state.roleProfiles = [profile]
  const pending = Promise.withResolvers<Awaited<ReturnType<Commands['saveRole']>>>()
  const saveRole = vi.fn<Commands['saveRole']>(() => pending.promise)
  const view = render(<Roles state={state} commands={fixture({ saveRole })} t={t} busy={false} action={vi.fn()} refresh={vi.fn()} />)
  const name = t('roleBindingTitle', { stage: en.roleDesignName })
  fireEvent.click(view.getByRole('button', { name }))
  const dialog = within(view.getByRole('dialog', { name }))
  expect(dialog.getByLabelText(en.roleDeny)).toHaveProperty('value', 'tool_a')
  for (const [trigger, label] of [[en.chat, en.roleDesignChatName], [en.finalize, en.roleDesignFinalizeName]] as const) {
    fireEvent.click(dialog.getByRole('button', { name: text => text.startsWith(trigger + ' ') }))
    fireEvent.click(view.getByRole('menuitem', { name: label + ' · v2' }))
  }
  const save = dialog.getByRole('button', { name: en.roleModelSave })
  fireEvent.click(save)
  expect(save).toHaveProperty('disabled', true)
  expect(dialog.getByRole('button', { name: en.cancel })).toHaveProperty('disabled', true)
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(view.getByRole('dialog', { name })).toBeTruthy()
  expect(saveRole).toHaveBeenCalledExactlyOnceWith({ ...profile, calls: {
    chat: { template: 'design-chat', version: 2 }, finalize: { template: 'design-finalize', version: 2 },
  } })
  await act(async () => { pending.resolve({ ok: true, value: undefined }) })
  expect(view.queryByRole('dialog')).toBeNull()
  expect(view.getByText(en.roleSaved)).toBeTruthy()
})

it('adds distinct current candidates, promotes one and removes another before a single save', async () => {
  const state = initialState()
  state.templates = ['technical-analysis', 'code', 'tests', 'review'].map(id => ({
    id, versions: [{ version: 1, prompt: 'Earlier' }, { version: 2, prompt: 'Latest' }],
  }))
  const saveRole = vi.fn<Commands['saveRole']>().mockResolvedValue({ ok: true, value: undefined })
  const view = render(<Roles state={state} commands={fixture({ saveRole })} t={t} busy={false} action={vi.fn()} refresh={vi.fn()} />)
  const title = t('roleBindingTitle', { stage: en.roleAnalysisName })
  fireEvent.click(view.getByRole('button', { name: title }))
  const dialog = within(view.getByRole('dialog', { name: title }))
  const trigger = en.run
  const add = dialog.getByRole('button', { name: t('roleAddBinding', { trigger }) })
  fireEvent.click(add)
  expect(view.getAllByRole('menuitem').map(entry => entry.textContent)).toEqual(['code · v2', 'tests · v2', 'review · v2'])
  fireEvent.click(view.getByRole('menuitem', { name: 'code · v2' }))
  fireEvent.click(add)
  expect(view.getAllByRole('menuitem').map(entry => entry.textContent)).toEqual(['tests · v2', 'review · v2'])
  fireEvent.click(view.getByRole('menuitem', { name: 'tests · v2' }))
  fireEvent.click(add)
  fireEvent.click(view.getByRole('menuitem', { name: 'review · v2' }))
  expect(add).toHaveProperty('disabled', true)
  fireEvent.click(dialog.getByRole('button', { name: t('roleRemoveBinding', { trigger, template: 'tests' }) }))
  expect(add).toHaveProperty('disabled', false)
  fireEvent.click(dialog.getByRole('button', { name: t('rolePromoteBinding', { trigger, template: 'code' }) }))
  expect(dialog.getByRole('button', { name: t('roleDefaultBinding', { trigger }) + ' code · v2' })).toBeTruthy()
  expect(saveRole).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: en.roleModelSave })) })
  expect(saveRole).toHaveBeenCalledExactlyOnceWith({
    id: 'analysis', stage: 'analysis', name: 'analysis', revision: 0, deniedTools: [],
    calls: { run: { template: 'code', version: 2 } },
    alternatives: { run: [{ template: 'technical-analysis', version: 1 }, { template: 'review', version: 2 }] },
  })
})

it('distinguishes bindings for the same prompt in discussion and finalization on a role card', () => {
  const state = initialState()
  const shared = { template: 'shared', version: 1 }
  state.templates = [{ id: shared.template, versions: [{ version: 1, prompt: 'Shared prompt' }] }]
  state.roleProfiles = [{ id: 'design', name: 'design', stage: 'design', revision: 1, calls: state.roles.design.calls,
    alternatives: { chat: [shared], finalize: [shared] }, deniedTools: [] }]
  const view = render(<Roles state={state} commands={fixture()} t={t} busy={false} action={vi.fn()} refresh={vi.fn()} />)
  for (const trigger of [en.chat, en.finalize]) {
    expect(view.getByText(t('roleCandidateLabel', { trigger, prompt: 'shared · v1' }))).toBeTruthy()
    expect(view.getByText(t('roleAlternativeEntry', { stage: en.roleDesignName, trigger, version: 1 }))).toBeTruthy()
  }
})

it('edits discussion and finalization candidates independently without carrying them into a new stage', async () => {
  const state = initialState()
  state.templates = ['technical-analysis', 'design-chat', 'design-finalize', 'support'].map(id => ({
    id, versions: [{ version: 1, prompt: id }],
  }))
  const saveRole = vi.fn<Commands['saveRole']>().mockResolvedValue({ ok: true, value: undefined })
  const view = render(<Roles state={state} commands={fixture({ saveRole })} t={t} busy={false} action={vi.fn()} refresh={vi.fn()} />)
  fireEvent.click(view.getByRole('button', { name: en.roleNewProfile }))
  const dialog = within(view.getByRole('dialog'))
  const stage = (name: string) => {
    fireEvent.click(dialog.getByRole('button', { name: label => label.startsWith(en.flowRole + ' ') }))
    fireEvent.click(view.getByRole('menuitem', { name }))
  }
  stage(en.design)
  for (const trigger of [en.chat, en.finalize]) {
    fireEvent.click(dialog.getByRole('button', { name: t('roleAddBinding', { trigger }) }))
    fireEvent.click(view.getByRole('menuitem', { name: 'support · v1' }))
  }
  fireEvent.click(dialog.getByRole('button', { name: t('roleRemoveBinding', { trigger: en.chat, template: 'support' }) }))
  expect(dialog.getByRole('button', { name: t('roleRemoveBinding', { trigger: en.finalize, template: 'support' }) })).toBeTruthy()
  stage(en.analysis)
  fireEvent.change(dialog.getByLabelText(en.roleProfileId), { target: { value: 'other' } })
  fireEvent.change(dialog.getByLabelText(en.roleProfileName), { target: { value: 'Other' } })
  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: en.roleModelSave })) })
  expect(saveRole.mock.calls[0]?.[0].alternatives).toBeUndefined()
  expect(saveRole.mock.calls[0]?.[0].calls).toEqual(state.roles.analysis.calls)
})

it('creates an independent role using the latest prompts of the selected stage', async () => {
  const state = initialState()
  state.templates = ['technical-analysis', 'design-chat', 'design-finalize'].map(id => ({
    id, versions: [{ version: 1, prompt: 'Earlier' }, { version: 2, prompt: 'Latest' }],
  }))
  const saveRole = vi.fn<Commands['saveRole']>().mockResolvedValue({ ok: true, value: undefined })
  const view = render(<Roles state={state} commands={fixture({ saveRole })} t={t} busy={false} action={vi.fn()} refresh={vi.fn()} />)
  fireEvent.click(view.getByRole('button', { name: en.roleNewProfile }))
  const dialog = within(view.getByRole('dialog', { name: en.roleNewProfile }))
  const id = dialog.getByLabelText(en.roleProfileId)
  expect(document.activeElement).toBe(id)
  fireEvent.change(id, { target: { value: 'Design role' } })
  expect(dialog.getByRole('alert').textContent).toBe(en.roleIdInvalid)
  fireEvent.change(id, { target: { value: 'design-review' } })
  fireEvent.change(dialog.getByLabelText(en.roleProfileName), { target: { value: 'Design review' } })
  fireEvent.click(dialog.getByRole('button', { name: en.flowRole + ' ' + en.analysis }))
  fireEvent.click(view.getByRole('menuitem', { name: en.design }))
  expect(dialog.queryByRole('button', { name: /^Run /u })).toBeNull()
  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: en.roleModelSave })) })
  expect(saveRole).toHaveBeenCalledExactlyOnceWith({
    id: 'design-review', stage: 'design', name: 'Design review', revision: 0, deniedTools: [],
    calls: { chat: { template: 'design-chat', version: 2 }, finalize: { template: 'design-finalize', version: 2 } },
  })
  expect(state.roles.design.calls.chat?.version).toBe(1)
  expect(view.queryByRole('dialog')).toBeNull()
})

it('reserves role IDs and keeps a custom role draft on failure without replacing its pinned prompt', async () => {
  const state = initialState()
  state.templates = [{ id: 'technical-analysis', versions: [{ version: 1, prompt: 'First' }, { version: 2, prompt: 'Second' }] }]
  const profile: RoleProfile = { id: 'review', name: 'Reviewer', stage: 'analysis', revision: 4, calls: state.roles.analysis.calls, deniedTools: [] }
  state.roleProfiles = [profile]
  const saveRole = vi.fn<Commands['saveRole']>().mockResolvedValueOnce(refusal('documentChanged'))
  const props = { commands: fixture({ saveRole }), state, t, busy: false, action: vi.fn(), refresh: vi.fn() }
  const view = render(<Roles {...props} />)
  fireEvent.click(view.getByRole('button', { name: en.roleNewProfile }))
  const create = within(view.getByRole('dialog', { name: en.roleNewProfile }))
  fireEvent.change(create.getByLabelText(en.roleProfileName), { target: { value: 'Second reviewer' } })
  for (const id of ['analysis', 'review']) {
    fireEvent.change(create.getByLabelText(en.roleProfileId), { target: { value: id } })
    expect(create.getByRole('alert').textContent).toBe(en.roleIdInUse)
    expect(create.getByRole('button', { name: en.roleModelSave })).toHaveProperty('disabled', true)
  }
  fireEvent.click(create.getByRole('button', { name: en.cancel }))
  const name = t('roleBindingTitle', { stage: profile.name })
  fireEvent.click(view.getByRole('button', { name }))
  const dialog = within(view.getByRole('dialog', { name }))
  fireEvent.change(dialog.getByLabelText(en.roleDeny), { target: { value: ' tool_b \n\ntool_c' } })
  const save = dialog.getByRole('button', { name: en.roleModelSave })
  view.rerender(<Roles {...props} busy />)
  expect(save).toHaveProperty('disabled', true)
  view.rerender(<Roles {...props} state={{ ...state, roleProfiles: [{ ...profile, revision: 5 }] }} />)
  await act(async () => { fireEvent.click(save) })
  expect(saveRole).toHaveBeenCalledExactlyOnceWith({ ...profile, deniedTools: ['tool_b', 'tool_c'] })
  expect(dialog.getByRole('alert').textContent).toBe(en.roleBindingChanged)
  expect(dialog.getByLabelText(en.roleDeny)).toHaveProperty('value', ' tool_b \n\ntool_c')
  expect(save).toHaveProperty('disabled', false)
})

it('previews single and linked checkouts and keeps the directory draft when hidden or rejected', async () => {
  const state = { ...initialState(), repositories }
  delete state.defaults
  const previewAnalysis = vi.fn<Commands['previewAnalysis']>(async (repo: RepositoryId | null, related: RepositoryId[], directoryName?: string) => {
    if (repo === null) return previewDefault
    if (!related.length) return { ok: true, value: { kind: 'repository', path: '/canonical/product' } }
    if (directoryName === 'taken') return refusal('workspace')
    return { ok: true, value: { kind: 'symlink', path: directoryName ? `${analysisRoot}/${directoryName}` : null,
      analysisRoot, links: [{ name: 'worker', target: '/canonical/worker' }] } }
  })
  const createWithAnalysis = vi.fn<Commands['createWithAnalysis']>().mockResolvedValue(refusal('workspace'))
  const view = render(<Board state={state} t={t} commands={fixture({ previewAnalysis, createWithAnalysis })} readOnly={false} />)
  const dialog = openCreation(view)
  expect(await dialog.findByText(defaultRoot)).toBeTruthy()
  expect(dialog.getByText(en.boardWorkspaceDefault)).toBeTruthy()
  fireEvent.change(dialog.getByLabelText(en.title), { target: { value: 'Deploy preview' } })
  fireEvent.change(dialog.getByLabelText(en.description), { target: { value: 'Retain the draft.' } })
  fireEvent.click(dialog.getByRole('checkbox', { name: repositories[0]!.path }))
  expect(await dialog.findByText('/canonical/product')).toBeTruthy()
  expect(dialog.getByText(en.boardWorkspaceRepository)).toBeTruthy()
  fireEvent.click(dialog.getByRole('checkbox', { name: repositories[1]!.path }))
  expect(await dialog.findByLabelText(en.boardWorkspaceDirectory)).toBeTruthy()
  fireEvent.click(dialog.getByRole('checkbox', { name: repositories[2]!.path }))
  const directory = await dialog.findByLabelText(en.boardWorkspaceDirectory)
  expect(dialog.getByText(en.boardWorkspaceSymlink)).toBeTruthy()
  expect(dialog.getByText('worker → /canonical/worker')).toBeTruthy()
  expect(dialog.getByRole('button', { name: en.createSubmit })).toHaveProperty('disabled', false)
  fireEvent.change(directory, { target: { value: 'taken' } })
  expect((await dialog.findByRole('alert')).textContent).toContain(en.boardWorkspaceFailed)
  expect(dialog.getByRole('button', { name: en.createSubmit })).toHaveProperty('disabled', true)
  fireEvent.change(directory, { target: { value: 'preview' } })
  expect(await dialog.findByText(`${analysisRoot}/preview`)).toBeTruthy()
  fireEvent.click(dialog.getByRole('checkbox', { name: repositories[2]!.path }))
  expect(await dialog.findByText(`${analysisRoot}/preview`)).toBeTruthy()
  fireEvent.click(dialog.getByRole('checkbox', { name: repositories[2]!.path }))
  expect(await dialog.findByLabelText(en.boardWorkspaceDirectory)).toHaveProperty('value', 'preview')
  expect(await dialog.findByText(`${analysisRoot}/preview`)).toBeTruthy()
  fireEvent.click(dialog.getByRole('button', { name: en.createSubmit }))
  expect((await dialog.findByRole('alert')).textContent).toContain(en.boardWorkspaceFailed)
  expect(dialog.getByLabelText(en.title)).toHaveProperty('value', 'Deploy preview')
  expect(dialog.getByLabelText(en.description)).toHaveProperty('value', 'Retain the draft.')
  expect(dialog.getByLabelText(en.boardWorkspaceDirectory)).toHaveProperty('value', 'preview')
  expect(createWithAnalysis).toHaveBeenCalledWith({ workflow: state.defaultWorkflow, designMode: 'interactive', title: 'Deploy preview', description: 'Retain the draft.', repo: repoA,
    relatedRepos: [repoB, repoC], priority: 'normal', tasks: [], directoryName: 'preview',
  })
})

it('uses the chosen primary checkout and priority without submitting on a menu click', async () => {
  const state = { ...initialState(), repositories, defaults: { analysis: false, audit: true } }
  const createWithAnalysis = vi.fn<Commands['createWithAnalysis']>().mockResolvedValue({ ok: true, value: itemId })
  const view = render(<Board state={state} t={t} commands={fixture({ createWithAnalysis })} readOnly={false} />)
  const dialog = openCreation(view)
  expect(view.getByRole('dialog').querySelector('select')).toBeNull()
  fireEvent.change(dialog.getByLabelText(en.title), { target: { value: 'Check routing' } })
  for (const repo of repositories.slice(0, 2)) fireEvent.click(dialog.getByRole('checkbox', { name: repo.path }))
  fireEvent.click(dialog.getByRole('button', { name: en.repository + ' ' + repositories[0]!.path }))
  fireEvent.click(view.getByRole('menuitem', { name: repositories[1]!.path }))
  fireEvent.click(dialog.getByRole('button', { name: en.priority + ' ' + en.normal }))
  fireEvent.click(view.getByRole('menuitem', { name: en.urgent }))
  expect(createWithAnalysis).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: en.createSubmit })) })
  expect(createWithAnalysis.mock.calls[0]![0]).toMatchObject({ repo: repoB, relatedRepos: [repoA], priority: 'urgent' })
})

it('maps a selected rollback branch to its numeric predecessor visit', async () => {
  const item = { id: itemId, title: 'Review both branches', description: '', repo: null, tasks: [],
    stage: 'audit' as const, visit: 4, block: '', feedback: '', automaticMilestones: [] }
  const previewRollback = vi.fn<Commands['previewRollback']>().mockResolvedValue({ ok: true, value: {
    from: 'audit', to: 'development', visit: 4, running: false, branches: [],
    predecessors: [{ visit: 2, nodeId: 'main', stage: 'development' }, { visit: 3, nodeId: 'related', stage: 'development' }],
  } })
  const rollbackStage = vi.fn<Commands['rollbackStage']>().mockResolvedValue({ ok: true, value: undefined })
  const commands = fixture({ previewRollback, rollbackStage })
  const view = render(<RollbackDialog item={item} visit={4} commands={commands} t={t} onClose={vi.fn()} />)
  fireEvent.click(await view.findByRole('button', { name: en.flowMapped + ' main · ' + en.development }))
  fireEvent.click(view.getByRole('menuitem', { name: 'related · ' + en.development }))
  await act(async () => { fireEvent.click(view.getByRole('button', { name: en.boardRollback })) })
  expect(rollbackStage).toHaveBeenCalledWith(itemId, 4, '', 3)
})

it('uses profile settings for new requirements and cancels previews when analysis is disabled there', async () => {
  const state = initialState()
  const preview = Promise.withResolvers<Awaited<ReturnType<Commands['previewAnalysis']>>>()
  const previewAnalysis = vi.fn<Commands['previewAnalysis']>(() => preview.promise)
  const createWithAnalysis = vi.fn<Commands['createWithAnalysis']>().mockResolvedValue({ ok: true, value: itemId })
  const view = render(<Board state={state} t={t} commands={fixture({ previewAnalysis, createWithAnalysis })} readOnly={false} />)
  const dialog = openCreation(view)
  expect((dialog.getByRole('status')).textContent).toContain(en.boardWorkspaceChecking)
  view.rerender(<Board state={{ ...state, defaults: { analysis: false, audit: false } }}
    t={t} commands={fixture({ previewAnalysis, createWithAnalysis })} readOnly={false} />)
  expect(previewAnalysis.mock.calls[0]?.[4]?.aborted).toBe(true)
  await act(async () => { preview.resolve(previewDefault) })
  expect(dialog.queryByText(defaultRoot)).toBeNull()
  const mode = within(dialog.getByRole('tablist', { name: en.boardDesignMode }))
  expect(mode.getByRole('tab', { name: en.boardDesignChat }).getAttribute('aria-selected')).toBe('true')
  fireEvent.click(mode.getByRole('tab', { name: en.boardDesignAuto }))
  expect(dialog.getByText(en.boardDesignOff)).toBeTruthy()
  fireEvent.change(dialog.getByLabelText(en.title), { target: { value: 'Skip analysis' } })
  fireEvent.click(dialog.getByRole('button', { name: en.createSubmit }))
  expect(await view.findByRole('dialog', { name: en.details })).toBeTruthy()
  expect(createWithAnalysis).toHaveBeenCalledWith({ workflow: state.defaultWorkflow, designMode: 'automatic', title: 'Skip analysis', description: '', repo: null, relatedRepos: [],
    priority: 'normal', tasks: [],
  })
})

it('lists each published workflow once and keeps its selected version when creating a requirement', async () => {
  const state = initialState()
  const [standard, quick, parallel, research] = state.workflows!
  standard!.versions.push({ ...standard!.versions[0]!, version: 2 })
  quick!.name = 'Patch with review'
  quick!.versions.push({ ...quick!.versions[0]!, version: 2 })
  parallel!.disabled = true
  research!.draft = research!.versions[0]!.definition
  research!.versions = []
  const createWithAnalysis = vi.fn<Commands['createWithAnalysis']>().mockResolvedValue({ ok: true, value: itemId })
  const view = render(<Board state={state} t={t} commands={fixture({ createWithAnalysis })} readOnly={false} />)
  const dialog = openCreation(view)
  const picker = dialog.getByRole('button', { name: en.flowChoose + ' ' + en.flowStandard })
  const version = dialog.getByRole('button', { name: new RegExp(en.flowVersion, 'u') })
  expect(version.textContent).toContain('v1')
  fireEvent.click(picker)
  expect(view.getAllByRole('menuitem').map(entry => entry.textContent)).toEqual([en.flowStandard, quick!.name])
  fireEvent.click(view.getByRole('menuitem', { name: quick!.name }))
  expect(version.textContent).toBe('v2')
  expect(dialog.queryByText(en.boardDesignMode)).toBeNull()
  fireEvent.click(picker)
  fireEvent.click(view.getByRole('menuitem', { name: en.flowStandard }))
  expect(version.textContent).toContain('v1')
  fireEvent.click(version)
  fireEvent.click(view.getByRole('menuitem', { name: 'v2' }))
  expect(version.textContent).toBe('v2')
  fireEvent.click(picker)
  fireEvent.click(view.getByRole('menuitem', { name: en.flowStandard }))
  expect(version.textContent).toBe('v2')
  fireEvent.change(dialog.getByLabelText(en.title), { target: { value: 'Select workflow' } })
  fireEvent.click(dialog.getByRole('button', { name: en.createSubmit }))
  await view.findByRole('dialog', { name: en.details })
  expect(createWithAnalysis.mock.calls[0]![0].workflow).toEqual({ template: standard!.id, version: 2 })
})

it('requires a new selection when the chosen workflow is disabled while editing', () => {
  const state = initialState()
  state.defaults!.analysis = false
  const commands = fixture()
  const board = () => <Board state={{ ...state }} t={t} commands={commands} readOnly={false} />
  const view = render(board())
  const dialog = openCreation(view)
  const picker = dialog.getByRole('button', { name: en.flowChoose + ' ' + en.flowStandard })
  expect(dialog.queryByText(en.flowVersion)).toBeNull()
  fireEvent.click(picker)
  fireEvent.click(view.getByRole('menuitem', { name: en.flowQuick }))
  state.workflows!.find(entry => entry.id === 'quick-fix')!.disabled = true
  view.rerender(board())
  expect(dialog.getByRole('alert').textContent).toBe(en.flowChooseAgain)
  const submit = dialog.getByRole<HTMLButtonElement>('button', { name: en.createSubmit })
  expect(submit.disabled).toBe(true)
  fireEvent.click(picker)
  fireEvent.click(view.getByRole('menuitem', { name: en.flowStandard }))
  expect(dialog.queryByRole('alert')).toBeNull()
  expect(submit.disabled).toBe(false)
})

it('clears the mapped node when switching the migration target version', async () => {
  const state = initialState()
  const standard = state.workflows![0]!
  standard.versions.push({ ...standard.versions[0]!, version: 2 })
  state.requirements = [{ id: itemId, title: 'Review transfer', description: '', repo: null, tasks: [],
    stage: 'design', workflow: visit('design'), visit: 1, block: '', feedback: '', automaticMilestones: [] }]
  const migrateWorkflow = vi.fn<Commands['migrateWorkflow']>().mockResolvedValue({ ok: true, value: undefined })
  const view = render(<Board state={state} t={t} commands={fixture({ migrateWorkflow })} readOnly={false} />)
  fireEvent.click(view.getByRole('button', { name: 'Review transfer' }))
  const progress = within(view.getByRole('region', { name: en.flowCurrent }))
  fireEvent.click(progress.getByText(en.flowSwitch))
  const node = progress.getByRole('button', { name: en.flowMapped + ' ' + en.select })
  const apply = progress.getByRole<HTMLButtonElement>('button', { name: en.flowConfirm })
  fireEvent.click(node)
  fireEvent.click(view.getByRole('menuitem', { name: en.design + ' · design' }))
  fireEvent.change(progress.getByLabelText(en.reason), { target: { value: 'Updated design approval' } })
  expect(apply.disabled).toBe(false)
  fireEvent.click(progress.getByRole('button', { name: new RegExp(en.flowVersion, 'u') }))
  fireEvent.click(view.getByRole('menuitem', { name: 'v2' }))
  expect(node.textContent).toBe(en.select)
  expect(apply.disabled).toBe(true)
  fireEvent.click(node)
  fireEvent.click(view.getByRole('menuitem', { name: en.design + ' · design' }))
  await act(async () => { fireEvent.click(apply) })
  expect(migrateWorkflow).toHaveBeenCalledWith({
    id: itemId, visit: 1, nodeId: 'design', reason: 'Updated design approval', target: { template: standard.id, version: 2 },
  })
})

it('offers design only for applicable versions and commits the previewed import mode', async () => {
  const state = initialState()
  const previewCreation = vi.fn<Commands['previewCreation']>().mockResolvedValue({ ok: true, value: {
    revision: 7, rows: [{ index: 0, title: 'Import', status: 'ready' }],
  } })
  const importRequirements = vi.fn<Commands['importRequirements']>().mockResolvedValue({ ok: true, value: [] })
  const view = render(<Board state={state} t={t} commands={fixture({ previewCreation, importRequirements })} readOnly={false} />)
  fireEvent.click(view.getByRole('button', { name: en.boardImport }))
  const dialog = within(view.getByRole('dialog', { name: en.boardImport }))
  const picker = dialog.getByRole('button', { name: en.flowChoose + ' ' + en.flowStandard })
  const choose = (name: string) => {
    fireEvent.click(picker)
    fireEvent.click(view.getByRole('menuitem', { name }))
  }
  for (const name of [en.flowQuick, en.flowResearch]) {
    choose(name)
    expect(dialog.queryByRole('tablist', { name: en.boardDesignMode })).toBeNull()
  }
  choose(en.flowParallel)
  expect(dialog.getByRole('tablist', { name: en.boardDesignMode })).toBeTruthy()
  choose(en.flowStandard)
  fireEvent.click(dialog.getByRole('tab', { name: en.boardDesignAuto }))
  fireEvent.change(dialog.getByLabelText(en.boardImportTitles), { target: { value: 'Import' } })
  fireEvent.click(dialog.getByRole('button', { name: en.boardImportPreview }))
  fireEvent.click(await dialog.findByRole('button', { name: en.boardImportSubmit }))
  const requests = previewCreation.mock.calls[0]![0]
  expect(requests).toMatchObject([{ title: 'Import', workflow: state.defaultWorkflow, designMode: 'automatic', registerOnly: true }])
  expect(importRequirements).toHaveBeenCalledWith(requests, 7)
})

it('reports persisted analysis status and retries the failed attempt without opening an unavailable Session', async () => {
  const workspace = { ...previewDefault.value, repositories: [] }
  const state = initialState()
  const run: Run = {
    id: 'attempt-1' as RunId, sessionId: 'session-analysis-1', item: itemId, repo: null, stage: 'analysis', initialAnalysis: true,
    visit: 1, trigger: 'run', input: '', started: 0, ended: 1, status: 'failed', outcome: '', result: '', retryOf: null,
    template: 'technical-analysis', version: 1,
  }
  const invoke = vi.fn<Commands['invoke']>().mockResolvedValue({ ok: true, value: undefined })
  const openSession = vi.fn<Commands['openSession']>().mockResolvedValue(undefined)
  const commands = fixture({ invoke, openSession })
  const board = (analysis: InitialAnalysis, runs: Run[] = []) => <Board
    state={{ ...state, runs, requirements: [{ id: itemId, title: 'Review retries', repo: null, analysis, description: '', tasks: [],
      stage: 'analysis', workflow: visit('analysis'), visit: 1, block: '', feedback: '', automaticMilestones: [] }] }} t={t} commands={commands} readOnly={false} />
  const view = render(board({ workspace, status: 'queued' }))
  fireEvent.click(view.getByRole('button', { name: 'Review retries' }))
  const dialog = within(view.getByRole('dialog', { name: 'Review retries' }))
  expect((dialog.getByRole('status')).textContent).toContain(en.boardAnalysisQueued)
  expect(dialog.getByText(defaultRoot)).toBeTruthy()
  expect(dialog.queryByRole('button', { name: en.boardAnalysisRetry })).toBeNull()
  view.rerender(board({ workspace, status: 'preparing', sessionId: run.sessionId }, [{ ...run, status: 'running', ended: null }]))
  expect((dialog.getByRole('status')).textContent).toContain(en.boardAnalysisPreparing)
  expect(dialog.queryByRole('button', { name: en.boardAnalysisOpen })).toBeNull()
  view.rerender(board({ workspace, status: 'failed', sessionId: run.sessionId, failure: 'workspace', error: 'Directory already exists.' }, [run]))
  expect((dialog.getByRole('alert')).textContent).toContain(en.boardAnalysisWorkspaceFailure)
  expect(dialog.getByText('Directory already exists.')).toBeTruthy()
  expect(dialog.queryByRole('button', { name: en.boardAnalysisOpen })).toBeNull()
  fireEvent.click(dialog.getByRole('button', { name: en.backToBoard }))
  const card = view.getByRole('button', { name: 'Review retries' })
  fireEvent.contextMenu(card, { clientX: 100, clientY: 100 })
  await act(async () => { fireEvent.click(view.getByRole('menuitem', { name: en.boardAnalysisRetry })) })
  expect(invoke).toHaveBeenCalledWith(itemId, 'run', '', run.id, run.visit)
  view.rerender(board({ workspace, status: 'queued', retryOf: run.id, sessionId: run.sessionId }, [run]))
  fireEvent.contextMenu(card, { clientX: 100, clientY: 100 })
  expect(view.queryByRole('menuitem', { name: en.boardAnalysisRetry })).toBeNull()
  view.rerender(board({ workspace, status: 'running', sessionId: run.sessionId, sessionAvailable: true }, [{ ...run, status: 'running', ended: null }]))
  expect(view.queryByRole('menuitem', { name: en.pipelineHistory })).toBeNull()
  view.rerender(board({ workspace, status: 'failed', sessionId: run.sessionId, sessionAvailable: true }, [run]))
  fireEvent.click(view.getByRole('menuitem', { name: en.pipelineHistory }))
  const history = within(view.getByRole('dialog', { name: en.pipelineHistory }))
  await act(async () => { fireEvent.click(history.getByRole('button', { name: en.pipelineHistoryOpen })) })
  expect(openSession).toHaveBeenCalledWith(run.sessionId)
})

it('allows cancellation, retains details after refusal, and closes after the deletion reply', async () => {
  const title = 'Retain details while deleting'
  const state: PipelineState = { ...initialState(), requirements: [{ id: itemId, title, repo: null,
    description: 'Original requirement description', tasks: [], stage: 'done', workflow: visit('done'), visit: 1, block: '', feedback: '', automaticMilestones: [] }] }
  const pending = Promise.withResolvers<Awaited<ReturnType<Commands['removeRequirement']>>>()
  const removeRequirement = vi.fn<Commands['removeRequirement']>().mockResolvedValueOnce(refusal('running'))
    .mockImplementationOnce(() => pending.promise)
  const commands = fixture({ removeRequirement })
  const board = (snapshot: PipelineState) => <Board state={snapshot} t={t} commands={commands} readOnly={false} />
  const view = render(board(state))
  fireEvent.click(view.getByRole('button', { name: title }))
  const detail = within(view.getByRole('dialog', { name: title }))
  const remove = detail.getByRole('button', { name: en.boardDelete })
  remove.focus()
  fireEvent.click(remove)
  const confirmation = () => within(view.getByRole('dialog', { name: en.boardDeleteTitle }))
  const cancel = confirmation().getByRole('button', { name: en.cancel })
  expect(document.activeElement).toBe(cancel)
  expect(confirmation().getByText(t('boardDeleteDescription', { title }))).toBeTruthy()
  fireEvent.keyDown(cancel, { key: 'Escape' })
  expect(view.queryByRole('dialog', { name: en.boardDeleteTitle })).toBeNull()
  expect(document.activeElement).toBe(remove)
  expect(removeRequirement).not.toHaveBeenCalled()

  fireEvent.click(remove)
  await act(async () => { fireEvent.click(confirmation().getByRole('button', { name: en.boardDelete })) })
  expect(confirmation().getByRole('alert').textContent).toBe(t('boardDeleteFailure', { error: en.boardDeleteRunning }))
  expect(detail.getByText('Original requirement description')).toBeTruthy()
  fireEvent.click(confirmation().getByRole('button', { name: en.boardDelete }))
  const submitting = confirmation().getByRole('button', { name: en.boardDeleting })
  expect(submitting).toHaveProperty('disabled', true)
  fireEvent.keyDown(submitting, { key: 'Escape' })
  expect(confirmation().getByRole('button', { name: en.cancel })).toHaveProperty('disabled', true)
  expect(removeRequirement.mock.calls).toEqual([[itemId], [itemId]])

  view.rerender(board(initialState()))
  expect(view.queryByRole('button', { name: title })).toBeNull()
  expect(detail.getByText('Original requirement description')).toBeTruthy()
  expect(confirmation().getByRole('button', { name: en.boardDeleting })).toBeTruthy()
  await act(async () => { pending.resolve({ ok: true, value: undefined }) })
  expect(view.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(view.getByRole('searchbox', { name: en.search }))
})

it('disables deletion while the requirement is preparing or running, including after confirmation opens', () => {
  const state = initialState()
  const title = 'Active requirement'
  const removeRequirement = vi.fn<Commands['removeRequirement']>()
  const commands = fixture({ removeRequirement })
  const activeRun: Run = {
    id: 'active-1' as RunId, sessionId: 'session-active', item: itemId, repo: null, stage: 'analysis', visit: 1, trigger: 'run',
    input: '', started: 0, ended: null, status: 'running', outcome: '', result: '', retryOf: null, template: 'analysis', version: 1,
  }
  const board = (status: InitialAnalysis['status'], runs: Run[] = [], readOnly = false) => <Board
    state={{ ...state, runs, requirements: [{ id: itemId, title, repo: null, description: '', tasks: [],
      analysis: { workspace: { ...previewDefault.value, repositories: [] }, status },
      stage: 'analysis', workflow: visit('analysis'), visit: 1, block: '', feedback: '', automaticMilestones: [] }] }} t={t} commands={commands} readOnly={readOnly} />
  const view = render(board('preparing'))
  fireEvent.click(view.getByRole('button', { name: title }))
  const detail = within(view.getByRole('dialog', { name: title }))
  const remove = detail.getByRole('button', { name: en.boardDelete })
  expect(remove).toHaveProperty('disabled', true)
  view.rerender(board('running'))
  expect(remove).toHaveProperty('disabled', true)
  view.rerender(board('queued', [activeRun]))
  expect(remove).toHaveProperty('disabled', true)
  view.rerender(board('queued', [], true))
  expect(remove).toHaveProperty('disabled', true)
  view.rerender(board('queued'))
  fireEvent.click(remove)
  const confirmation = within(view.getByRole('dialog', { name: en.boardDeleteTitle }))
  view.rerender(board('preparing'))
  const confirm = confirmation.getByRole('button', { name: en.boardDelete })
  expect(confirm).toHaveProperty('disabled', true)
  expect(confirmation.getByRole('alert').textContent).toBe(en.boardDeleteRunning)
  fireEvent.click(confirm)
  expect(removeRequirement).not.toHaveBeenCalled()
})

const dailySchedule = {
  id: 'd53f6d50-29cb-4cab-82cc-906000dcfd72', stage: 'development', action: 'start', frequency: 'daily',
  time: '21:00', timeZone: 'Asia/Shanghai', nextAt: Date.UTC(2026, 11, 4, 13),
} satisfies PipelineScheduleRule
const missedSchedule = {
  id: '65dd19b5-9cc5-449f-ad50-02e489a33d81', stage: 'audit', action: 'drain', frequency: 'once',
  time: '06:00', date: '2026-12-04', timeZone: 'America/New_York', nextAt: null, status: 'missed',
} satisfies PipelineScheduleRule

it('opens every stage clock and gives the toolbar an independent all-stage schedule filter', () => {
  const state = { ...initialState(), schedules: [dailySchedule, missedSchedule] }
  const view = render(<Board state={state} t={t} commands={fixture()} readOnly={false} />)
  const lanes = within(view.getByRole('region', { name: en.boardLanes }))
  const stageLabels = [en.analysis, en.design, en.development, en.rework, en.audit, en.acceptance, en.done]
  for (const stage of stageLabels) {
    const clock = lanes.getByRole('button', { name: t('boardStageSchedule', { stage }) })
    fireEvent.click(clock)
    const dialog = within(view.getByRole('dialog', { name: en.boardScheduleTitle }))
    expect(dialog.getByRole('button', { name: en.boardScheduleFilter + ' ' + stage })).toBeTruthy()
    expect(dialog.getByRole('button', { name: en.boardScheduleStage + ' ' + stage })).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: en.close }))
  }
  fireEvent.click(within(view.getByRole('navigation', { name: en.stageFilter })).getByRole('button', { name: new RegExp(en.design, 'u') }))
  const toolbar = view.getByRole('button', { name: en.boardSchedule })
  toolbar.focus()
  fireEvent.click(toolbar)
  const dialog = within(view.getByRole('dialog', { name: en.boardScheduleTitle }))
  const filter = dialog.getByRole('button', { name: en.boardScheduleFilter + ' ' + en.allStages })
  expect(document.activeElement).toBe(filter)
  fireEvent.click(filter)
  expect(view.getAllByRole('menuitem').map(item => item.textContent)).toEqual([en.allStages, ...stageLabels])
  fireEvent.click(view.getByRole('menuitem', { name: en.allStages }))
  expect(dialog.getByRole('button', { name: en.boardScheduleStage + ' ' + en.analysis })).toBeTruthy()
  expect(dialog.getAllByRole('listitem')).toHaveLength(2)
  const scheduled = within(dialog.getAllByRole('listitem')[0]!)
  expect(scheduled.getByText('Time zone: Asia/Shanghai')).toBeTruthy()
  expect(scheduled.getByText(/^Next run:/u).getAttribute('datetime')).toBe('2026-12-04T13:00:00.000Z')
  const missed = within(dialog.getAllByRole('listitem')[1]!)
  expect(missed.getByText('Once on 2026-12-04 at 06:00')).toBeTruthy()
  expect(missed.getByText(en.boardScheduleMissed)).toBeTruthy()
  expect(missed.getByText(en.boardScheduleNoNext)).toBeTruthy()
  fireEvent.keyDown(filter, { key: 'Escape' })
  expect(view.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(toolbar)
})

it('keeps schedule drafts across toggles and sends Host action, frequency, time and browser time zone', async () => {
  const addSchedule = vi.fn<Commands['addSchedule']>().mockResolvedValue({ ok: true, value: undefined })
  const view = render(<Board state={initialState()} t={t} commands={fixture({ addSchedule })} readOnly={false} />)
  fireEvent.click(view.getByRole('button', { name: t('boardStageSchedule', { stage: en.design }) }))
  const dialog = within(view.getByRole('dialog', { name: en.boardScheduleTitle }))
  const filter = dialog.getByRole('button', { name: en.boardScheduleFilter + ' ' + en.design })
  const stage = dialog.getByRole('button', { name: en.boardScheduleStage + ' ' + en.design })
  const time = dialog.getByLabelText(en.boardScheduleTime)
  const submit = dialog.getByRole('button', { name: en.boardScheduleAdd })
  expect(submit).toHaveProperty('disabled', false)
  expect(time).toHaveProperty('disabled', false)
  fireEvent.click(stage)
  fireEvent.click(view.getByRole('menuitem', { name: en.development }))
  expect(filter.textContent).toBe(en.design)
  expect(time).toHaveProperty('value', '21:00')
  fireEvent.change(time, { target: { value: '22:30' } })
  fireEvent.click(dialog.getByRole('radio', { name: en.boardScheduleDrain }))
  expect(time).toHaveProperty('value', '06:00')
  expect(dialog.getByText(en.boardScheduleDrainHelp)).toBeTruthy()
  fireEvent.click(dialog.getByRole('radio', { name: en.boardScheduleStart }))
  expect(time).toHaveProperty('value', '22:30')
  expect(dialog.queryByLabelText(en.boardScheduleDate)).toBeNull()
  await act(async () => { fireEvent.click(submit) })
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  expect(addSchedule).toHaveBeenNthCalledWith(1, { stage: 'development', action: 'start', frequency: 'daily', time: '22:30', timeZone })
  expect(filter.textContent).toBe(en.development)
  expect(dialog.getByRole('status').textContent).toBe(en.boardScheduleAdded)
  fireEvent.click(stage)
  fireEvent.click(view.getByRole('menuitem', { name: en.design }))
  expect(dialog.queryByRole('status')).toBeNull()
  fireEvent.click(stage)
  fireEvent.click(view.getByRole('menuitem', { name: en.development }))
  fireEvent.click(dialog.getByRole('radio', { name: en.boardScheduleDrain }))
  fireEvent.click(dialog.getByRole('radio', { name: en.boardScheduleOnce }))
  const date = dialog.getByLabelText(en.boardScheduleDate)
  fireEvent.change(date, { target: { value: '2099-12-01' } })
  fireEvent.click(dialog.getByRole('button', { name: en.boardScheduleCollapse }))
  expect(dialog.getByRole('button', { name: en.boardScheduleExpand }).getAttribute('aria-expanded')).toBe('false')
  expect(dialog.queryByRole('button', { name: en.boardScheduleAdd })).toBeNull()
  fireEvent.click(dialog.getByRole('button', { name: en.boardScheduleExpand }))
  expect(date).toHaveProperty('value', '2099-12-01')
  await act(async () => { fireEvent.click(submit) })
  expect(addSchedule).toHaveBeenNthCalledWith(2, { stage: 'development', action: 'drain', frequency: 'once',
    date: '2099-12-01', time: '06:00', timeZone })
})

it('retains a rejected removal and displays removal only after a committed snapshot', async () => {
  const removeSchedule = vi.fn<Commands['removeSchedule']>().mockResolvedValueOnce(refusal('invalid'))
    .mockResolvedValueOnce({ ok: true, value: undefined })
  const commands = fixture({ removeSchedule })
  const board = (rules: PipelineScheduleRule[], readOnly = false) => <Board state={{ ...initialState(), schedules: rules }}
    t={t} commands={commands} readOnly={readOnly} />
  const view = render(board([dailySchedule], true))
  fireEvent.click(view.getByRole('button', { name: en.boardSchedule }))
  const dialog = within(view.getByRole('dialog', { name: en.boardScheduleTitle }))
  const remove = within(dialog.getByRole('listitem')).getByRole('button', { name: /^Remove/u })
  expect(remove).toHaveProperty('disabled', true)
  expect(dialog.getByRole('button', { name: en.boardScheduleAdd })).toHaveProperty('disabled', true)
  expect(dialog.getByRole('alert').textContent).toBe(en.snapshotFailed)
  view.rerender(board([dailySchedule]))
  await act(async () => { fireEvent.click(remove) })
  expect(removeSchedule).toHaveBeenCalledWith(dailySchedule.id)
  expect(dialog.getByRole('alert').textContent).toBe(en.invalidRequest)
  expect(dialog.getByRole('listitem')).toBeTruthy()
  await act(async () => { fireEvent.click(remove) })
  expect(dialog.getByRole('status').textContent).toBe(en.boardScheduleRemoved)
  expect(dialog.getByRole('listitem')).toBeTruthy()
  view.rerender(board([]))
  expect(dialog.getByText(en.boardScheduleEmpty)).toBeTruthy()
  expect(dialog.queryByRole('listitem')).toBeNull()
})

it('disables a monitored stage independently and disables all configured stages from the toolbar', async () => {
  const state = initialState()
  state.stageAutomation = ['analysis', 'development', 'audit']
  state.drainedStages = ['audit']
  const setStageAutomatic = vi.fn<Commands['setStageAutomatic']>().mockResolvedValue({ ok: true, value: undefined })
  const commands = fixture({ setStageAutomatic })
  const board = (snapshot: PipelineState, readOnly = false) => <Board state={snapshot} t={t} commands={commands} readOnly={readOnly} />
  const view = render(board(state))
  const disableAll = view.getByRole('button', { name: en.boardDisableAllAutomation }) as HTMLButtonElement
  const stageToggle = view.getByRole('switch', { name: t('boardStageAutomation', { stage: en.development }) }) as HTMLButtonElement
  expect(stageToggle.getAttribute('aria-checked')).toBe('true')
  await act(async () => { fireEvent.click(stageToggle) })
  expect(setStageAutomatic.mock.calls).toEqual([['development', false]])

  view.rerender(board({ ...state, stageAutomation: ['analysis', 'audit'] }))
  expect(view.queryByRole('switch', { name: t('boardStageAutomation', { stage: en.development }) })).toBeNull()
  await act(async () => { fireEvent.click(disableAll) })
  expect(setStageAutomatic.mock.calls).toEqual([['development', false], ['analysis', false], ['audit', false]])

  view.rerender(board({ ...state, stageAutomation: [] }))
  expect(disableAll.disabled).toBe(true)
  view.rerender(board(state, true))
  expect(disableAll.disabled).toBe(true)
  const readOnlyToggle = view.getByRole('switch', { name: t('boardStageAutomation', { stage: en.development }) }) as HTMLButtonElement
  expect(readOnlyToggle.disabled).toBe(true)
})

it('shows a drained stage as inactive while its running invocation finishes', async () => {
  const state = initialState()
  const setStageAutomatic = vi.fn<Commands['setStageAutomatic']>().mockResolvedValue({ ok: true, value: undefined })
  state.stageAutomation = ['development']
  state.drainedStages = ['development']
  state.runs = [{ id: 'ongoing' as RunId, sessionId: 'session-ongoing', item: itemId, repo: null, stage: 'development', visit: 1, trigger: 'run',
    input: '', started: 0, ended: null, status: 'running', outcome: '', result: '', retryOf: null, template: 'development', version: 1 }]
  const view = render(<Board state={state} t={t} commands={fixture({ setStageAutomatic })} readOnly={false} />)
  const automatic = view.getByRole('switch', { name: t('stageAutomatic', { stage: en.development }) })
  expect(automatic.getAttribute('aria-checked')).toBe('false')
  expect(view.getByText(`${en.boardAutomationDraining} · ${t('boardActiveRuns', { count: 1 })}`)).toBeTruthy()
  const monitorToggle = view.getByRole('switch', { name: t('boardStageAutomation', { stage: en.development }) })
  expect(monitorToggle.getAttribute('aria-checked')).toBe('false')
  await act(async () => { fireEvent.click(monitorToggle) })
  expect(setStageAutomatic).toHaveBeenCalledWith('development', true)
})

it('starts a design session only from the card before repository and criteria setup', async () => {
  const state = initialState()
  state.requirements = [{ id: itemId, title: 'Discuss checkout design', description: 'Compare options', repo: null,
    tasks: [], stage: 'design', workflow: visit('design'), visit: 1, block: '', feedback: '', automaticMilestones: [] }]
  const openDesignDiscussion = vi.fn<Commands['openDesignDiscussion']>()
    .mockResolvedValue({ ok: true, value: 'session-design' as SessionId })
  const openSession = vi.fn<Commands['openSession']>().mockResolvedValue(undefined)
  const commands = fixture({ openDesignDiscussion, openSession })
  const view = render(<Board state={state} t={t} commands={commands} readOnly={false} />)
  expect(view.getByText(en.boardDesignFinalizePrerequisites)).toBeTruthy()
  await act(async () => { fireEvent.click(view.getByRole('button', { name: en.boardStartDiscussion })) })
  expect(openDesignDiscussion).toHaveBeenLastCalledWith(itemId, 1)
  expect(openSession).toHaveBeenLastCalledWith('session-design')
  fireEvent.click(view.getByRole('button', { name: 'Discuss checkout design' }))
  const detail = within(view.getByRole('dialog', { name: 'Discuss checkout design' }))
  expect(detail.queryByRole('button', { name: en.boardStartDiscussion })).toBeNull()
  expect(openSession).toHaveBeenCalledTimes(1)
})

it('edits and previews archived Markdown without discarding the draft on tab changes', async () => {
  const state = initialState()
  const item = { id: itemId, title: 'Review pipeline documents', repo: null, description: 'Original request', tasks: [],
    stage: 'design', workflow: visit('design', 2), visit: 2, block: '', feedback: '', automaticMilestones: [] } as const
  state.requirements = [{ ...item, tasks: [], automaticMilestones: [] }]
  const analysis: Run = {
    id: 'analysis-doc' as RunId, sessionId: 'session-analysis', item: itemId, repo: null, stage: 'analysis',
    visit: 1, trigger: 'run', input: '', started: 0, ended: 1, status: 'success', outcome: 'completed',
    result: 'Brief chat summary', retryOf: null, template: 'technical-analysis', version: 1,
    documents: [{ nodeId: 'investigation', name: 'Investigation', fileName: 'anliyze.md' }],
  }
  state.runs = [analysis, { ...analysis, id: 'draft' as RunId, stage: 'design', visit: 2, trigger: 'chat',
    result: 'Discussion draft', documents: [] }]
  let content = '## Analysis evidence'
  const readDocument: Commands['readDocument'] = async () => ({ ok: true, value: content })
  const saveDocument = vi.fn<Commands['saveDocument']>().mockImplementation(async (...args: Parameters<Commands['saveDocument']>) => {
    const markdown = args[4]
    content = markdown
    return { ok: true, value: undefined }
  })
  const view = render(<Board state={state} t={t} commands={fixture({ readDocument, saveDocument })} readOnly={false} />)
  fireEvent.click(view.getByRole('button', { name: item.title }))
  const detail = within(view.getByRole('dialog', { name: item.title }))
  const tabs = within(detail.getByRole('tablist', { name: en.boardDocumentTabs }))
  expect(tabs.getAllByRole('tab').map(tab => tab.textContent)).toEqual([en.boardOriginalRequirement, 'Investigation'])
  const original = tabs.getByRole('tab', { name: en.boardOriginalRequirement })
  expect(detail.getByRole('tabpanel').textContent).toContain('Original request')
  original.focus()
  fireEvent.keyDown(original, { key: 'ArrowRight' })
  const investigation = tabs.getByRole('tab', { name: 'Investigation' })
  expect(investigation.getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(investigation)
  const panel = within(detail.getByRole('tabpanel', { name: 'Investigation' }))
  expect(await panel.findByRole('heading', { name: 'Analysis evidence' })).toBeTruthy()
  expect(panel.queryByText('Brief chat summary')).toBeNull()
  expect(panel.getByText('anliyze.md')).toBeTruthy()
  fireEvent.click(panel.getByRole('button', { name: en.boardEditDocument }))
  const input = panel.getByRole('textbox', { name: en.boardDocumentSource }) as HTMLTextAreaElement
  expect(input.value).toBe('## Analysis evidence')
  const markdown = '# Revised analysis\n'
  fireEvent.change(input, { target: { value: markdown } })
  fireEvent.click(original)
  fireEvent.click(investigation)
  expect(panel.getByRole<HTMLTextAreaElement>('textbox', { name: en.boardDocumentSource }).value).toBe(markdown)
  fireEvent.click(panel.getByRole('button', { name: en.boardPreviewDocument }))
  expect(panel.getByRole('heading', { name: 'Revised analysis' })).toBeTruthy()
  await act(async () => { fireEvent.click(panel.getByRole('button', { name: en.boardSaveDocument })) })
  expect(saveDocument).toHaveBeenCalledWith(itemId, 'investigation', analysis.id, '## Analysis evidence', markdown)
  expect(panel.getByRole('status').textContent).toBe(en.boardDocumentSaved)
  expect(panel.getByRole('heading', { name: 'Revised analysis' })).toBeTruthy()
  const history = within(detail.getByRole('region', { name: en.boardTransitionHistory }))
  expect(history.getAllByRole('listitem').map(row => row.textContent)).toEqual([en.analysis, en.design])
})
