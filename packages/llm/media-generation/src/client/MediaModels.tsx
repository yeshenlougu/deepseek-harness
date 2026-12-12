/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Form controls capture their current editable row and field. */
/** Profile-scoped image and video model cards and settings editor. */
import { useId, useRef, useState } from 'react'
import { Button, Checkbox, Input } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { operationSchema } from '../schema.ts'
import { mediaSettingsEditSchema, type MediaProviderChoice, type MediaSettingsEdit, type MediaSettingsView } from '../settings-schema.ts'
import { mediaSettingsAddress } from './MediaRead.ts'
import type { mediaRequests } from './MediaRequests.ts'
import type { MEDIA_NS } from './MediaLocale.ts'
import css from './MediaView.module.css'

type LocaleProps = PropsLocale<typeof MEDIA_NS>
/** Configuration actions and carrier capability bound by the Client plugin. */
export interface MediaModelsInjected {
  readonly refresh: (address: string) => void
  readonly saveSettings: typeof mediaRequests.saveSettings
  readonly allowEditing: boolean
}

type MediaModelsProps = PropsRuntime<'settings.section'> & LocaleProps & InjectFace<MediaModelsInjected>
const optionKeys = ['sizes', 'formats', 'seconds', 'ratios', 'resolutions'] as const
type ModelOption = typeof optionKeys[number]
type ConnectionDraft = Omit<MediaSettingsEdit['connections'][number], 'downloadOrigins'> & {
  readonly rowId: string
  readonly keyConfigured: boolean
  readonly downloadOrigins: string
}
type ModelDraft = Omit<MediaSettingsEdit['models'][number], ModelOption> & {
  readonly rowId: string
  readonly sizes: string
  readonly formats: string
  readonly seconds: string
  readonly ratios: string
  readonly resolutions: string
}
type Defaults = MediaSettingsEdit['defaults']

function split(text: string, original?: readonly string[]): string[] {
  if (original !== undefined && text === original.join(', ')) return [...original]
  return text.split(',').map(value => value.trim()).filter(Boolean)
}
const saveErrors = {
  MEDIA_BAD_REQUEST: 'models.invalid',
  MEDIA_SETTINGS_INVALID: 'models.invalid',
  MEDIA_SETTINGS_ORIGIN: 'models.invalidOrigin',
  MEDIA_SETTINGS_KEY_REQUIRED: 'models.keyRequired',
  MEDIA_SETTINGS_PROVIDER_CHANGED: 'models.providerChanged',
  MEDIA_SETTINGS_CONNECTION_IN_USE: 'models.connectionInUse',
  MEDIA_SETTINGS_READ_ONLY: 'models.readOnly',
  MEDIA_CONFLICT: 'models.conflict',
} as const

/**
 * Render the media settings for the active profile, including on an empty Workspace list.
 * @param props - Profile resource, save action, and translated copy.
 * @returns the Models page contribution.
 */
export function MediaModels({ useResource, refresh, saveSettings, allowEditing, t }: MediaModelsProps) {
  const heading = useId()
  const [editing, setEditing] = useState<MediaSettingsView>()
  const [saved, setSaved] = useState(false)
  const meta = useResource<'media-settings'>(mediaSettingsAddress)
  const denied = meta.failure?.code === 'media/denied'
  const value = denied ? undefined : meta.value?.data
  const pending = meta.status === 'loading' || (meta.status === 'live' && meta.value?.kind === 'checking')
  const failed = meta.status === 'failed' || meta.status === 'none'
  const reload = () => { refresh(mediaSettingsAddress) }
  return (
    <section className={css.settings} aria-labelledby={heading}>
      <header className={css.settingsHeader}>
        <h3 id={heading} className={css.settingsTitle}>{t('models.title')}</h3>
        <p className={css.hint}>{t('models.intro')}</p>
      </header>
      {failed && <div className={css.actions}>
        <p role="status" className={css.warning}>{t(denied ? 'models.denied' : 'models.unavailable')}</p>
        {meta.status === 'failed' && <Button size="sm" onClick={reload}>{t('models.retry')}</Button>}
      </div>}
      {pending && value === undefined && <p role="status" className={css.hint}>{t('models.loading')}</p>}
      {saved && !editing && !failed && <p role="status" className={css.hint}>{t('models.saved')}</p>}
      {editing ? <SettingsEditor value={editing} t={t} saveSettings={saveSettings} onClose={(committed) => {
        setEditing(undefined)
        setSaved(committed)
        reload()
      }} /> : value && <>
        {value.models.length === 0 && <p className={css.hint}>{t('models.empty')}</p>}
        {value.models.length > 0 && <ul className={css.modelList}>{value.models.map(model => (
          <ModelRow key={model.id} model={model} defaults={value.defaults} t={t} />
        ))}</ul>}
        <div className={css.actions}>
          {value.writable && allowEditing ? <Button size="sm" variant="outline" disabled={pending || failed} onClick={() => { setEditing(value) }}>{t('models.edit')}</Button>
            : <p className={css.hint}>{t('models.readOnly')}</p>}
        </div>
      </>}
    </section>
  )
}

