import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, type TestContext } from 'vitest'
import { isSafePathSegment, planAnalysisWorkspace, prepareAnalysisWorkspace, previewAnalysisWorkspace } from '../src/analysis-workspace.ts'
import type { Repository, RepositoryId, RequirementId } from '../src/types.ts'

const signal = new AbortController().signal
const ownerFile = '.dsh-requirement-workspace.json'
const linkType = process.platform === 'win32' ? 'junction' : 'dir'

const requirementId = () => randomUUID() as RequirementId
const contains = (text: string): unknown => expect.stringContaining(text)

async function fixture(context: TestContext) {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-analysis-workspace-'))
  context.onTestFinished(() => rm(temp, { recursive: true, force: true }))
  const root = await realpath(temp)
  const config = { defaultWorkspace: join(root, 'default'), analysisRoot: join(root, 'analysis') }
  await Promise.all([mkdir(config.defaultWorkspace, { mode: 0o700 }), mkdir(config.analysisRoot, { mode: 0o700 })])
  return { root, config }
}

async function checkout(root: string, ...segments: string[]): Promise<Repository> {
  const path = join(root, ...segments)
  await mkdir(path, { recursive: true, mode: 0o700 })
  execFileSync('git', ['init', '--quiet'], { cwd: path, stdio: 'pipe', timeout: 10_000 })
  return { id: randomUUID() as RepositoryId, path: await realpath(path) }
}

it('uses the default directory or the selected checkout root', async (context) => {
  const { root, config } = await fixture(context)
  const first = await checkout(root, 'projects', 'α')
  for (const [repos, kind, path] of [
    [[], 'default', config.defaultWorkspace], [[first], 'repository', first.path],
  ] as const) {
    const preview = await previewAnalysisWorkspace(config, repos, '../unused')
    expect(preview).toEqual({ kind, path })
    const plan = await planAnalysisWorkspace(config, repos, '../unused')
    expect(plan).toEqual({ kind, path, repositories: repos.map(repo => repo.path) })
    await expect(prepareAnalysisWorkspace(plan, requirementId(), signal)).resolves.toBe(path)
  }
  expect(await readdir(config.defaultWorkspace)).toEqual([])
  expect(await readdir(config.analysisRoot)).toEqual([])
})

it('links sibling repositories in a managed workspace and still opens a saved common-parent plan', async (context) => {
  const { root, config } = await fixture(context)
  const first = await checkout(root, 'projects', 'Alpha')
  const second = await checkout(root, 'projects', 'Beta')
  const repositories = [first.path, second.path]
  const id = requirementId()
  const plan = await planAnalysisWorkspace(config, [first, second], 'plan')
  expect(plan).toMatchObject({ kind: 'symlink', path: join(config.analysisRoot, 'plan'), repositories })
  await expect(prepareAnalysisWorkspace(plan, id, signal)).resolves.toBe(plan.path)
  expect(await realpath(join(plan.path, 'Alpha'))).toBe(first.path)
  expect(await realpath(join(plan.path, 'Beta'))).toBe(second.path)
  const legacy = { kind: 'common-parent', path: dirname(first.path), repositories } as const
  await expect(prepareAnalysisWorkspace({ ...legacy, repositories }, id, signal)).resolves.toBe(legacy.path)
})

it('previews links in the canonical analysis root before a directory name is entered', async (context) => {
  const { root, config } = await fixture(context)
  const first = await checkout(root, 'area', 'Alpha')
  const second = await checkout(root, 'area', 'subarea', 'Beta')
  const analysisAlias = join(root, 'analysis-alias')
  await symlink(config.analysisRoot, analysisAlias, linkType)
  const viaAlias = { ...config, analysisRoot: analysisAlias }
  const links = [{ name: 'Alpha', target: first.path }, { name: 'Beta', target: second.path }]
  await expect(previewAnalysisWorkspace(viaAlias, [first, second], undefined)).resolves.toEqual({
    kind: 'symlink', path: null, analysisRoot: config.analysisRoot, links,
  })
  const path = join(config.analysisRoot, '计划')
  await expect(previewAnalysisWorkspace(viaAlias, [second, first], '计划')).resolves.toEqual({
    kind: 'symlink', path, analysisRoot: config.analysisRoot, links: [...links].reverse(),
  })
  await expect(planAnalysisWorkspace(viaAlias, [first, second], undefined)).rejects.toMatchObject({ code: 'PIPELINE_INVALID' })
  expect(await readdir(config.analysisRoot)).toEqual([])
})

it('accepts only portable literal directory segments', () => {
  for (const name of ['', ' ', '.', '..', 'folder.', 'folder ', ' folder', '../escape', 'a/b', 'a\\b', 'D:relative', 'aux.backup', 'con .txt', 'COM¹.md', 'LPT3', 'NUL', 'CONIN$', 'a:b', 'a\u0000b', 'a\u0001b', 'a\u007fb', 'a\ud801b', 'x'.repeat(81), '😀'.repeat(64)]) {
    expect(isSafePathSegment(name, 80), name).toBe(false)
  }
  for (const name of ['name', '需求分析', '.notes', 'file name', 'CONSOLE', 'x'.repeat(80), '😀'.repeat(63)]) {
    expect(isSafePathSegment(name, 80), name).toBe(true)
  }
})

