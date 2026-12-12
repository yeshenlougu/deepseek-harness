/** Wall-clock rules and committed stage changes for the requirements pipeline. */
import { randomUUID } from 'node:crypto'
import { Temporal } from '@js-temporal/polyfill'
import { z } from 'zod'
import { automaticMilestones } from './milestones.ts'
import type { AutomaticMilestone, PipelineScheduleRequest, PipelineScheduleRule, PipelineState } from './types.ts'
import { requireCondition } from './workflow.ts'

const MAX_RULES = 100
const MAX_ONCE_LEAD_MS = 366 * 24 * 60 * 60 * 1_000
const localTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u)

function resolveZone(value: string): string | undefined {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone
  } catch (error) {
    if (error instanceof RangeError) return undefined
    throw error
  }
}

const zone = z.string().max(100).regex(/^[a-z][a-z\d_+./-]*$/iu).transform((value, ctx) => {
  const canonical = resolveZone(value)
  if (canonical !== undefined) return canonical
  ctx.addIssue({ code: 'custom', message: 'Use a named IANA time zone.' })
  return z.NEVER
})

const scheduleFields = z.object({
  stage: z.enum(automaticMilestones), action: z.enum(['start', 'drain']), frequency: z.enum(['daily', 'once']),
  time: localTime, date: z.iso.date().optional(), timeZone: zone,
})

function withOptionalDate<T extends { date?: string | undefined }>({ date, ...rest }: T): Omit<T, 'date'> & { date?: string } {
  return date === undefined ? rest : { ...rest, date }
}

function resolveLocal(date: Temporal.PlainDate, time: string, timeZone: string): number | undefined {
  const local = date.toPlainDateTime(time)
  const zoned = local.toZonedDateTime(timeZone, { disambiguation: 'earlier' })
  return zoned.toPlainDateTime().equals(local) ? zoned.epochMilliseconds : undefined
}

function localDate(epoch: number, timeZone: string): Temporal.PlainDate {
  return Temporal.Instant.fromEpochMilliseconds(epoch).toZonedDateTimeISO(timeZone).toPlainDate()
}

function onceAt(rule: PipelineScheduleRequest): number | undefined {
  return rule.date === undefined ? undefined : resolveLocal(Temporal.PlainDate.from(rule.date), rule.time, rule.timeZone)
}

function nextDaily(rule: PipelineScheduleRequest, after: number): number {
  let date = localDate(after, rule.timeZone)
  // A named zone can skip an entire calendar day. Bound the search even if its transition data is invalid.
  for (let attempt = 0; attempt < 4; attempt++, date = date.add({ days: 1 })) {
    const candidate = resolveLocal(date, rule.time, rule.timeZone)
    if (candidate !== undefined && candidate > after) return candidate
  }
  throw new RangeError('No daily pipeline occurrence could be resolved in this time zone.')
}

const MAX_SCHEDULE_EPOCH = Date.parse('9999-12-31T23:59:59.999Z')

function validSavedOccurrence(rule: PipelineScheduleRule): boolean {
  if (rule.frequency === 'once') {
    const target = onceAt(rule)
    return target !== undefined && (rule.status === 'missed' ? rule.nextAt === null : rule.nextAt === target)
  }
  if (rule.date !== undefined || rule.status !== undefined || rule.nextAt === null) return false
  return resolveLocal(localDate(rule.nextAt, rule.timeZone), rule.time, rule.timeZone) === rule.nextAt
}

const storedSchedule = scheduleFields.extend({
  id: z.uuid(), nextAt: z.int().min(0).max(MAX_SCHEDULE_EPOCH).nullable(), status: z.literal('missed').optional(),
}).transform(({ status, ...value }, ctx): PipelineScheduleRule => {
  const rule = { ...withOptionalDate(value), ...(status === undefined ? {} : { status }) }
  if (validSavedOccurrence(rule)) return rule
  ctx.addIssue({ code: 'custom', message: 'Invalid saved pipeline occurrence.' })
  return z.NEVER
})

function ruleKey(rule: PipelineScheduleRule): string {
  const occurrence = rule.frequency === 'daily' ? `${rule.timeZone}:${rule.time}` : onceAt(rule)
  return `${rule.stage}:${rule.action}:${rule.frequency}:${occurrence}`
}

/** Validated, bounded saved rules with unique IDs and occurrences. */
export const schedulesSchema = z.array(storedSchedule).max(MAX_RULES).transform((rules, ctx) => {
  if (new Set(rules.map(rule => rule.id)).size === rules.length && new Set(rules.map(ruleKey)).size === rules.length) return rules
  ctx.addIssue({ code: 'custom', message: 'Saved scheduling rule IDs and occurrences must be unique.' })
  return z.NEVER
})

