/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** Draft image and video requests and submit through the workspace page. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { MediaAssetId, MediaOperation, MediaOptions, MediaRequest } from '@deepseek-ai/dsh-media-generation/types'
import { useId, useState, type ReactNode } from 'react'
import type { CANVAS_NS } from './locale.ts'
import type { CanvasMediaCatalog, CanvasMediaModel } from './requests.ts'
import css from './GenerationForm.module.css'

type LocaleProps = PropsLocale<typeof CANVAS_NS>
type FormProps = LocaleProps & {
  mode: 'image' | 'video'
  catalog: CanvasMediaCatalog | undefined
  sources: readonly { id: MediaAssetId; label: string }[]
  submitting: boolean
  disabled?: boolean | undefined
  loading?: boolean | undefined
  submit: (request: MediaRequest) => void
}

const operations = {
  image: ['image.generate', 'image.edit'],
  video: ['video.generate', 'video.from_image'],
} as const satisfies Record<FormProps['mode'], readonly MediaOperation[]>

const promptKeys = {
  'image.generate': 'formImagePrompt',
  'image.edit': 'formEditPrompt',
  'video.generate': 'formVideoPrompt',
  'video.from_image': 'formAnimatePrompt',
} as const

function supported<T>(values: readonly T[], value: T | undefined): T | undefined {
  return value !== undefined && values.includes(value) ? value : undefined
}

function fieldValue<K extends keyof MediaOptions>(key: K, value: MediaOptions[K]): MediaOptions {
  return value === undefined ? {} : { [key]: value }
}

function validOptions(mode: FormProps['mode'], model: CanvasMediaModel, draft: MediaOptions): MediaOptions {
  return mode === 'image' ? {
    ...fieldValue('size', supported(model.sizes, draft.size)),
    ...fieldValue('format', supported(model.formats, draft.format)),
  } : {
    ...fieldValue('size', supported(model.sizes, draft.size)),
    ...fieldValue('seconds', supported(model.seconds, draft.seconds)),
    ...fieldValue('ratio', supported(model.ratios, draft.ratio)),
    ...fieldValue('resolution', supported(model.resolutions, draft.resolution)),
  }
}

function modelLabel(model: CanvasMediaModel, models: readonly CanvasMediaModel[], t: LocaleProps['t']): string {
  const name = model.name ?? model.model
  const sameName = models.some(other => other !== model && (other.name ?? other.model) === name)
  if (!sameName) return name
  const sameModel = models.some(other => other !== model && (other.name ?? other.model) === name && other.model === model.model)
  return t('formModelIdentity', { name, model: sameModel ? model.id : model.model })
}

function OptionField<T extends number | string>({ label, values, value, setValue, display, t }: LocaleProps & {
  label: string
  values: readonly T[]
  value: NoInfer<T> | undefined
  setValue: (value: T | undefined) => void
  display?: (value: T) => string
}) {
  if (!values.length) return null
  return <label className={css.field}>
    <span>{label}</span>
    <select className={css.control} aria-label={label} value={supported(values, value) ?? ''} onChange={(event) => {
      setValue(values.find(option => String(option) === event.target.value))
    }}>
      <option value="">{t('formProviderDefault')}</option>
      {values.map(option => <option key={option} value={option}>{display ? display(option) : option}</option>)}
    </select>
  </label>
}

/**
 * Keep one draft per mounted generation mode and resolve choices against the latest catalog.
 * @param props - current workspace catalog, image references, and the page's submission action.
 * @returns a form whose enabled fields reflect the selected model's advertised capabilities.
 */
