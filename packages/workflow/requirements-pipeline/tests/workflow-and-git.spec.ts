import { execFileSync } from 'node:child_process'
import { pinWorkflow } from '../src/workflows.ts'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { changeCheckout, checkoutRoot, scan, status } from '../src/git.ts'
import { starterRolePrompts, upgradeStarterRolePrompts } from '../src/starter-role-prompts.ts'
import { stateSchema } from '../src/storage.ts'
import type { RepositoryId, Requirement, RequirementId } from '../src/types.ts'
import { advance, initialState, openReview, reserve } from '../src/workflow.ts'

it('adds an updated factory prompt and keeps custom bindings and prior prompt versions', () => {
  const state = initialState()
  const analysis = state.templates.find(entry => entry.id === 'technical-analysis')!
  const rework = state.templates.find(entry => entry.id === 'rework')!
  const original = '分析需求的可行性、影响范围、依赖、风险和待确认问题。结合子任务与验收标准说明依据。'
  analysis.versions = [{ version: 1, prompt: original }]
  rework.versions = [{ version: 1, prompt: 'Custom rework instructions' }]

  const extras = { run: [{ template: 'audit', version: 1 }] }
  const pinned = { template: 'technical-analysis', version: 1 }
  state.roleProfiles = ['analysis', 'custom'].map(id => ({
    id, name: id, stage: 'analysis', revision: 1, calls: { run: pinned }, alternatives: extras, deniedTools: [],
  }))
  expect(upgradeStarterRolePrompts(state)).toBe(true)
  expect(state.roleProfiles[0]).toMatchObject({ revision: 2, calls: state.roles.analysis.calls, alternatives: extras })
  expect(state.roleProfiles[1]).toMatchObject({ revision: 1, calls: { run: pinned }, alternatives: extras })
  expect(state.roles.analysis.calls.run).toEqual({ template: 'technical-analysis', version: 2 })
  expect(analysis.versions).toEqual([
    { version: 1, prompt: original },
    { version: 2, prompt: starterRolePrompts.find(entry => entry.id === 'technical-analysis')?.prompt },
  ])
  expect(state.roles.rework.calls.run).toEqual({ template: 'rework', version: 1 })
  expect(rework.versions).toEqual([{ version: 1, prompt: 'Custom rework instructions' }])
  expect(upgradeStarterRolePrompts(state)).toBe(false)
})

it('requires a terminal role result, serializes a checkout, and pins retries across prompt edits', () => {
  const state = initialState()
  const repo = randomUUID() as RepositoryId
  state.repositories.push({ id: repo, path: process.cwd() })
  const item: Requirement = {
    id: randomUUID() as RequirementId, title: 'Example', description: 'Example requirement', repo,
    tasks: [{ title: 'Observe behavior', criteria: 'Behavior is observable' }], stage: 'analysis', visit: 1, block: '', feedback: '', automaticMilestones: [],
  }
  state.requirements.push(item)
  pinWorkflow(state, item)
  const first = reserve(state, item, 'run', 'Original input', null)
  expect(() => reserve(state, item, 'run', '', null)).toThrow(/active invocation/)
  first.run.status = 'failed'
  expect(() => { advance(state, item) }).toThrow(/Complete the current stage/)
  state.templates[0]!.versions.push({ version: 2, prompt: 'Replacement prompt' })
  state.roles.analysis.calls.run!.version = 2
  const retried = reserve(state, item, 'run', 'Replacement input', first.run.id)
  expect(retried.prompt).toBe(first.prompt)
  expect(retried.run).toMatchObject({ version: 1, input: 'Original input', retryOf: first.run.id })
  expect(retried.run.sessionId).not.toBe(first.run.sessionId)
  const report = { verdict: 'pass', summary: 'Observed', criteria: [{ index: 1, verdict: 'pass', evidence: 'Checked' }], tests: [] } as const
  retried.run.status = 'success'
  retried.run.stageResult = { ...report, criteria: [...report.criteria], tests: [] }
  openReview(retried.run)
  advance(state, item)
  const chat = reserve(state, item, 'chat', 'Compare options', null).run
  chat.status = 'success'
  expect(() => { advance(state, item) }).toThrow(/Complete the current stage/)
  expect(() => reserve(state, item, 'finalize', '', null)).toThrow('End or finalize the active discussion first.')
  chat.discussionOpen = false
  const final = reserve(state, item, 'finalize', '', null).run
  final.status = 'success'
  final.stageResult = retried.run.stageResult
  openReview(final)
  advance(state, item)
  expect(item.stage).toBe('development')
  expect(stateSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(state)
  expect(stateSchema.safeParse({ ...state, roles: {} }).success).toBe(false)
})

it('inherits enabled legacy roles only for requirements without milestone settings', () => {
  const state = initialState()
  const legacy = {
    id: randomUUID() as RequirementId, title: 'Existing requirement', description: '', repo: randomUUID() as RepositoryId,
    tasks: [], stage: 'analysis', visit: 1, block: '', feedback: '',
  }
  const migrated = stateSchema.parse({
    ...state, version: 1,
    roles: {
      ...state.roles,
      analysis: { ...state.roles.analysis, auto: true },
      design: { ...state.roles.design, auto: true },
      rework: { ...state.roles.rework, auto: true },
    },
    requirements: [legacy, { ...legacy, id: randomUUID(), automaticMilestones: [] }],
  })
  expect(migrated.requirements.map(item => item.automaticMilestones)).toEqual([['analysis', 'rework'], []])
  expect(migrated.roles).toEqual(state.roles)
  expect(stateSchema.parse(migrated)).toEqual(migrated)
})

it('finds valid child checkouts under a parent with an empty .git directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-requirements-pipeline-'))
  try {
    await mkdir(join(root, '.git'))
    const checkouts = ['a-checkout', 'z-checkout'].map(name => join(root, name))
    const signal = new AbortController().signal
    await expect(scan(root, signal)).rejects.toMatchObject({ reason: 'checkout' })
    for (const path of checkouts) {
      await mkdir(path)
      execFileSync('git', ['init', '--initial-branch=main'], { cwd: path, stdio: 'pipe', timeout: 10_000 })
    }
    await expect(scan(root, signal)).resolves.toEqual(await Promise.all(checkouts.map(path => checkoutRoot(path, signal))))
    await expect(checkoutRoot(root, signal)).rejects.toMatchObject({ reason: 'checkout' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('discovers a checkout and only switches a clean working tree to an existing local branch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-requirements-pipeline-'))
  try {
    const path = join(root, 'checkout')
    await mkdir(path)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: path, stdio: 'pipe', timeout: 10_000 })
    git('init', '--initial-branch=main')
    git('-c', 'user.name=Pipeline test', '-c', 'user.email=pipeline-test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'Initial')
    git('branch', 'review')
    const signal = new AbortController().signal
    expect(await scan(root, signal)).toEqual([await checkoutRoot(path, signal)])
    expect(await status(path, signal)).toMatchObject({ branch: 'main', branches: ['main', 'review'], changes: [] })
    await expect(changeCheckout(path, 'missing', signal)).rejects.toMatchObject({ reason: 'invalid' })
    await changeCheckout(path, 'review', signal)
    expect((await status(path, signal)).branch).toBe('review')
    await writeFile(join(path, 'local.txt'), 'local work')
    await expect(changeCheckout(path, 'main', signal)).rejects.toMatchObject({ reason: 'dirty' })
    expect((await status(path, signal)).branch).toBe('review')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)
