/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** Chat tool row and workspace-scoped live media details. */
import type { UseResource } from '@deepseek-ai/dsh-client-resources/client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, DisclosureRow, IconDownloadOutlineRegular, IconSparkleRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { mediaAssetURL, mediaReceiptSchema, type MediaReceipt, type MediaRecovery, type MediaTaskView, type mediaRequests } from './MediaRequests.ts'
import { mediaTaskAddress } from './MediaRead.ts'
import type { MEDIA_NS } from './MediaLocale.ts'
import css from './MediaView.module.css'

/** Media tools with Chat-owned result cards. */
export const mediaTools = ['generate_image', 'generate_video', 'get_media_task'] as const

type LocaleProps = PropsLocale<typeof MEDIA_NS>
/** Chat callbacks and the current carrier's ability to send a same-origin write. */
export interface MediaToolInjected {
  readonly refresh: (address: string) => void
  readonly recoverTask: typeof mediaRequests.recoverTask
  readonly allowRecovery: boolean
}

type MediaToolProps = ToolCallViewProps & LocaleProps & InjectFace<MediaToolInjected>

/**
 * Render a saved tool receipt with live status available in its owning Workspace.
 * @param props - Chat result and Client scope with authorized read callbacks.
 * @returns a tool disclosure and task details, or the ordinary result text for a call without metadata.
 */
export function MediaToolRow(props: MediaToolProps) {
  const { phase, block, t, useWorkspaces, sessionId, toolName, useDisclosure, inspect } = props
  const receipt = useMemo(() => phase === 'result' && !block.isError
    ? mediaReceiptSchema.safeParse(block.meta).data : undefined, [phase, block])
  const workspaceId = useWorkspaces(state => state.items.find(workspace => workspace.sessionIds.includes(sessionId))?.workspaceId)
  const { expanded, toggle } = useDisclosure()
  const title = t(`tool.${mediaTools.find(tool => tool === toolName) ?? 'get_media_task'}`)
  if (receipt !== undefined) {
    // The read and its recovery cannot cross a task or Workspace change.
    return <TaskRow key={JSON.stringify([workspaceId, receipt.taskId])} {...props} title={title}
      workspaceId={workspaceId} receipt={receipt} expanded={expanded} toggle={toggle} />
  }
  const settled = phase === 'result'
  const text = settled ? block.content.filter(item => item.type === 'text').map(item => item.text).join('\n') : ''
  return (
    <DisclosureRow title={title} icon={<IconSparkleRegular size={14} />} open={settled && expanded} expandable={settled}
      rowClassName={css.taskRow} contentLayoutClassName={css.taskHeading}
      onToggle={toggle} running={!settled} expandOnRowClick keepContentWhenOpen
      collapsedContent={<span className={css.taskStatus}>
        {t(!settled ? 'task.working' : block.isError ? 'task.toolFailed' : 'task.noReceipt')}
      </span>}>
      <div className={css.taskBody}>
        {text && <pre className={css.raw}>{text}</pre>}
        {inspect && <Button size="sm" onClick={inspect}>{t('task.inspect')}</Button>}
      </div>
    </DisclosureRow>
  )
}

interface TaskRowProps extends LocaleProps, MediaToolInjected {
  readonly title: string
  readonly useResource: UseResource
  readonly workspaceId: WorkspaceId | undefined
  readonly receipt: MediaReceipt
  readonly expanded: boolean
  readonly toggle: () => void
  readonly inspect?: (() => void) | undefined
}

