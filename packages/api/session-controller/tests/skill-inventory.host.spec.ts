/** Skill inventory layer mapping: file layers keep their rank and unknown sources land in runtime. */
import { describe, expect, it } from 'vitest'
import { layerOf } from '../src/skill-inventory.ts'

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
