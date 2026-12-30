/** Session-scoped intake tools and the persisted owner-review draft. */
import type { Agent } from '@deepseek-ai/dsh-agent'
import { defineTool, ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import type { IntakeFields } from './types.ts'

/** Validate the editable fields at storage and Remote admission. */
export const intakeFieldsSchema = z.object({
  title: z.string().max(200),
  description: z.string().max(16_000),
  tasks: z.array(z.object({ title: z.string().max(200), criteria: z.string().max(2_000) })).max(50),
})

/** Limit an intake Agent to discussion and saving an owner-review draft.
 * @param agent - Agent composed under the requirements preset for intake.
 * @param save - Persist a proposal for this Agent's Session.
 * @returns Disposer for the scoped tool, prompt and inherited-tool restriction.
 */
export function registerIntake(agent: Agent, save: (draft: IntakeFields) => Promise<void>): () => void {
  const { ctx } = agent
  const unrestrict = ctx.tools.restrict({ allow: [] })
  const removeSection = ctx.systemPrompt.section({
    name: 'requirements:intake',
    order: 900,
    text: 'Help the user clarify a possible requirement. Ask about missing goals, users, scope, constraints and verifiable acceptance criteria. Use the user’s language. When the user asks for a draft, summarize what is known and label open questions. The owner decides whether to create a requirement and choose a workflow.',
    retirement: 'The requirements intake instructions no longer apply.',
  })
  const removeTool = ctx.tools.register(defineTool({
    name: 'save_requirement_draft',
    host: 'independent',
    description: 'Save a complete editable proposal for owner review when asked to organize a requirement. Preserve the user’s decisions and put unresolved questions in the description. This saves a draft without creating a requirement.',
    parameters: {
      title: { type: 'string', required: true, description: 'Short requirement title.' },
      description: { type: 'string', required: true, description: 'Goal, scope, constraints and open questions.' },
      tasks: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        title: { type: 'string', required: true }, criteria: { type: 'string', required: true },
      } }, description: 'Confirmed deliverables and their verifiable criteria.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async (args, execution) => {
      if (execution.agent !== agent) throw new ToolContextUnavailableError('Only this requirements discussion can save its draft.')
      const parsed = intakeFieldsSchema.safeParse(args)
      if (!parsed.success || !parsed.data.title.trim()) throw new ToolArgsError(['Provide a title and keep the draft within the field limits.'])
      execution.signal.throwIfAborted()
      await save(parsed.data)
      return 'Saved the draft for owner review.'
    },
    presentCall: () => ({ card: 'generic', title: 'Save requirement draft', kind: 'other', rawInput: {} }),
  }))
  return () => { removeTool(); removeSection(); unrestrict() }
}