it('refuses unsafe and duplicate link names, occupied paths, and reserved aliases during planning', async (context) => {
  const { root, config } = await fixture(context)
  const first = await checkout(root, 'area', 'Alpha')
  const second = await checkout(root, 'elsewhere', 'Beta')
  const sameLabel = await checkout(root, 'elsewhere', 'alpha')
  const reservedLabel = await checkout(root, 'another', ownerFile)
  await expect(planAnalysisWorkspace(config, [first, sameLabel], 'plan')).rejects.toMatchObject({ code: 'PIPELINE_INVALID', message: contains('link name') })
  await expect(planAnalysisWorkspace(config, [first, reservedLabel], 'plan')).rejects.toMatchObject({ code: 'PIPELINE_INVALID' })
  await expect(planAnalysisWorkspace(config, [first, second], '  ')).rejects.toMatchObject({ code: 'PIPELINE_INVALID' })
  await expect(planAnalysisWorkspace(config, [first, second], 'Plan', [join(config.analysisRoot, 'plan')])).rejects.toMatchObject({ code: 'PIPELINE_WORKSPACE' })
  const occupiedPath = join(config.analysisRoot, 'occupied')
  await writeFile(occupiedPath, 'foreign file')
  await expect(planAnalysisWorkspace(config, [first, second], 'occupied')).rejects.toMatchObject({ code: 'PIPELINE_WORKSPACE' })
  expect(await readFile(occupiedPath, 'utf8')).toBe('foreign file')
  const missingPath = join(root, 'missing')
  await symlink(missingPath, join(config.analysisRoot, 'dangling'), linkType)
  await expect(planAnalysisWorkspace(config, [first, second], 'dangling')).rejects.toMatchObject({ code: 'PIPELINE_WORKSPACE' })
})