function TaskRow({
  title, workspaceId, receipt, expanded, toggle, inspect, t, useResource, refresh, recoverTask, allowRecovery,
}: TaskRowProps) {
  const [recovering, setRecovering] = useState(false)
  const [notice, setNotice] = useState<'cannotCancel' | 'actionUnknown'>()
  const recovery = useRef<AbortController | null>(null)
  const address = workspaceId === undefined ? '' : mediaTaskAddress(workspaceId, receipt.taskId)
  const live = useResource<'media-task'>(expanded ? address : '')
  useEffect(() => () => { recovery.current?.abort() }, [])
  const denied = live.failure?.code === 'media/denied'
  const task = (denied ? undefined : live.value?.data) ?? receipt
  const verifiedTask = live.status === 'live' && live.value?.kind === 'ready' && !recovering ? live.value.data : undefined
  const checkStatus = () => { refresh(address) }
  const runRecovery = (action: MediaRecovery) => {
    if (recovery.current !== null || workspaceId === undefined || verifiedTask === undefined) return
    const controller = new AbortController()
    recovery.current = controller
    setRecovering(true)
    setNotice(undefined)
    void recoverTask(action, workspaceId, receipt.taskId, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      recovery.current = null
      setRecovering(false)
      setNotice(result.kind !== 'success' ? 'actionUnknown' : result.value === 'unavailable' ? 'cannotCancel' : undefined)
      checkStatus()
    })
  }
  const status = t(`task.${task.state}`)
  const failure = task.failure
  const action = allowRecovery && verifiedTask?.state === 'queued' ? 'cancel'
    : allowRecovery && verifiedTask?.state === 'failed' && verifiedTask.failure?.action === 'retry_fetch' ? 'retryFetch' : undefined
  return (
    <DisclosureRow title={title} icon={<IconSparkleRegular size={14} />} open={expanded} expandable onToggle={toggle}
      rowClassName={css.taskRow} contentLayoutClassName={css.taskHeading} expandOnRowClick keepContentWhenOpen
      collapsedContent={<span role="status" className={css.taskStatus}>
        {verifiedTask ? status : t('task.saved', { status })}
      </span>}>
      <div className={css.taskBody}>
        {workspaceId === undefined && <p className={css.hint}>{t('task.noWorkspace')}</p>}
        {live.failure !== undefined && <p role="status" className={css.hint}>{t(denied ? 'task.denied' : 'task.unavailable')}</p>}
        {task.state === 'submission_unknown' && <p className={css.warning}>{t('task.unknownBilling')}</p>}
        {failure !== undefined && task.state === 'failed' && (
          <p className={css.warning}>{t('task.failureStage', { stage: t(`task.${failure.stage}`) })} · <code>{failure.code}</code></p>
        )}
        {task.state !== 'submission_unknown' && failure?.action === 'check_provider' && <p className={css.hint}>{t('task.checkProvider')}</p>}
        {failure?.action === 'review_configuration' && <p className={css.hint}>{t('task.reviewConfig')}</p>}
        {notice !== undefined && <p role="status" className={css.warning}>{t(`task.${notice}`)}</p>}
        {verifiedTask !== undefined && workspaceId !== undefined && verifiedTask.assets.length > 0 && (
          <ul className={css.assets}>{verifiedTask.assets.map((asset, index) => (
            <MediaAsset key={asset.id} asset={asset} index={index} workspaceId={workspaceId} t={t} />
          ))}</ul>
        )}
        <div className={css.actions}>
          {workspaceId !== undefined && <Button size="sm" onClick={checkStatus}
            disabled={recovering || live.status === 'loading' || (live.status === 'live' && live.value?.kind === 'checking')}>
            {t('task.refresh')}
          </Button>}
          {action !== undefined && <Button size="sm" variant="outline" disabled={recovering} onClick={() => { runRecovery(action) }}>
            {t(action === 'cancel' ? 'task.cancel' : 'task.retryFetch')}
          </Button>}
          {inspect && <Button size="sm" onClick={inspect}>{t('task.inspect')}</Button>}
        </div>
      </div>
    </DisclosureRow>
  )
}

interface MediaAssetProps extends LocaleProps {
  readonly asset: MediaTaskView['assets'][number]
  readonly index: number
  readonly workspaceId: WorkspaceId
}

function MediaAsset({ asset, index, workspaceId, t }: MediaAssetProps) {
  const [failed, setFailed] = useState(false)
  const number = index + 1
  const label = t('task.asset', { number })
  const src = mediaAssetURL(workspaceId, asset.id)
  const onError = () => { setFailed(true) }
  const image = ['image/png', 'image/jpeg', 'image/webp'].includes(asset.mime)
  return (
    <li className={css.asset}>
      {!failed && image && <img className={css.preview} src={src} alt={label} loading="lazy" onError={onError} />}
      {!failed && asset.mime === 'video/mp4' && <video className={css.preview} src={src} controls playsInline
        preload="metadata" aria-label={label} onError={onError} />}
      {failed && <p className={css.hint}>{t('task.previewFailed')}</p>}
      <a className={css.download} href={mediaAssetURL(workspaceId, asset.id, true)} download aria-label={t('task.downloadLabel', { number })}>
        <IconDownloadOutlineRegular size={14} />{t('task.download')}
      </a>
    </li>
  )
}
