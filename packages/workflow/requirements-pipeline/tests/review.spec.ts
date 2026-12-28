import { beginWorkflow, routeInputs } from '../src/graph.ts'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { appendRevision, readRevision, recordOriginal, writeArchivedFile } from '../src/archive-files.ts'
import { missingEvidence, verdictFor } from '../src/results.ts'
import { stateSchema } from '../src/storage.ts'
import type { ActiveStage, RepositoryId, Requirement, RequirementId, StageResult } from '../src/types.ts'
import { canAutoApprove, decide, decisionFor, initialState, openReview, reserve } from '../src/workflow.ts'

afterEach(() => { vi.unstubAllEnvs() })

const criteria = [{ title: 'Save', criteria: 'Reload the file' }, { title: 'Preview', criteria: 'Display the contents' }]
const pass: StageResult = {
  verdict: 'pass', summary: 'Both checks completed', tests: [],
  criteria: criteria.map((task, index) => ({ index: index + 1, verdict: 'pass', evidence: task.criteria })),
}

function settle(stage: ActiveStage, report?: StageResult) {
  const state = initialState()
  const item: Requirement = {
    id: randomUUID() as RequirementId, title: 'Review', description: '', repo: randomUUID() as RepositoryId,
    tasks: structuredClone(criteria), stage, visit: 1, block: '', feedback: '', automaticMilestones: [],
  }
  state.requirements.push(item)
  item.workflow = beginWorkflow(state.workflows![0]!.versions[0]!.definition, state.defaultWorkflow!, routeInputs(item), stage)
  state.repositories.push({ id: item.repo!, path: '/fixture' })
  const trigger = state.roles[stage].calls.finalize ? 'finalize' : 'run'
  const { run } = reserve(state, item, trigger, '', null)
  run.status = 'success'
  run.stageResult = report
  openReview(run)
  return { state, item, run }
}

it('requires one supported outcome per criterion and rejects contradictory passes', () => {
  expect(verdictFor(criteria, undefined)).toBe('unverified')
  expect(verdictFor(criteria, pass)).toBe('pass')
  expect(verdictFor(criteria, { ...pass, criteria: pass.criteria.slice(1) })).toBe('unverified')
  expect(verdictFor(criteria, { ...pass, criteria: [pass.criteria[0]!, pass.criteria[0]!] })).toBe('unverified')
  expect(verdictFor(criteria, { ...pass, criteria: pass.criteria.map(value => ({ ...value, evidence: ' ' })) })).toBe('unverified')
  expect(verdictFor(criteria, { ...pass, criteria: pass.criteria.map(value => ({ ...value, verdict: 'needs-info' })) })).toBe('needs-info')
  expect(verdictFor(criteria, { ...pass, tests: [{ command: 'check', exitCode: 1, output: 'failed' }] })).toBe('fail')
})

it.each(['design', 'audit', 'acceptance'] as const)('requires manual approval by default for %s', (stage) => {
  const { state, item, run } = settle(stage, pass)
  expect(canAutoApprove(state, item, run)).toBe(false)
  const request = decisionFor(run, 'approve')
  expect(() => { decide(state, item, request, 'automatic') }).toThrow('verified pass')
  decide(state, item, request, 'owner')
  expect(run.decisions).toMatchObject([{ action: 'approve', actor: 'owner', reviewId: request.reviewId }])
  expect(() => { decide(state, item, request, 'owner') }).toThrow()
  expect(run.decisions).toHaveLength(1)
  expect(stateSchema.parse(state)).toEqual(state)
})

it.each(['fail', 'unverified', 'needs-info'] as const)('does not advance a %s verdict without a recorded exception', (verdict) => {
  const { state, item, run } = settle('acceptance', { ...pass, verdict })
  expect(canAutoApprove(state, item, run)).toBe(false)
  expect(() => { decide(state, item, decisionFor(run, 'approve'), 'owner') }).toThrow('verified pass')
  expect(() => { decide(state, item, decisionFor(run, 'waive', '  '), 'owner') }).toThrow('reason')
  expect(item.stage).toBe('acceptance')
  decide(state, item, decisionFor(run, 'waive', 'Reviewed the offline fixture'), 'owner')
  expect(run.decisions?.[0]?.reason).toBe('Reviewed the offline fixture')
  expect(item.stage).toBe('done')
})

it('refuses obsolete criteria and mismatched run IDs', () => {
  const { state, item, run } = settle('audit', pass)
  const request = decisionFor(run, 'approve')
  expect(() => { decide(state, item, { ...request, runId: settle('audit').run.id }, 'owner') }).toThrow('Reopen')
  item.tasks[0]!.criteria = 'Updated'
  expect(() => { decide(state, item, request, 'owner') }).toThrow('Reopen')
  expect(run.approval).toBe('pending')
})

it('retains original and revised documents and refuses empty or stale edits', async (context) => {
  const home = await mkdtemp(join(tmpdir(), 'pipeline-review-'))
  context.onTestFinished(async () => { await rm(home, { recursive: true, force: true }) })
  vi.stubEnv('DSH_HOME', home)
  const { run } = settle('audit', pass)
  const target = run.documents![0]!
  await writeArchivedFile(home, run.item, run.id, target, '# Original')
  const original = recordOriginal(run, target, '# Original', 'agent')
  await appendRevision(home, run, target, '# Original', '# Edited')
  await expect(readRevision(home, run, target)).resolves.toBe('# Edited')
  await expect(readRevision(home, run, target, original.id)).resolves.toBe('# Original')
  await expect(appendRevision(home, run, target, '# Edited', '   ')).rejects.toThrow('Markdown')
  await expect(appendRevision(home, run, target, '# Original', 'Other')).rejects.toThrow('changed')
  expect(run.revisions).toHaveLength(2)
})

it('requires a clean new commit and successful checks on the exact recorded head only when configured', () => {
  const { run } = settle('development', pass)
  expect(missingEvidence(run, [])).toEqual([])
  expect(missingEvidence(run, ['tests', 'commit', 'pull-request', 'checks'])).toEqual(['tests', 'commit', 'pull-request', 'checks'])
  const after = 'a'.repeat(40)
  run.delivery = [{ repo: run.repo!, before: 'b'.repeat(40), after, at: 1, branch: 'main', files: ['app.ts'], changes: [],
    truncated: false, stale: false, forge: { url: 'https://example.test/requests/1', state: 'open', draft: false, head: after,
      checks: 'success', jobs: [{ name: 'lint', state: 'success' }] } }]
  const current = run.delivery[0]!
  expect(missingEvidence(run, ['commit', 'pull-request', 'checks'])).toEqual([])
  current.forge!.head = 'c'.repeat(40)
  expect(missingEvidence(run, ['commit', 'pull-request', 'checks'])).toEqual(['pull-request', 'checks'])
  current.forge!.head = after
  current.forge!.checks = 'incomplete'
  expect(missingEvidence(run, ['checks'])).toEqual(['checks'])
  current.stale = true
  expect(missingEvidence(run, ['commit', 'checks'])).toEqual(['commit', 'checks'])
})
