import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { activityPage, compactBoard, recordOperation, runPage } from '../src/history.ts'
import { initialState } from '../src/workflow.ts'
import type { PipelineState, RequirementId, RunId } from '../src/types.ts'

function historyFixture(count: number): PipelineState {
  const state = initialState()
  const item = randomUUID() as RequirementId
  state.requirements.push({ id: item, title: 'History', description: '', repo: null, stage: 'design', visit: 2,
    tasks: [], block: '', feedback: '', automaticMilestones: [] })
  for (let index = 0; index < count; index++) {
    state.runs.push({
      id: randomUUID() as RunId, item, repo: null, sessionId: 'session-' + index, template: 'technical-analysis',
      version: 1, visit: 1, stage: 'analysis', trigger: 'run', started: index, ended: index + 10, retryOf: null,
      input: 'An instruction', outcome: 'completed', result: 'Full result'.repeat(500), status: 'success',
      stageResult: { verdict: 'pass', summary: 'Summary', criteria: [], tests: [{ command: 'check', exitCode: 0, output: 'ok'.repeat(600) }] },
    })
  }
  return state
}

it('omits settled output and events from repeated board updates while paging over complete detached results', () => {
  const state = historyFixture(1_000)
  const projection = compactBoard(state)
  expect(projection.statistics).toMatchObject({ averageMs: 10, totalRuns: 1_000, active: 0 })
  expect(JSON.stringify(projection).length).toBeLessThan(JSON.stringify(state).length / 8)
  expect(projection.runs[0]).toMatchObject({ compact: true, input: '', result: '', stageResult: { tests: [] } })
  const first = runPage(state, null, null, 20)
  expect(first.runs[0]?.sessionId).toBe('session-999')
  expect(first.runs[0]?.result).toBe('Full result'.repeat(500))
  state.runs.push({ ...state.runs[0]!, id: randomUUID() as RunId, sessionId: 'new' })
  const next = runPage(state, null, first.next, 20)
  expect(next.runs[0]?.sessionId).toBe('session-979')
  first.runs[0]!.input = 'Local change'
  expect(state.runs[999]?.input).toBe('An instruction')
  expect(() => runPage(state, null, null, 100)).toThrow('Refresh')
})

it('keeps all rows of an import across page boundaries, with an exclusive cursor', () => {
  const state = historyFixture(0)
  const one = state.requirements[0]!
  state.requirements.push({ ...one, id: randomUUID() as RequirementId })
  state.revision++
  recordOperation(initialState(), state, 'importRequirements')
  const first = activityPage(state, null, null, 1)
  const second = activityPage(state, null, first.next, 1)
  expect(first.events[0]?.item).not.toBe(second.events[0]?.item)
  expect(second.next).toBeNull()
  expect(activityPage(state, one.id, null, 10).events).toEqual(second.events)
  expect(compactBoard(state).events).toBeUndefined()
  expect(() => activityPage(state, null, -1, 1)).toThrow('history')
})