export function GenerationForm({ mode, catalog, sources, submitting, disabled, loading, submit, t }: FormProps): ReactNode {
  const [chosenOperation, chooseOperation] = useState<MediaOperation>()
  const [chosenModel, chooseModel] = useState<string>()
  const [prompt, setPrompt] = useState('')
  const [sourceChoice, setSourceChoice] = useState('')
  const [referenceId, setReferenceId] = useState('')
  const [options, setOptions] = useState<MediaOptions>({})
  const sourceHintId = useId()

  const modeOperations = operations[mode]
  const availableOperations: readonly MediaOperation[] = modeOperations.filter(operation =>
    catalog?.models.some(model => model.operations.includes(operation)))
  const operation = supported(availableOperations, chosenOperation) ?? availableOperations[0] ?? modeOperations[0]
  const models = catalog?.models.filter(model => model.operations.includes(operation)) ?? []
  const model = models.find(entry => entry.id === chosenModel)
    ?? models.find(entry => entry.id === catalog?.defaults[operation]) ?? models[0]
  const needsSource = operation === modeOperations[1]
  const source = sources.find(entry => entry.id === sourceChoice)
  const manualSource = sourceChoice === 'manual' || sources.length === 0
  const manualInput = referenceId.trim()
  const input = needsSource ? manualSource ? manualInput : source?.id : undefined
  const validSource = input !== undefined && (!manualSource || /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(input))
  const ready = !disabled && !submitting && !loading && model !== undefined && prompt.trim().length > 0 && (!needsSource || validSource)
  const hasOptions = model && (mode === 'image'
    ? model.sizes.length || model.formats.length
    : model.sizes.length || model.seconds.length || model.ratios.length || model.resolutions.length)
  const submitLabel = submitting ? t('formSubmitting')
    : mode === 'video' ? t('formGenerateVideo') : needsSource ? t('formEditImage') : t('formGenerateImage')

  function setOption<K extends keyof MediaOptions>(key: K, value: MediaOptions[K]) {
    setOptions(current => ({ ...current, [key]: value }))
  }

  return <form aria-busy={loading || submitting} onSubmit={(event) => {
    event.preventDefault()
    if (!ready) return
    const selectedOptions = validOptions(mode, model, options)
    submit({
      operation, modelConfigId: model.id, prompt,
      ...(input ? { input } : {}),
      ...(Object.keys(selectedOptions).length ? { options: selectedOptions } : {}),
    })
  }}>
    <fieldset className={css.form} disabled={disabled || submitting}>
      <div className={css.setup}>
        <label className={css.field}>
          <span>{t('formOperation')}</span>
          <select className={css.control} value={operation} disabled={!availableOperations.length} onChange={(event) => {
            chooseOperation(modeOperations.find(entry => entry === event.target.value))
            setOptions({})
          }}>
            {modeOperations.map(entry => <option key={entry} value={entry} disabled={!availableOperations.includes(entry)}>
              {t(`node.${entry}`)}
            </option>)}
          </select>
        </label>
        <label className={css.field}>
          <span>{t('formModel')}</span>
          <select className={css.control} value={model?.id ?? ''} disabled={!model} onChange={(event) => {
            chooseModel(event.target.value)
            setOptions({})
          }}>
            {models.map(entry => <option key={entry.id} value={entry.id}>{modelLabel(entry, models, t)}</option>)}
          </select>
        </label>
        {catalog && !model && <p className={css.hint}>{t('formNoModels')}</p>}
      </div>
      {needsSource && <div className={css.setup}>
        {sources.length > 0 && <label className={css.field}>
          <span>{t('formSource')}</span>
          <select className={css.control} value={manualSource ? 'manual' : source?.id ?? ''} onChange={(event) => { setSourceChoice(event.target.value) }}>
            <option value="">{t('formChooseSource')}</option>
            {sources.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
            <option value="manual">{t('formReferenceId')}</option>
          </select>
        </label>}
        {manualSource && <div className={css.field}>
          <label className={css.field}>
            <span>{t('assetId')}</span>
            <input className={css.control} value={referenceId} maxLength={128} spellCheck={false} autoComplete="off"
              aria-invalid={manualInput.length > 0 && !validSource} aria-describedby={sourceHintId}
              onChange={(event) => {
                setSourceChoice('manual')
                setReferenceId(event.target.value)
              }} />
          </label>
          <p id={sourceHintId} className={css.hint}>{t(manualInput && !validSource ? 'formInvalidAssetId' : 'assetHint')}</p>
        </div>}
      </div>}
      <label className={css.field}>
        <span>{t('formPrompt')}</span>
        <textarea className={css.prompt} rows={5} placeholder={t(promptKeys[operation])} value={prompt}
          onChange={(event) => { setPrompt(event.target.value) }} />
      </label>
      {model && !!hasOptions && <div className={css.options}>
        {mode === 'image' ? <>
          <OptionField label={t('formSize')} values={model.sizes} value={options.size} setValue={(value) => { setOption('size', value) }} t={t} />
          <OptionField label={t('formFormat')} values={model.formats} value={options.format} setValue={(value) => { setOption('format', value) }} t={t} />
        </> : <>
          <OptionField label={t('formSize')} values={model.sizes} value={options.size} setValue={(value) => { setOption('size', value) }} t={t} />
          <OptionField label={t('formDuration')} values={model.seconds} value={options.seconds} setValue={(value) => { setOption('seconds', value) }}
            display={seconds => t('formDurationValue', { seconds })} t={t} />
          <OptionField label={t('formAspectRatio')} values={model.ratios} value={options.ratio} setValue={(value) => { setOption('ratio', value) }} t={t} />
          <OptionField label={t('formResolution')} values={model.resolutions} value={options.resolution} setValue={(value) => { setOption('resolution', value) }} t={t} />
        </>}
      </div>}
      {model && !hasOptions && <p className={css.hint}>{t('formDefaultParameters')}</p>}
      <Button type="submit" className={css.submit} variant="primary" disabled={!ready}>{submitLabel}</Button>
    </fieldset>
  </form>
}
