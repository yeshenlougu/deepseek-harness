/** Skill inventory layer mapping: file layers keep their rank and unknown sources land in runtime. */
import { Context } from '@deepseek-ai/cordis'
import { provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { describe, expect, it, vi } from 'vitest'
import { layerOf, SkillCatalogInventory } from '../src/skill-inventory.ts'

describe('skill inventory layers', () => {
  it('maps every declared discovery source', () => {
    expect(layerOf('project-dsh')).toBe('project-dsh')
    expect(layerOf('project-agents')).toBe('project-agents')
    expect(layerOf('custom')).toBe('custom')
    expect(layerOf('user-dsh')).toBe('user-dsh')
    expect(layerOf('user-agents')).toBe('user-agents')
    expect(layerOf('bundled')).toBe('bundled')
    expect(layerOf('runtime')).toBe('runtime')
  })

  it('treats an unrecognized provider source as a runtime registration', () => {
    expect(layerOf('connector-upstream')).toBe('runtime')
  })
})

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'skill-inventory-viewer': { readonly kind: 'skill-inventory-viewer' }
  }
}

it('shows viewers the default skill scope without exposing host paths', async () => {
  const ctx = new Context()
  const signal = new AbortController().signal
  const snapshot = vi.fn(async () => ({ skills: [{
    name: 'review', description: 'Review a change.', provider: 'filesystem', source: 'user-dsh',
    path: '/private/home/.dsh/skills/review/SKILL.md', invocation: { modelInvocable: true, userInvocable: true },
  }] }))
  provideWorkingDirectoryFixture(ctx, '/private/project')
  ctx.provide('skills', { snapshot } as never)
  const scope = ctx.extend({ invocation: {
    request: { namespace: 'skills', method: 'inventory', args: {} },
    service: 'skillInventory',
    peer: {
      id: brandString<PeerId>('skill-inventory-viewer'), ctx, principal: { kind: 'skill-inventory-viewer' },
      interactions: 'answer', signal, dispose: async () => {},
    },
    signal,
    uplink: async function* () {},
  } satisfies RemoteInvocation })
  try {
    const inventory = await new SkillCatalogInventory(scope).inventory({ cwd: '/requested', presetId: 'missing' }, signal)
    expect(snapshot).toHaveBeenCalledWith({ cwd: '/private/project', scope: undefined, signal })
    expect(inventory).toEqual({ presetId: null, cwd: null, entries: [{
      name: 'review', description: 'Review a change.', provider: 'filesystem', layer: 'user-dsh', priority: 400,
      modelInvocable: true, userInvocable: true,
    }] })
  } finally {
    await ctx.fiber.dispose()
  }
})