interface ModelRowProps extends LocaleProps {
  readonly model: MediaSettingsView['models'][number]
  readonly defaults: Defaults
}

function ModelRow({ model, defaults, t }: ModelRowProps) {
  const filledOptions = optionKeys.filter(key => model[key].length > 0)
  return (
    <li className={css.model}>
      <div className={css.modelTitle}>{model.id}</div>
      {model.model !== model.id && <p className={css.hint}>{model.model}</p>}
      <ul className={css.operations}>{model.operations.map(operation => (
        <li key={operation} className={css.operation}>
          {defaults[operation] === model.id ? t('models.default', { operation: t(`operation.${operation}`) }) : t(`operation.${operation}`)}
        </li>
      ))}</ul>
      {filledOptions.length > 0 && <dl className={css.options}>{filledOptions.map(key => (
        <div className={css.option} key={key}>
          <dt className={css.optionLabel}>{t(`models.${key}`)}</dt>
          <dd className={css.optionValues}>{model[key].join(', ')}</dd>
        </div>
      ))}</dl>}
    </li>
  )
}

interface SettingsEditorProps extends LocaleProps {
  readonly value: MediaSettingsView
  readonly saveSettings: MediaModelsInjected['saveSettings']
  readonly onClose: (committed: boolean) => void
}

