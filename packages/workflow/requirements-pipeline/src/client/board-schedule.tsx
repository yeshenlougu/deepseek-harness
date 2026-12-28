/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** Board dialog for viewing and editing Host-owned stage schedules. */
import { useId, useRef, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PipelineState, Stage } from '../types.ts'
import type { Key } from './locale.ts'
import { stages, usePipelineAction } from './view.ts'
import type { Commands, T } from './view.ts'
import css from './board-schedule.module.css'

type Rule = NonNullable<PipelineState['schedules']>[number]
type Filter = Stage | 'all'

const actionLabels = { start: 'boardScheduleStart', drain: 'boardScheduleDrain', window: 'boardWindow' } as const satisfies Record<Rule['action'], Key>
const frequencyLabels = { daily: 'boardScheduleDaily', once: 'boardScheduleOnce' } as const satisfies Record<Rule['frequency'], Key>
const defaultTimes = { start: '21:00', drain: '06:00', window: '21:00' } satisfies Record<Rule['action'], string>

function Segments<Value extends string>({ label, name, value, options, change }: {
  label: string
  name: string
  value: Value
  options: readonly { value: Value; label: string }[]
  change: (value: Value) => void
}) {
  return <div className={css.segments} role="radiogroup" aria-label={label}>
    {options.map(option => <label key={option.value}>
      <input type="radio" name={name} value={option.value} checked={option.value === value} onChange={() => { change(option.value) }} />
      <span>{option.label}</span>
    </label>)}
  </div>
}

function ScheduleRule({ rule, remove, disabled, t }: {
  rule: Rule
  remove: (button: HTMLButtonElement) => void
  disabled: boolean
  t: T
}) {
  const title = t('boardScheduleRuleTitle', { stage: t(rule.stage), action: t(actionLabels[rule.action]) })
  const when = rule.frequency === 'daily' ? t('boardScheduleDailyAt', { time: rule.time })
    : t('boardScheduleOnceAt', { date: rule.date ?? '', time: rule.time })
  return <li className={css.rule}>
    <div className={css.ruleText}>
      <div className={css.ruleTiming}><strong>{title}</strong><span>{when}{rule.endTime && ` – ${rule.endTime}`}</span></div>
      <div className={css.ruleTiming}>
        <span>{t('boardScheduleZone', { zone: rule.timeZone })}</span>
        {rule.nextAt === null ? <span>{t('boardScheduleNoNext')}</span> :
          <time dateTime={new Date(rule.nextAt).toISOString()}>{t('boardScheduleNext', { date: new Intl.DateTimeFormat(undefined, {
            dateStyle: 'medium', timeStyle: 'short', timeZone: rule.timeZone,
          }).format(rule.nextAt) })}</time>}
        {rule.status === 'missed' && <span className={css.missed}>{t('boardScheduleMissed')}</span>}
      </div>
    </div>
    <Button size="sm" className={css.remove} disabled={disabled} onClick={(event) => { remove(event.currentTarget) }}
      aria-label={t('boardScheduleRemoveRule', { title, when, zone: rule.timeZone })}>{t('boardScheduleRemove')}</Button>
  </li>
}

/** Open the schedule list with the supplied lane as both filter and editor selection.
 * @param props - Initial lane, committed Host rules, and schedule mutation commands.
 * @returns Scheduling dialog with a read-only view when writes are unavailable.
 */
