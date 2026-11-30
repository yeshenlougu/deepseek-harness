/** Skill file ownership, conflict detection, and preservation of bundle resources. */

import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { expect, it, onTestFinished } from 'vitest'
import * as SkillFilesystem from '../src/index.ts'
import SkillManagement from '../src/management.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'skill-management-viewer': { readonly kind: 'skill-management-viewer' }
  }
}

async function fixture() {
  const temporary = await mkdtemp(join(tmpdir(), 'dsh-skill-management-'))
  onTestFinished(async () => { await rm(temporary, { recursive: true, force: true }) })
  const home = await realpath(temporary)
  const root = join(home, 'skills')
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  return { ctx, home, root }
}

function content(name = 'review', body = 'Original') {
  return `---\nname: ${name}\ndescription: Review the change.\n---\n\n${body}\n`
}

it('creates, updates, and removes only instructions, leaving bundle resources intact', async () => {
  const { ctx, home, root } = await fixture()
  const service = new SkillManagement(ctx, { dshHome: home })
  const selection = { name: 'review', inventoryPath: join(root, 'review', 'SKILL.md') }
  const resource = join(root, 'review', 'reference.md')
  service.create({ name: 'review', content: content() })
  await writeFile(resource, 'Resource')
  const first = service.open(selection)
  expect(first.content).toBe(content())
  service.update({ ...selection, revision: first.revision, content: content('review', 'Updated') })
  const second = service.open(selection)
  expect(second.content).toContain('Updated')
  expect(second.revision).not.toBe(first.revision)
  service.remove({ ...selection, revision: second.revision })
  await expect(readFile(selection.inventoryPath)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(readFile(resource, 'utf8')).resolves.toBe('Resource')
  expect(() => { service.create({ name: 'review', content: content() }) }).toThrow(expect.objectContaining({ code: 'skillManagement/conflict' }))
})

it('rejects traversal, another installation path, invalid frontmatter and duplicate names', async () => {
  const { ctx, home, root } = await fixture()
  const service = new SkillManagement(ctx, { dshHome: home })
  for (const input of [
    { name: '../review', content: content() },
    { name: 'review', content: 'No frontmatter' },
    { name: 'review', content: content('another') },
    { name: 'review', content: content().replace('---\n\n', 'user-invocable: maybe\n---\n\n') },
    { name: 'review', content: content('review', 'x'.repeat(256 * 1024)) },
  ]) expect(() => { service.create(input) }).toThrow(expect.objectContaining({ code: 'skillManagement/invalid' }))
  await mkdir(root, { mode: 0o700 })
  const flat = join(root, 'review.md')
  await writeFile(flat, content(), { mode: 0o600 })
  expect(() => { service.create({ name: 'review', content: content() }) }).toThrow(expect.objectContaining({ code: 'skillManagement/conflict' }))
  expect(() => service.open({ name: 'review', inventoryPath: join(home, 'review.md') })).toThrow(expect.objectContaining({ code: 'skillManagement/not-managed' }))
  const first = service.open({ name: 'review', inventoryPath: flat })
  expect(first.content).toBe(content())
  service.remove({ name: 'review', inventoryPath: flat, revision: first.revision })
  await expect(readFile(flat)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('refuses an outdated update and removal after an external file change', async () => {
  const { ctx, home, root } = await fixture()
  const service = new SkillManagement(ctx, { dshHome: home })
  service.create({ name: 'review', content: content() })
  const selection = { name: 'review', inventoryPath: join(root, 'review', 'SKILL.md') }
  const { revision } = service.open(selection)
  const external = content('review', 'Changed elsewhere')
  await writeFile(selection.inventoryPath, external)
  expect(() => { service.update({ ...selection, revision, content: content('review', 'Overwrite') }) }).toThrow(expect.objectContaining({ code: 'skillManagement/conflict' }))
  expect(() => { service.remove({ ...selection, revision }) }).toThrow(expect.objectContaining({ code: 'skillManagement/conflict' }))
  await expect(readFile(selection.inventoryPath, 'utf8')).resolves.toBe(external)
})

it.skipIf(process.platform === 'win32')('rejects linked roots, bundles, instructions, and hardlinked files', async () => {
  const { ctx, home, root } = await fixture()
  const service = new SkillManagement(ctx, { dshHome: home })
  const outside = join(home, 'outside')
  const outsideFile = join(outside, 'SKILL.md')
  await mkdir(outside)
  await writeFile(outsideFile, content())
  await symlink(outside, root)
  expect(() => { service.create({ name: 'review', content: content() }) }).toThrow(expect.objectContaining({ code: 'skillManagement/not-managed' }))
  await rm(root)
  await mkdir(root, { mode: 0o700 })
  await symlink(outside, join(root, 'review'))
  expect(() => service.open({ name: 'review', inventoryPath: join(root, 'review', 'SKILL.md') })).toThrow(expect.objectContaining({ code: 'skillManagement/not-managed' }))
  const flat = join(root, 'review.md')
  await symlink(outsideFile, flat)
  expect(() => service.open({ name: 'review', inventoryPath: flat })).toThrow(expect.objectContaining({ code: 'skillManagement/not-managed' }))
  await rm(flat)
  await link(outsideFile, flat)
  expect(() => service.open({ name: 'review', inventoryPath: flat })).toThrow(expect.objectContaining({ code: 'skillManagement/not-managed' }))
  await expect(readFile(outsideFile, 'utf8')).resolves.toBe(content())
})

it('denies every operation for a non-owner before consulting the filesystem', async () => {
  const { ctx, home, root } = await fixture()
  const signal = new AbortController().signal
  const scope = ctx.extend({ invocation: {
    request: { namespace: 'skillManagement', method: 'open', args: {} }, service: 'skillManagement', signal,
    peer: { id: brandString<PeerId>('fixture'), ctx, principal: { kind: 'skill-management-viewer' }, interactions: 'answer', signal, dispose: async () => {} },
    uplink: async function* () {},
  } satisfies RemoteInvocation })
  const service = new SkillManagement(scope, { dshHome: home })
  const input = { name: 'review', inventoryPath: join(root, 'review.md'), revision: 'absent', content: content() }
  for (const call of [() => service.open(input), () => service.create(input), () => service.update(input), () => service.remove(input)]) {
    expect(call).toThrow(expect.objectContaining({ code: 'skillManagement/owner-only' }))
  }
  await expect(readFile(input.inventoryPath)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('invalidates a mounted filesystem provider before a post-commit inventory read', async () => {
  const { ctx, home, root } = await fixture()
  const registry = new SkillRegistry(ctx)
  const providerCtx = ctx.extend({})
  const writerCtx = ctx.extend({})
  await providerCtx.plugin(SkillFilesystem, { dshHome: home, agentsHome: join(home, 'agents'), watch: false })
  const service = new SkillManagement(writerCtx, { dshHome: home })
  const options = { cwd: home }
  expect((await registry.snapshot(options)).skills).toEqual([])
  service.create({ name: 'review', content: content() })
  expect((await registry.snapshot(options)).skills).toEqual([expect.objectContaining({ name: 'review' })])
  const target = { name: 'review', inventoryPath: join(root, 'review', 'SKILL.md') }
  service.remove({ ...target, revision: service.open(target).revision })
  expect((await registry.snapshot(options)).skills).toEqual([])
})