/** Add one future occurrence or a daily rule to the transaction draft.
 * @param state - Pipeline transaction draft.
 * @param request - Owner-supplied schedule fields.
 * @param now - Epoch milliseconds at validation in the serialized transaction.
 * @throws If the rule is invalid, a duplicate, outside the scheduling horizon, or exceeds the rule limit.
 */
export function addScheduleRule(state: PipelineState, request: PipelineScheduleRequest, now: number): void {
  const parsed = scheduleFields.safeParse(request)
  requireCondition(parsed.success, 'invalid', 'Select an automatic stage, valid time and named time zone.')
  const rule = withOptionalDate(parsed.data)
  requireCondition(rule.frequency !== 'daily' || rule.date === undefined, 'invalid', 'Remove the date from the daily rule.')
  const nextAt = rule.frequency === 'daily' ? nextDaily(rule, now) : onceAt(rule)
  requireCondition(nextAt !== undefined && nextAt > now, 'invalid', 'Select a future date and time that exists in the selected time zone.')
  requireCondition(rule.frequency === 'daily' || nextAt - now <= MAX_ONCE_LEAD_MS, 'invalid', 'Schedule a one-time action within the next 366 days.')
  const rules = state.schedules ?? []
  requireCondition(rules.length < MAX_RULES, 'invalid', 'Remove a scheduling rule before adding another. The limit is 100 rules.')
  const entry = { ...rule, id: randomUUID(), nextAt }
  const key = ruleKey(entry)
  requireCondition(!rules.some(existing => ruleKey(existing) === key), 'invalid', 'This stage already has the same scheduling rule.')
  state.schedules = [...rules, entry]
}

/** Remove a saved rule without changing the current stage setting.
 * @param state - Pipeline transaction draft.
 * @param id - Scheduling rule ID.
 */
export function removeScheduleRule(state: PipelineState, id: string): void {
  requireCondition(z.uuid().safeParse(id).success, 'invalid', 'Select a valid scheduling rule.')
  const rules = state.schedules ?? []
  const next = rules.filter(rule => rule.id !== id)
  requireCondition(next.length !== rules.length, 'missing', 'The scheduling rule could not be found.')
  state.schedules = next
}

/** Enable a stage and resume automatic reservations if it has been drained.
 * @param state - Pipeline transaction draft.
 * @param stage - Automatic stage to enable.
 */
export function startAutomaticStage(state: PipelineState, stage: AutomaticMilestone): void {
  state.stageAutomation = automaticMilestones.filter(entry => entry === stage || state.stageAutomation?.includes(entry))
  if (state.drainedStages?.includes(stage)) state.drainedStages = state.drainedStages.filter(entry => entry !== stage)
}

/** Restart with future daily occurrences and retain expired one-time rules for the owner to review.
 * @param state - Loaded pipeline state, before publication or dispatch.
 * @param now - Epoch milliseconds when the Host checks for missed occurrences.
 * @returns Whether the loaded snapshot needs a new revision.
 */
export function skipMissedSchedules(state: PipelineState, now: number): boolean {
  let changed = false
  for (const rule of state.schedules ?? []) {
    if (rule.nextAt === null || rule.nextAt > now) continue
    if (rule.frequency === 'daily') rule.nextAt = nextDaily(rule, now)
    else {
      rule.nextAt = null
      rule.status = 'missed'
    }
    changed = true
  }
  return changed
}

/** Apply due actions in chronological order, with a drain winning equal-time conflicts.
 * @param state - Pipeline transaction draft.
 * @param now - Epoch milliseconds at the dispatch decision.
 * @returns Whether any actions and their recurrence changes must be committed before dispatch.
 */
export function applyDueSchedules(state: PipelineState, now: number): boolean {
  const due = (state.schedules ?? []).flatMap(rule => rule.nextAt !== null && rule.nextAt <= now ? [{ rule, at: rule.nextAt }] : [])
  if (!due.length) return false
  due.sort((a, b) => a.at - b.at || Number(a.rule.action === 'drain') - Number(b.rule.action === 'drain'))
  const consumed = new Set<string>()
  for (const { rule } of due) {
    if (rule.action === 'start') startAutomaticStage(state, rule.stage)
    else state.drainedStages = automaticMilestones.filter(stage => stage === rule.stage || state.drainedStages?.includes(stage))
    if (rule.frequency === 'daily') rule.nextAt = nextDaily(rule, now)
    else consumed.add(rule.id)
  }
  state.schedules = state.schedules?.filter(rule => !consumed.has(rule.id)) ?? []
  return true
}