export function BoardSchedule({ initialStage, rules, commands, readOnly, onClose, t }: {
  initialStage: Filter
  rules: readonly Rule[]
  commands: Pick<Commands, 'addSchedule' | 'removeSchedule'>
  readOnly: boolean
  onClose: () => void
  t: T
}) {
  const id = useId()
  const filterInput = useRef<HTMLSelectElement>(null)
  const [filter, setFilter] = useState<Filter>(initialStage)
  const [stage, setStage] = useState<Stage>(initialStage === 'all' ? 'analysis' : initialStage)
  const [kind, setKind] = useState<Rule['action']>('start')
  const [frequency, setFrequency] = useState<Rule['frequency']>('daily')
  const [times, setTimes] = useState(defaultTimes)
  const [endTime, setEndTime] = useState('06:00')
  const [timeZone, setTimeZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone)
  const [today] = useState(() => {
    const now = new Date()
    const month = String(now.getMonth() + 1).padStart(2, '0')
    return `${now.getFullYear()}-${month}-${String(now.getDate()).padStart(2, '0')}`
  })
  const [date, setDate] = useState(today)
  const [expanded, setExpanded] = useState(true)
  const [status, setStatus] = useState<Key>()
  const { action, busy, failure, clearFailure } = usePipelineAction(t)
  const shown = filter === 'all' ? rules : rules.filter(rule => rule.stage === filter)
  const locked = readOnly || busy
  const disabled = locked
  const clearFeedback = () => { setStatus(undefined); clearFailure() }

  return <Modal open title={t('boardScheduleTitle')} closeLabel={t('close')} className={css.dialog ?? ''}
    contentClassName={css.content ?? ''} onClose={() => { if (!busy) onClose() }}>
    <div className={css.body}>
      <select className={css.filter} ref={filterInput} data-modal-autofocus aria-label={t('boardScheduleFilter')}
        value={filter} onChange={(event) => {
          setFilter(stages.find(entry => entry === event.currentTarget.value) ?? 'all')
        }}>
        <option value="all">{t('boardScheduleFilter')}</option>
        {stages.map(entry => <option key={entry} value={entry}>{t(entry)}</option>)}
      </select>
      <div className={css.rules}>
        {shown.length > 0 && <ul className={css.list}>
          {shown.map(rule => <ScheduleRule key={rule.id} rule={rule} disabled={locked} t={t} remove={(button) => {
            setStatus(undefined)
            action(() => commands.removeSchedule(rule.id), () => {
              if (document.activeElement === button || document.activeElement === document.body) {
                filterInput.current?.focus({ preventScroll: true })
              }
              setStatus('boardScheduleRemoved')
            })
          }} />)}
        </ul>}
        {!shown.length && <div className={css.empty}>
          <strong>{t(filter === 'all' ? 'boardScheduleEmpty' : 'boardScheduleStageEmpty')}</strong>
          <p>{t('boardScheduleEmptyHelp')}</p>
        </div>}
      </div>
      <section className={css.editor} aria-labelledby={`${id}-title`}>
        <header className={css.editorHeader}>
          <h3 id={`${id}-title`}>{t('boardScheduleEditor', { stage: t(stage) })}</h3>
          <Button size="sm" className={css.toggle} aria-expanded={expanded} aria-controls={`${id}-form`}
            onClick={() => { setExpanded(current => !current) }}>{t(expanded ? 'boardScheduleCollapse' : 'boardScheduleExpand')}</Button>
        </header>
        <form className={css.form} id={`${id}-form`} hidden={!expanded} onChange={clearFeedback} onSubmit={(event) => {
          event.preventDefault()
          if (disabled) return
          const time = times[kind]
          setStatus(undefined)
          action(() => commands.addSchedule({ stage, action: kind, frequency, time, timeZone,
            ...(frequency === 'once' ? { date } : {}), ...(kind === 'window' ? { endTime } : {}),
          }), () => {
            setFilter(current => current === 'all' ? current : stage)
            setStatus('boardScheduleAdded')
          })
        }}>
          <div className={css.row}>
            <label className={css.field}>{t('boardScheduleStage')}
              <select className={css.stage} value={stage} disabled={locked} onChange={(event) => {
                const next = stages.find(entry => entry === event.currentTarget.value)
                if (next !== undefined) setStage(next)
              }}>
                {stages.map(entry => <option key={entry} value={entry}>{t(entry)}</option>)}
              </select>
            </label>
            <fieldset className={css.field} disabled={disabled}>
              <span>{t('boardScheduleAction')}</span>
              <Segments label={t('boardScheduleAction')} name={`${id}-action`} value={kind} change={setKind}
                options={(['start', 'drain', 'window'] as const).map(value => ({ value, label: t(actionLabels[value]) }))} />
            </fieldset>
          </div>
          <div className={css.row}>
            <fieldset className={css.field} disabled={disabled}>
              <span>{t('boardScheduleTime')}</span>
              <Segments label={t('boardScheduleFrequency')} name={`${id}-frequency`} value={frequency} change={setFrequency}
                options={(['daily', 'once'] as const).map(value => ({ value, label: t(frequencyLabels[value]) }))} />
            </fieldset>
            <div className={css.field}>
              {frequency === 'once' && <input type="date" className={css.date} aria-label={t('boardScheduleDate')}
                value={date} min={today} required disabled={disabled} onChange={(event) => { setDate(event.currentTarget.value) }} />}
              <input type="time" className={css.time} aria-label={t('boardScheduleTime')} aria-describedby={`${id}-zone`}
                step={60} value={times[kind]} required disabled={disabled} onChange={(event) => {
                  const value = event.currentTarget.value
                  setTimes(current => ({ ...current, [kind]: value }))
                }} />
            </div>
          </div>
          <div className={css.row}>
            <label className={css.field}>{t('boardZoneName')}
              <input type="text" value={timeZone} required disabled={disabled} onChange={(event) => { setTimeZone(event.currentTarget.value) }} />
            </label>
            {kind === 'window' && <label className={css.field}>{t('boardWindowEnd')}
              <input type="time" className={css.time} value={endTime} step={60} required disabled={disabled}
                onChange={(event) => { setEndTime(event.currentTarget.value) }} />
              <span className={css.note}>{t('boardWindowHelp')}</span>
            </label>}
          </div>
          <p className={css.note} id={`${id}-zone`}>{t('boardScheduleZone', { zone: timeZone })}</p>
          {kind === 'drain' && <p className={css.note}>{t('boardScheduleDrainHelp')}</p>}
          <div className={css.footer}>
            <Button size="sm" variant="primary" type="submit" disabled={disabled}>{t('boardScheduleAdd')}</Button>
          </div>
        </form>
        {readOnly && <p className={css.notice} role="alert">{t('snapshotFailed')}</p>}
        {failure && <p className={css.notice} role="alert">{failure}</p>}
        {status && <p className={css.note} role="status">{t(status)}</p>}
      </section>
    </div>
  </Modal>
}
