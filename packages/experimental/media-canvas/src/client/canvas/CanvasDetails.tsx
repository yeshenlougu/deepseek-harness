/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** Node editing and authorized media previews. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { Button, StateDot, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { useState, type ReactNode } from 'react'
import { canvasPortsByKind, type CanvasEdge, type CanvasGraph, type CanvasNode } from '../../canvas-graph.ts'
import type { MediaAssetId } from '@deepseek-ai/dsh-media-generation/types'
import type { CANVAS_NS } from './locale.ts'
import { mediaAssetURL, type RunView } from './requests.ts'
import css from './Canvas.module.css'

type LocaleProps = PropsLocale<typeof CANVAS_NS>
type NodeRun = RunView['nodes'][number]
type Status = RunView['state'] | NodeRun['state'] | NonNullable<NodeRun['mediaState']>

function tone(state: Status): StateDotState {
  if (state === 'succeeded') return 'done'
  if (state === 'running' || state === 'stopping' || state === 'submitting' || state === 'remote_running' || state === 'fetching' || state === 'cancelling') return 'ongoing'
  if (state === 'failed') return 'error'
  if (state === 'submission_unknown' || state === 'blocked') return 'warning'
  return 'idle'
}

/**
 * Display a textual state alongside its status icon.
 * @param props - run or node state and localized labels.
 * @returns the state indicator.
 */
export function CanvasStatus({ state, t }: LocaleProps & { state: Status }): ReactNode {
  return <span className={css.status}><StateDot state={tone(state)} />{t(`state.${state}`)}</span>
}

/**
 * Play or download a workspace-owned artifact, and report inline preview failures.
 * @param props - authorized artifact identity, localized labels, and optional graph reuse.
 * @returns the selected artifact preview and download link.
 */
export function MediaPreview({ workspaceId, assetId, kind, label, reuse, t }: LocaleProps & {
  workspaceId: WorkspaceId
  assetId: MediaAssetId
  kind: 'image' | 'video'
  label: string
  reuse?: (() => void) | undefined
}) {
  const [failed, setFailed] = useState(false)
  const src = mediaAssetURL(workspaceId, assetId)
  return <div className={css.preview}>
    {failed ? <p role="alert">{t('previewFailed')}</p> : kind === 'image'
      ? <img src={src} alt={label} loading="lazy" onError={() => { setFailed(true) }} />
      : <video src={src} aria-label={label} controls playsInline preload="metadata" onError={() => { setFailed(true) }} />}
    <div className={css.actions}>
      <a className={css.download} href={mediaAssetURL(workspaceId, assetId, true)} download>{t('download')}</a>
      {reuse && <Button size="sm" variant="outline" onClick={reuse}>{t('reuse')}</Button>}
    </div>
  </div>
}

/**
 * Inspect and edit a selected draft node, including its incoming connections.
 * @param props - current draft, editor actions, and scoped preview identity.
 * @returns node details or a selection prompt.
 */
export function NodeInspector({ graph, node, workspaceId, locked, nameOf, update, remove, disconnect, t }: LocaleProps & {
  graph: CanvasGraph
  node: CanvasNode | undefined
  workspaceId: WorkspaceId
  locked: boolean
  nameOf: (node: CanvasNode) => string
  update: (node: CanvasNode) => void
  remove: () => void
  disconnect: (to: CanvasEdge['to']) => void
}): ReactNode {
  if (!node) return <p className={css.muted}>{t('noSelection')}</p>
  const inbound = graph.edges.filter(edge => edge.to.nodeId === node.id)
  return <>
    <h3 className={css.subheading}>{nameOf(node)}</h3>
    {node.kind === 'prompt' && <label className={css.field}>
      {t('prompt')}
      <textarea value={node.text} rows={4} disabled={locked} onChange={(event) => { update({ ...node, text: event.target.value }) }} />
    </label>}
    {node.kind === 'image.asset' && <>
      <label className={css.field}>
        {t('assetId')}
        <input value={node.assetId} disabled={locked} maxLength={128} onChange={(event) => {
          update({ ...node, assetId: brandString<MediaAssetId>(event.target.value.trim()) })
        }} />
        <span className={css.muted}>{t('assetHint')}</span>
      </label>
      {/^[0-9a-f-]{36}$/i.test(node.assetId) && <MediaPreview key={node.assetId} workspaceId={workspaceId} assetId={node.assetId} kind="image" label={nameOf(node)} t={t} />}
    </>}
    {'modelConfigId' in node || (node.kind !== 'prompt' && node.kind !== 'image.asset' && node.kind !== 'preview') ? <label className={css.field}>
      {t('modelId')}
      <input value={node.modelConfigId ?? ''} disabled={locked} onChange={(event) => { update({ ...node, modelConfigId: event.target.value || undefined }) }} />
      <span className={css.muted}>{t('modelHint')}</span>
    </label> : null}
    {inbound.map(({ from, to }) => {
      const source = graph.nodes.find(candidate => candidate.id === from.nodeId)
      return source && <div key={to.port} className={css.connection}>
        <span>{t('connection', { from: nameOf(source), port: t(`port.${to.port}`) })}</span>
        <Button size="sm" variant="outline" disabled={locked} onClick={() => { disconnect(to) }}>{t('disconnect')}</Button>
      </div>
    })}
    <Button size="sm" variant="outline" disabled={locked} onClick={remove}>{t('remove')}</Button>
  </>
}

function mediaKind(graph: CanvasGraph, node: CanvasNode): 'image' | 'video' | undefined {
  const type = node.kind === 'preview' ? graph.edges.find(edge => edge.to.nodeId === node.id)?.from.port : canvasPortsByKind[node.kind].output
  return type === 'image' || type === 'video' ? type : undefined
}

/**
 * Display a run snapshot and previews, including results of nodes removed from the current draft.
 * @param props - authorized run, workspace, and image reuse action.
 * @returns execution states and persisted output links.
 */
export function RunDetails({ run, workspaceId, reuse, locked, t }: LocaleProps & {
  run: RunView
  workspaceId: WorkspaceId
  reuse: (assetId: MediaAssetId) => void
  locked: boolean
}): ReactNode {
  const byId = new Map(run.graph.nodes.map(node => [node.id, node]))
  return <>
    <div className={css.runStatus} role="status"><CanvasStatus state={run.state} t={t} /></div>
    <p className={css.muted}>{t('snapshot', { revision: run.revision })}</p>
    <ul className={css.runNodes}>
      {run.nodes.map((record) => {
        const node = byId.get(record.nodeId)
        if (!node) return null
        const name = t('nodeNumber', { node: t(`node.${node.kind}`), number: run.graph.nodes.indexOf(node) + 1 })
        const kind = mediaKind(run.graph, node)
        const assetId = record.assetId
        const state = record.state === 'running' ? record.mediaState ?? record.state : record.state
        const uncertain = record.mediaState === 'submission_unknown' || record.cancellation === 'submission_unconfirmed' || record.failure?.action === 'check_provider'
        return <li key={node.id} className={css.runNode}>
          <div className={css.runNodeHeader}><strong>{name}</strong><CanvasStatus state={state} t={t} /></div>
          {uncertain && <p className={css.warning}>{t('billingUnknown')}</p>}
          {record.failure && <p className={css.muted}>{t('failureCode', { code: record.failure.code })}</p>}
          {kind && assetId && <MediaPreview key={assetId} workspaceId={workspaceId} kind={kind} assetId={assetId}
            label={t('outputLabel', { node: name })} reuse={kind === 'image' && !locked ? () => { reuse(assetId) } : undefined} t={t} />}
        </li>
      })}
    </ul>
  </>
}
