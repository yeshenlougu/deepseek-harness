import { pinWorkflow } from '../src/workflows.ts'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { FakeProvider, forgeContext, provide, ref, snapshot } from '../../../experimental/forge/tests/fake-provider.ts'
import { canonicalChangeRequest, collectDelivery } from '../src/delivery.ts'
import { checkoutIdentities } from '../src/git.ts'
import { missingEvidence } from '../src/results.ts'
import { initialState, reserve } from '../src/workflow.ts'
import type { RepositoryId, Requirement, RequirementId } from '../src/types.ts'

it('reads checks only for the matching origin and refuses a stale checkout without writing to the Forge', async () => {
  const ctx = await forgeContext()
  const provider = new FakeProvider()
  const path = await realpath(await mkdtemp(join(tmpdir(), 'pipeline-evidence-')))
  try {
    await provide(ctx, provider)
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', ...args], { cwd: path, stdio: 'pipe', encoding: 'utf8', timeout: 10_000 }).trim()
    git('init', '--initial-branch=topic')
    git('remote', 'add', 'origin', 'fake://fake.test/Octo/Demo')
    git('commit', '--allow-empty', '-m', 'Start')
    const state = initialState()
    const repo = randomUUID() as RepositoryId
    state.repositories.push({ id: repo, path })
    const request = ref(1)
    const url = canonicalChangeRequest(ctx, provider.changeRequestUrl(request))
    expect(() => canonicalChangeRequest(ctx, url + '?private=value')).toThrow('credential-free')
    const item: Requirement = { id: randomUUID() as RequirementId, repo, title: 'Evidence', description: '',
      tasks: [{ title: 'Report', criteria: 'Record the change' }], automaticMilestones: [], visit: 1, stage: 'development',
      feedback: '', block: '', changeRequests: [{ repo, url }] }
    state.requirements.push(item)
    pinWorkflow(state, item, { template: state.workflows!.find(entry => entry.id === 'quick-fix')!.id, version: 1 })
    const run = reserve(state, item, 'run', '', null).run
    const signal = AbortSignal.timeout(45_000)
    run.baseline = await checkoutIdentities(state.repositories, signal)
    await writeFile(join(path, 'report.md'), 'Complete\n')
    git('add', 'report.md')
    git('commit', '-m', 'Add report')
    const headSha = git('rev-parse', 'HEAD')
    let reads = 0
    provider.status.fetchChecks = async (target) => {
      reads++
      return snapshot(target, { headSha, checks: [{ name: 'Checks', state: 'success', url: null,
        workflow: null, startedAt: null, completedAt: null, rerun: null }] })
    }
    run.delivery = await collectDelivery(ctx, item, run, state.repositories, signal)
    expect(run.delivery).toMatchObject([{ files: ['report.md'], after: headSha, forge: { head: headSha, checks: 'success' } }])
    expect(missingEvidence(run, ['commit', 'pull-request', 'checks'])).toEqual([])
    git('remote', 'set-url', 'origin', 'fake://fake.test/Octo/Other')
    const other = await collectDelivery(ctx, item, run, state.repositories, signal)
    expect(other[0]?.forge).toBeUndefined()
    expect(reads).toBe(1)
    git('commit', '--allow-empty', '-m', 'Move head')
    run.delivery = await collectDelivery(ctx, item, run, state.repositories, signal)
    expect(run.delivery[0]?.stale).toBe(true)
    expect(missingEvidence(run, ['commit', 'pull-request', 'checks'])).toEqual(['commit', 'pull-request', 'checks'])
    expect(provider.calls).toEqual([])
    expect(reads).toBe(1)
  } finally {
    await ctx.fiber.dispose()
    await rm(path, { recursive: true, force: true })
  }
}, 60_000)
