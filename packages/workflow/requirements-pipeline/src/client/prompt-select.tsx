/** Prompt selection for stage bindings and execution roles. */
import type { Binding, Template } from '../types.ts'
import type { Key } from './locale.ts'
import type { T } from './view.ts'
import { SelectField } from './select-field.tsx'

const starterNames = new Map<string, Key>([
  ['technical-analysis', 'roleAnalysisName'], ['design-chat', 'roleDesignChatName'], ['design-finalize', 'roleDesignFinalizeName'],
  ['development', 'roleDevelopmentName'], ['rework', 'roleReworkName'], ['audit', 'roleAuditName'],
  ['acceptance-chat', 'roleAcceptanceChatName'], ['acceptance-finalize', 'roleAcceptanceFinalizeName'],
])

/** Localize factory prompts while retaining owner-provided IDs.
 * @param t - Pipeline translator.
 * @param id - Template ID.
 * @returns Prompt name for the role catalog and selectors.
 */
export function templateName(t: T, id: string): string {
  const key = starterNames.get(id)
  return key ? t(key) : id
}

/** List one bindable version per prompt.
 * @param templates - Profile templates in catalog order.
 * @returns Latest saved versions, excluding empty histories.
 */
export function latestBindings(templates: Template[]): Binding[] {
  return templates.flatMap(({ id, versions }) => {
    const latest = versions.at(-1)
    return latest ? [{ template: id, version: latest.version }] : []
  })
}

/** Select a current prompt while leaving an existing older pin intact until changed.
 * @param props - Saved or draft binding, current versions and localized field label.
 * @returns A keyboard-accessible menu of prompt names and versions.
 */
export function PromptSelect({ label, value, options, change, disabled, t }: {
  label: string
  value: Binding
  options: Binding[]
  change: (binding: Binding) => void
  disabled: boolean
  t: T
}) {
  const selected = options.find(entry => entry.template === value.template && entry.version === value.version)
  const items = options.map(option => ({
    id: option.template, value: option,
    label: t('templateVersion', { template: templateName(t, option.template), version: option.version }),
  }))
  return <SelectField t={t} label={label} items={items} selectedId={selected?.template} disabled={disabled} change={change}
    placeholder={t('rolePinnedPrompt', { template: templateName(t, value.template) })} />
}