it('checks configured directories and registered checkout identities without provisioning paths', async (context) => {
  const { root, config } = await fixture(context)
  const first = await checkout(root, 'area', 'Alpha')
  const second = await checkout(root, 'elsewhere', 'Beta')
  const checkoutAlias = join(root, 'alias')
  await symlink(first.path, checkoutAlias, linkType)
  await expect(planAnalysisWorkspace(config, [first, { ...second, path: checkoutAlias }], 'plan')).rejects.toMatchObject({ code: 'PIPELINE_CHECKOUT', message: contains(checkoutAlias) })
  await expect(planAnalysisWorkspace(config, [first, { ...first, id: second.id }], 'plan')).rejects.toMatchObject({ code: 'PIPELINE_INVALID' })
  const subdirectory = join(first.path, 'src')
  await mkdir(subdirectory)
  await expect(planAnalysisWorkspace(config, [{ ...first, path: subdirectory }], undefined)).rejects.toMatchObject({ code: 'PIPELINE_CHECKOUT' })
  const missing = join(root, 'missing')
  await expect(previewAnalysisWorkspace({ ...config, defaultWorkspace: missing }, [], undefined)).rejects.toMatchObject({ code: 'PIPELINE_WORKSPACE' })
  await expect(planAnalysisWorkspace({ ...config, analysisRoot: missing }, [first, second], 'plan')).rejects.toMatchObject({ code: 'PIPELINE_WORKSPACE' })
  await expect(lstat(missing)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(planAnalysisWorkspace({ ...config, analysisRoot: first.path }, [first, second], 'cycle')).rejects.toMatchObject({ code: 'PIPELINE_WORKSPACE', message: contains('link cycle') })
})

it('rechecks missing or relocated checkouts before creating a link workspace', async (context) => {
  const { root, config } = await fixture(context)
  const first = await checkout(root, 'area', 'Alpha')
  const second = await checkout(root, 'elsewhere', 'Beta')
  const plan = await planAnalysisWorkspace(config, [first, second], 'plan')
  const id = requirementId()
  const moved = join(root, 'moved')
  await rename(second.path, moved)
  await expect(prepareAnalysisWorkspace(plan, id, signal)).rejects.toMatchObject({ code: 'PIPELINE_CHECKOUT' })
  await symlink(moved, second.path, linkType)
  await expect(prepareAnalysisWorkspace(plan, id, signal)).rejects.toMatchObject({ code: 'PIPELINE_CHECKOUT' })
  expect(await readdir(config.analysisRoot)).toEqual([])
  await rm(second.path)
  await rename(moved, second.path)
  await expect(prepareAnalysisWorkspace(plan, id, signal)).resolves.toBe(plan.path)
  expect(await realpath(join(plan.path, 'Beta'))).toBe(second.path)
})

it('rejects an analysis root that becomes a directory link after planning', async (context) => {
  const { root, config } = await fixture(context)
  const first = await checkout(root, 'area', 'Alpha')
  const second = await checkout(root, 'elsewhere', 'Beta')
  const plan = await planAnalysisWorkspace(config, [first, second], 'plan')
  const id = requirementId()
  const moved = join(root, 'moved-analysis')
  await rename(config.analysisRoot, moved)
  await symlink(moved, config.analysisRoot, linkType)
  await expect(prepareAnalysisWorkspace(plan, id, signal)).rejects.toMatchObject({ code: 'PIPELINE_WORKSPACE' })
  expect(await readdir(moved)).toEqual([])
})

it('reuses owned links and fills only missing entries, and refuses a different requirement', async (context) => {
  const { root, config } = await fixture(context)
  const first = await checkout(root, 'area', 'Alpha')
  const second = await checkout(root, 'elsewhere', 'Beta')
  const plan = await planAnalysisWorkspace(config, [first, second], 'plan')
  const id = requirementId()
  const markerPath = join(plan.path, ownerFile)
  const firstLink = join(plan.path, 'Alpha')
  const secondLink = join(plan.path, 'Beta')
  await expect(prepareAnalysisWorkspace(plan, id, signal)).resolves.toBe(plan.path)
  const marker = await readFile(markerPath, 'utf8')
  expect(JSON.parse(marker)).toMatchObject({ version: 1, requirementId: id, path: plan.path })
  const before = await lstat(firstLink, { bigint: true })
  await unlink(secondLink)
  await expect(prepareAnalysisWorkspace(plan, requirementId(), signal)).rejects.toMatchObject({ code: 'PIPELINE_WORKSPACE', message: contains('ownership marker') })
  await expect(lstat(secondLink)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(prepareAnalysisWorkspace(plan, id, signal)).resolves.toBe(plan.path)
  expect(await readFile(markerPath, 'utf8')).toBe(marker)
  expect((await lstat(firstLink, { bigint: true })).ino).toBe(before.ino)
  expect(await realpath(firstLink)).toBe(first.path)
  expect(await realpath(secondLink)).toBe(second.path)
})

it('leaves caller-owned conflicts in place and does not write through a replacement directory link', async (context) => {
  const { root, config } = await fixture(context)
  const first = await checkout(root, 'area', 'Alpha')
  const second = await checkout(root, 'elsewhere', 'Beta')
  const plan = await planAnalysisWorkspace(config, [first, second], 'plan')
  const id = requirementId()
  const untouched = join(root, 'untouched')
  await mkdir(untouched)
  await symlink(untouched, plan.path, linkType)
  await expect(prepareAnalysisWorkspace(plan, id, signal)).rejects.toMatchObject({ code: 'PIPELINE_WORKSPACE' })
  expect(await readdir(untouched)).toEqual([])
  await rm(plan.path)
  await mkdir(plan.path)
  const occupied = join(plan.path, 'Alpha')
  await writeFile(occupied, 'an unrelated file')
  await expect(prepareAnalysisWorkspace(plan, id, signal)).rejects.toMatchObject({ code: 'PIPELINE_WORKSPACE' })
  expect(await readdir(plan.path)).toEqual(['Alpha'])
  expect(await readFile(occupied, 'utf8')).toBe('an unrelated file')
})

it('leaves tampered links in place and stops before filling broken or missing entries', async (context) => {
  const { root, config } = await fixture(context)
  const first = await checkout(root, 'area', 'Alpha')
  const second = await checkout(root, 'elsewhere', 'Beta')
  const plan = await planAnalysisWorkspace(config, [first, second], 'plan')
  const id = requirementId()
  await prepareAnalysisWorkspace(plan, id, signal)
  const wrong = join(plan.path, 'Alpha')
  const missing = join(plan.path, 'Beta')
  await unlink(wrong)
  await unlink(missing)
  await symlink(second.path, wrong, linkType)
  await expect(prepareAnalysisWorkspace(plan, id, signal)).rejects.toMatchObject({ code: 'PIPELINE_WORKSPACE', message: contains(wrong) })
  expect(await realpath(wrong)).toBe(second.path)
  await expect(lstat(missing)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('allows only one owner to prepare the same path and leaves no directory after pre-abort', async (context) => {
  const { root, config } = await fixture(context)
  const first = await checkout(root, 'area', 'Alpha')
  const second = await checkout(root, 'elsewhere', 'Beta')
  const plan = await planAnalysisWorkspace(config, [first, second], 'plan')
  const ids = [requirementId(), requirementId()]
  const reason = new Error('cancelled before starting')
  await expect(prepareAnalysisWorkspace(plan, ids[0]!, AbortSignal.abort(reason))).rejects.toBe(reason)
  expect(await readdir(config.analysisRoot)).toEqual([])
  const results = await Promise.allSettled(ids.map(id => prepareAnalysisWorkspace(plan, id, signal)))
  expect(results.filter(result => result.status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: plan.path }])
  const rejected = results.filter(result => result.status === 'rejected')
  expect(rejected).toHaveLength(1)
  expect(rejected[0]?.reason).toMatchObject({ code: 'PIPELINE_WORKSPACE' })
  const marker = await readFile(join(plan.path, ownerFile), 'utf8')
  expect(JSON.parse(marker)).toMatchObject({ requirementId: ids[results.findIndex(result => result.status === 'fulfilled')] })
})