function ProviderModelPicker({ providers, add, t }: LocaleProps & {
  readonly providers: readonly MediaProviderChoice[]
  readonly add: (provider: MediaProviderChoice, model: MediaProviderChoice['models'][number]) => void
}) {
  const [providerId, setProviderId] = useState(providers[0]?.id ?? '')
  const [modelId, setModelId] = useState('')
  const provider = providers.find(item => item.id === providerId)
  const model = provider?.models.find(item => item.id === modelId)
  if (providers.length === 0) return <p className={css.hint}>{t('models.noProviders')}</p>
  return <div className={css.model}>
    <p className={css.hint}>{t('models.importHint')}</p>
    <label className={css.field}>{t('models.chooseProvider')}
      <select className={css.select} value={providerId} onChange={(event) => { setProviderId(event.target.value); setModelId('') }}>
        {providers.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select>
    </label>
    <label className={css.field}>{t('models.chooseModel')}
      <select className={css.select} value={modelId} onChange={(event) => { setModelId(event.target.value) }}>
        <option value="">{t('models.chooseModel')}</option>
        {provider?.models.map(item => <option value={item.id} key={item.id}>{item.name === item.id ? item.id : `${item.name} (${item.id})`}</option>)}
      </select>
    </label>
    <div className={css.actions}>
      <Button size="sm" variant="outline" type="button" disabled={!provider || !model} onClick={() => {
        if (!provider || !model) return
        add(provider, model)
        setModelId('')
      }}>{t('models.importModel')}</Button>
    </div>
  </div>
}

function nextAvailableId(preferred: string, rows: readonly { id: string }[]): string {
  const used = new Set(rows.map(row => row.id))
  let id = preferred
  for (let suffix = 2; used.has(id); suffix++) id = `${preferred}-${suffix}`
  return id
}

function SettingsEditor({ value, saveSettings, onClose, t }: SettingsEditorProps) {
  const [connections, setConnections] = useState<ConnectionDraft[]>(() => value.connections.map(row => ({
    ...row, rowId: `connection:${row.id}`, downloadOrigins: row.downloadOrigins.join(', '),
  })))
  const [models, setModels] = useState<ModelDraft[]>(() => value.models.map(row => ({
    ...row, rowId: `model:${row.id}`, sizes: row.sizes.join(', '), formats: row.formats.join(', '), seconds: row.seconds.join(', '),
    ratios: row.ratios.join(', '), resolutions: row.resolutions.join(', '),
  })))
  // Draft row ids keep a default attached while its editable model id changes.
  const [defaults, setDefaults] = useState<Defaults>(() => Object.fromEntries(Object.entries(value.defaults).map(([operation, id]) => [operation, `model:${id}`])))
  const nextId = useRef(0)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<keyof typeof saveErrors | 'unconfirmed'>()
  const updateConnection = (row: ConnectionDraft, patch: Partial<ConnectionDraft>) => {
    setConnections(current => current.map(item => item.rowId === row.rowId ? { ...item, ...patch } : item))
    if (patch.id !== undefined && patch.id !== row.id && row.id) {
      setModels(current => current.map(item => item.connectionId === row.id ? { ...item, connectionId: patch.id ?? '' } : item))
    }
  }
  const updateModel = (row: ModelDraft, patch: Partial<ModelDraft>) => {
    setModels(current => current.map(item => item.rowId === row.rowId ? { ...item, ...patch } : item))
  }
  function addProviderModel(provider: MediaProviderChoice, model: MediaProviderChoice['models'][number]): void {
    const existing = connections.find(row => row.providerId === provider.id && row.baseUrl === provider.baseUrl)
    const connectionId = existing?.id ?? nextAvailableId(provider.id, connections)
    if (!existing) {
      const rowId = `new:${nextId.current++}`
      setConnections(rows => [...rows, { rowId, id: connectionId, providerId: provider.id, baseUrl: provider.baseUrl,
        downloadOrigins: '', remoteCancellation: false, keyConfigured: true }])
    }
    if (models.some(row => row.connectionId === connectionId && row.model === model.id)) return
    const rowId = `new:${nextId.current++}`
    const id = nextAvailableId(model.id, models)
    setModels(rows => [...rows, { rowId, id, connectionId, model: model.id, operations: [],
      sizes: '', formats: '', seconds: '', ratios: '', resolutions: '' }])
  }
  async function save(): Promise<void> {
    const draft = mediaSettingsEditSchema.safeParse({
      revision: value.revision,
      connections: connections.map(({ rowId, keyConfigured: _keyConfigured, apiKey, ...row }) => {
        const original = value.connections.find(connection => `connection:${connection.id}` === rowId)
        const key = apiKey?.trim()
        return { ...row, downloadOrigins: split(row.downloadOrigins, original?.downloadOrigins), ...(key && { apiKey: key }) }
      }),
      models: models.map(({ rowId, ...row }) => {
        const original = value.models.find(model => `model:${model.id}` === rowId)
        return {
          ...row, sizes: split(row.sizes, original?.sizes), formats: split(row.formats, original?.formats),
          seconds: split(row.seconds, original?.seconds.map(String)).map(Number), ratios: split(row.ratios, original?.ratios),
          resolutions: split(row.resolutions, original?.resolutions),
        }
      }),
      defaults: Object.fromEntries(operationSchema.options.flatMap((operation) => {
        const model = models.find(row => row.rowId === defaults[operation] && row.operations.includes(operation))
        return model ? [[operation, model.id]] : []
      })),
    })
    if (!draft.success) {
      setFailure('MEDIA_SETTINGS_INVALID')
      return
    }
    setBusy(true)
    setFailure(undefined)
    const result = await saveSettings(draft.data)
    if (result.kind === 'success') {
      onClose(true)
      return
    }
    setFailure(result.kind === 'invalid' ? result.code : 'unconfirmed')
    setBusy(false)
  }
  return (
    <form className={css.settings} aria-busy={busy} onSubmit={(event) => { event.preventDefault(); if (!busy) void save() }}>
      <fieldset className={css.fields} disabled={busy}>
        <legend className={css.modelTitle}>{t('models.fromModels')}</legend>
        <ProviderModelPicker providers={value.modelProviders ?? []} add={addProviderModel} t={t} />
      </fieldset>
      <fieldset className={css.fields} disabled={busy}>
        <legend className={css.modelTitle}>{t('models.connections')}</legend>
        {connections.map(row => <div className={css.model} key={row.rowId}>
          <label className={css.field}>{t('models.connectionId')}
            <Input required value={row.id} onChange={(event) => { updateConnection(row, { id: event.target.value }) }} />
          </label>
          <label className={css.field}>{t('models.baseUrl')}
            <Input required type="url" readOnly={row.providerId !== undefined} value={row.baseUrl} onChange={(event) => { updateConnection(row, { baseUrl: event.target.value }) }} />
          </label>
          {row.providerId !== undefined ? <p className={css.hint}>{t('models.linkedKey', { provider: row.providerId })}</p>
            : <label className={css.field}>{t('models.apiKey')}
              <Input type="password" autoComplete="new-password" placeholder={t(row.keyConfigured ? 'models.keyStored' : 'models.keyMissing')}
                value={row.apiKey ?? ''} onChange={(event) => { updateConnection(row, { apiKey: event.target.value }) }} />
            </label>}
          <details className={css.advanced}>
            <summary className={css.summary}>{t('models.connectionOptions')}</summary>
            <label className={css.field}>{t('models.downloadOrigins')}
              <Input value={row.downloadOrigins} onChange={(event) => { updateConnection(row, { downloadOrigins: event.target.value }) }} />
            </label>
            <Checkbox label={t('models.remoteCancellation')} checked={row.remoteCancellation}
              onChange={(checked) => { updateConnection(row, { remoteCancellation: checked }) }} />
          </details>
          <div className={css.actions}>
            <Button size="sm" variant="ghost" type="button" onClick={() => { setConnections(rows => rows.filter(item => item.rowId !== row.rowId)) }}>{t('models.removeConnection')}</Button>
          </div>
        </div>)}
        <div className={css.actions}>
          <Button size="sm" variant="outline" type="button" onClick={() => {
            const rowId = `new:${nextId.current++}`
            setConnections(rows => [...rows, { rowId, id: '', baseUrl: '', downloadOrigins: '', remoteCancellation: false, keyConfigured: false }])
          }}>{t('models.addConnection')}</Button>
        </div>
      </fieldset>
      <fieldset className={css.fields} disabled={busy}>
        <legend className={css.modelTitle}>{t('models.models')}</legend>
        {models.map(row => <div className={css.model} key={row.rowId}>
          <label className={css.field}>{t('models.modelConfigId')}
            <Input required value={row.id} onChange={(event) => { updateModel(row, { id: event.target.value }) }} />
          </label>
          <label className={css.field}>{t('models.providerModel')}
            <Input required value={row.model} onChange={(event) => { updateModel(row, { model: event.target.value }) }} />
          </label>
          <label className={css.field}>{t('models.connection')}
            <select className={css.select} required value={connections.some(connection => connection.id === row.connectionId) ? row.connectionId : ''}
              onChange={(event) => { updateModel(row, { connectionId: event.target.value }) }}>
              <option value="">{t('models.chooseConnection')}</option>
              {connections.filter(connection => connection.id).map(connection => (
                <option key={connection.rowId} value={connection.id}>{connection.id}</option>
              ))}
            </select>
          </label>
          <div className={css.actions}>
            {operationSchema.options.map(operation => (
              <Checkbox key={operation} label={t(`operation.${operation}`)} checked={row.operations.includes(operation)}
                onChange={(checked) => {
                  const operations = checked ? [...row.operations, operation] : row.operations.filter(item => item !== operation)
                  updateModel(row, { operations })
                }} />
            ))}
          </div>
          <details className={css.advanced}>
            <summary className={css.summary}>{t('models.modelOptions')}</summary>
            <p className={css.hint}>{t('models.optionsHint')}</p>
            {optionKeys.map(option => <label key={option} className={css.field}>{t(`models.${option}`)}
              <Input value={row[option]} onChange={(event) => { updateModel(row, { [option]: event.target.value }) }} />
            </label>)}
          </details>
          <div className={css.actions}>
            <Button size="sm" variant="ghost" type="button" onClick={() => { setModels(rows => rows.filter(item => item.rowId !== row.rowId)) }}>{t('models.removeModel')}</Button>
          </div>
        </div>)}
        <div className={css.actions}>
          <Button size="sm" variant="outline" type="button" disabled={!connections.some(row => row.id)} onClick={() => {
            const rowId = `new:${nextId.current++}`
            setModels(rows => [...rows, { rowId, id: '', connectionId: connections.find(row => row.id)?.id ?? '', model: '', operations: [], sizes: '', formats: '', seconds: '', ratios: '', resolutions: '' }])
          }}>{t('models.addModel')}</Button>
        </div>
      </fieldset>
      {models.some(row => row.id && row.operations.length > 0) && <fieldset className={css.fields} disabled={busy}>
        <legend className={css.modelTitle}>{t('models.defaults')}</legend>
        {operationSchema.options.map((operation) => {
          const choices = models.filter(row => row.id && row.operations.includes(operation))
          return choices.length > 0 && <label key={operation} className={css.field}>{t(`operation.${operation}`)}
            <select className={css.select} value={choices.some(row => row.rowId === defaults[operation]) ? defaults[operation] : ''}
              onChange={(event) => { const choice = event.target.value; setDefaults(current => ({ ...current, [operation]: choice })) }}>
              <option value="">{t('models.noDefault')}</option>
              {choices.map(row => <option key={row.rowId} value={row.rowId}>{row.id}</option>)}
            </select>
          </label>
        })}
      </fieldset>}
      {failure && <p role="alert" className={css.warning}>{t(failure === 'unconfirmed' ? 'models.unconfirmed' : saveErrors[failure])}</p>}
      <div className={css.actions}>
        <Button size="sm" variant="primary" disabled={busy || failure === 'MEDIA_CONFLICT' || failure === 'unconfirmed'} type="submit">{t(busy ? 'models.saving' : 'models.save')}</Button>
        <Button size="sm" variant="outline" disabled={busy} type="button" onClick={() => { onClose(false) }}>{t(failure === 'MEDIA_CONFLICT' || failure === 'unconfirmed' ? 'models.retry' : 'models.cancel')}</Button>
      </div>
    </form>
  )
}
