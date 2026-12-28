/** Client fixture with the published workflow catalog and public board controls. */
import { starterWorkflows, standardWorkflow } from '../src/graph.ts'
import type { PipelineState } from '../src/types.ts'

/** Create an empty board without importing the Host.
 * @returns A fresh profile for each rendering test.
 */
export function initialState(): PipelineState {
  const run = { run: { template: 'technical-analysis', version: 1 } }
  const discussion = { chat: { template: 'design-chat', version: 1 }, finalize: { template: 'design-finalize', version: 1 } }
  return { version: 3, workflows: starterWorkflows(), defaultWorkflow: { template: standardWorkflow, version: 1 },
    defaults: { analysis: true, design: 'interactive', audit: true },
    revision: 0, requirements: [], repositories: [], runs: [], templates: [],
    roles: { analysis: { calls: run }, design: { calls: discussion }, development: { calls: run }, rework: { calls: run },
      audit: { calls: run }, acceptance: { calls: discussion } },
  }
}
