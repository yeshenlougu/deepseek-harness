/** Read-only configured model capabilities in Settings. */
import { useId } from 'react'
import type { UseResource } from '@deepseek-ai/dsh-client-resources/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { mediaModelsAddress } from './MediaRead.ts'
import type { MediaModelsView } from './MediaRequests.ts'
import type { MEDIA_NS } from './MediaLocale.ts'
import css from './MediaView.module.css'

type LocaleProps = PropsLocale<typeof MEDIA_NS>
/** Settings can read configured capabilities, not connection secrets or writes. */
export interface MediaModelsInjected {
  readonly refresh: (address: string) => void
}

type MediaModelsProps = PropsRuntime<'settings.models.footer'> & LocaleProps & InjectFace<MediaModelsInjected>

/**
 * Show the profile's supported media operations and defaults for the active Workspace.
 * @param props - Settings selector hooks and authorized capabilities query.
 * @returns a read-only model section.
 */
export function MediaModels({ useSessions, useWorkspaces, useResource, refresh, t }: MediaModelsProps) {
  const heading = useId()
  const sessionId = useSessions(state => Object.values(state.byId).find(session => (session.retainedBy.mainView ?? 0) > 0)?.id)
  const workspaceId = useWorkspaces(state => sessionId === undefined ? undefined
    : state.items.find(workspace => workspace.sessionIds.includes(sessionId))?.workspaceId)
  return (
    <section className={css.settings} aria-labelledby={heading}>
      <header className={css.settingsHeader}>
        <h3 id={heading} className={css.settingsTitle}>{t('models.title')}</h3>
        <p className={css.hint}>{t('models.readOnly')}</p>
      </header>
      {workspaceId === undefined ? <p className={css.hint}>{t('models.noWorkspace')}</p>
        : <WorkspaceModels workspaceId={workspaceId} useResource={useResource} refresh={refresh} t={t} />}
    </section>
  )
}

const optionKeys = ['sizes', 'formats', 'seconds', 'ratios', 'resolutions'] as const

interface WorkspaceModelsProps extends LocaleProps, MediaModelsInjected {
  readonly useResource: UseResource
  readonly workspaceId: WorkspaceId
}

function WorkspaceModels({ workspaceId, useResource, refresh, t }: WorkspaceModelsProps) {
  const address = mediaModelsAddress(workspaceId)
  const meta = useResource<'media-models'>(address)
  const denied = meta.failure?.code === 'media/denied'
  const value = denied ? undefined : meta.value?.data
  const pending = meta.status === 'loading' || (meta.status === 'live' && meta.value?.kind === 'checking')
  return (
    <>
      {(meta.status === 'failed' || meta.status === 'none') && (
        <div className={css.actions}>
          <p role="status" className={css.hint}>{t(denied ? 'models.denied' : 'models.unavailable')}</p>
          {meta.status === 'failed' && <Button size="sm" onClick={() => { refresh(address) }}>{t('models.retry')}</Button>}
        </div>
      )}
      {pending && <p role="status" className={css.hint}>{t('models.loading')}</p>}
      {value?.models.length === 0 && <p className={css.hint}>{t('models.empty')}</p>}
      {value !== undefined && value.models.length > 0 && (
        <ul className={css.modelList}>{value.models.map(model => (
          <ModelRow key={model.id} model={model} defaults={value.defaults} t={t} />
        ))}</ul>
      )}
    </>
  )
}

interface ModelRowProps extends LocaleProps {
  readonly model: MediaModelsView['models'][number]
  readonly defaults: MediaModelsView['defaults']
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
