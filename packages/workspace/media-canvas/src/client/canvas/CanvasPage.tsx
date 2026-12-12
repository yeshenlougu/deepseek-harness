/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** Workspace selection, generation modes, and durable graph editing. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { Button, IconLayersOutlineRegular, SegmentedTabs, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { CANVAS_GRAPH_LIMITS, canvasPortsByKind, CanvasPlanError, parseCanvasGraph, type CanvasEdge, type CanvasGraph, type CanvasNode, type CanvasNodeId } from '../../canvas-graph.ts'
import type { CanvasRunId } from '../../canvas-graph.ts'
import type { MediaAssetId } from '@deepseek-ai/dsh-media-generation/types'
import { CanvasStatus, NodeInspector, RunDetails } from './CanvasDetails.tsx'
import { CanvasScene } from './CanvasScene.tsx'
import { GenerationWorkbench, type GenerationMode } from './GenerationWorkbench.tsx'
import { connect, createNode, defaultNodePosition, inspectRun, type Point } from './graphEditor.ts'
import type { CANVAS_NS } from './locale.ts'
import type { canvasRequests, CanvasFailure, RunView } from './requests.ts'
import { canvasAddress } from './resources.ts'
import css from './Canvas.module.css'

type LocaleProps = PropsLocale<typeof CANVAS_NS>
type PageProps = Pick<PropsRuntime<'main'>, 'useWorkspaces' | 'useResource'> & LocaleProps & { requests: typeof canvasRequests }
type EditorProps = Pick<PageProps, 't' | 'requests' | 'useResource'> & {
  workspaceId: WorkspaceId
  initial: CanvasGraph
  protectWorkspace: (blocked: boolean) => void
}
type Proposal = { target: CanvasNodeId | undefined; paid: number; count: number }
type Start = { id: CanvasRunId; revision: number; target: CanvasNodeId | undefined }
type Message = 'denied' | 'conflict' | 'invalidGraph' | 'saveFailed' | 'startUnknown' | 'stopUnknown' | 'invalidEdge' | 'duplicateInput'
const kinds = Object.keys(canvasPortsByKind) as Array<CanvasNode['kind']>

/**
 * Present media generation and keep the graph editor mounted after its first open.
 * @param props - slot hooks, authorized requests, and the locale formatter.
 * @returns the workspace canvas page.
 */
export function CanvasPage({ useWorkspaces, useResource, requests, t }: PageProps): ReactNode {
  const workspaces = useWorkspaces(snapshot => snapshot.items)
  const [chosen, choose] = useState<WorkspaceId>()
  const [protectedDraft, protectWorkspace] = useState(false)
  const [generationWorkspace, protectGeneration] = useState<WorkspaceId>()
  const [mode, setMode] = useState<GenerationMode>('image')
  const [graphOpen, openGraph] = useState(false)
  const [graphVisited, visitGraph] = useState(false)
  const id = useId()
  const workspaceId = workspaces.find(item => item.workspaceId === chosen)?.workspaceId ?? workspaces[0]?.workspaceId
  const tabId = (value: GenerationMode) => `${id}-${value}-tab`
  const panelId = (value: GenerationMode) => `${id}-${value}-panel`
  const graphId = `${id}-graph`
  return <section className={css.page}>
    <header className={css.header}>
      <div className={css.title}><IconLayersOutlineRegular size={20} /><h1>{t('title')}</h1></div>
      {workspaceId && !graphOpen && <SegmentedTabs className={css.modeTabs} value={mode} onChange={setMode} label={t('generationModes')} items={[
        { value: 'image', label: t('pictures'), id: tabId('image'), panelId: panelId('image') },
        { value: 'video', label: t('videos'), id: tabId('video'), panelId: panelId('video') },
      ]} />}
      <div className={css.headerActions}>
        {workspaceId && <label className={css.workspace}>
          {t('workspace')}
          <select value={workspaceId} disabled={protectedDraft || generationWorkspace === workspaceId} onChange={(event) => {
            choose(brandString<WorkspaceId>(event.target.value))
          }}>
            {workspaces.map(workspace => <option key={workspace.workspaceId} value={workspace.workspaceId}>
              {workspace.title || workspace.path}
            </option>)}
          </select>
        </label>}
        {workspaceId && <Button size="sm" variant="outline" aria-expanded={graphOpen} aria-controls={graphId} onClick={() => {
          visitGraph(true)
          openGraph(!graphOpen)
        }}>{t(graphOpen ? 'backToGeneration' : 'openGraph')}</Button>}
      </div>
    </header>
    {workspaceId && <GenerationWorkbench key={workspaceId} workspaceId={workspaceId} mode={mode} visible={!graphOpen}
      scopeId={id} useResource={useResource} requests={requests} protectGeneration={protectGeneration} t={t} />}
    {!workspaceId && <p className={css.center}>{t('noWorkspace')}</p>}
    <div id={graphId} hidden={!graphOpen}>
      {workspaceId && graphVisited && <WorkspaceGraph key={workspaceId} workspaceId={workspaceId} useResource={useResource}
        requests={requests} protectWorkspace={protectWorkspace} t={t} />}
    </div>
  </section>
}

function WorkspaceGraph({ workspaceId, useResource, requests, protectWorkspace, t }: Omit<EditorProps, 'initial'>): ReactNode {
  const graph = useResource<'media-canvas-graph'>(canvasAddress('graph', workspaceId))
  if (graph.value) return <CanvasEditor workspaceId={workspaceId} initial={graph.value}
    useResource={useResource} requests={requests} protectWorkspace={protectWorkspace} t={t} />
  if (graph.status === 'failed') return <p className={css.center} role="alert">{t(graph.failure?.code === 'media-canvas/denied' ? 'denied' : 'loadFailed')}</p>
  return <div className={css.center} role="status" aria-label={t('loading')}><StateDot state="ongoing" size={28} /></div>
}

/**
 * Edit an isolated draft and start only explicitly confirmed, saved work.
 * @param props - saved graph on entry and workspace-scoped read/write actions.
 * @returns graph and run controls, inspectors, and notices.
 */
export function CanvasEditor({ workspaceId, initial, useResource, requests, protectWorkspace, t }: EditorProps): ReactNode {
  const [saved, setSaved] = useState(initial)
  const [draft, setDraft] = useState(initial)
  const [undo, setUndo] = useState<CanvasGraph[]>([])
  const [redo, setRedo] = useState<CanvasGraph[]>([])
  const [selected, select] = useState<CanvasNodeId>()
  const [origin, arm] = useState<CanvasEdge['from']>()
  const [message, setMessage] = useState<Message>()
  const [incomplete, setIncomplete] = useState<readonly CanvasNodeId[]>([])
  const [pending, setPending] = useState(false)
  const [proposal, propose] = useState<Proposal>()
  const [uncertain, setUncertain] = useState<Start>()
  const [candidate, setCandidate] = useState<CanvasGraph>()
  const [selectedRun, selectRun] = useState<CanvasRunId>()
  const [receipt, setReceipt] = useState<RunView>()
  const command = useRef<AbortController | undefined>(undefined)
  const dirty = draft !== saved
  const conflicted = message === 'saveFailed' || message === 'conflict' || candidate !== undefined
  const history = useResource<'media-canvas-history'>(canvasAddress('history', workspaceId))
  const summaries = history.status === 'live' ? history.value ?? [] : []
  const runId = selectedRun ?? summaries[0]?.id
  const tracked = useResource<'media-canvas-run'>(runId ? canvasAddress('run', workspaceId, runId) : '')
  const observed = tracked.value
  const local = receipt?.id === runId ? receipt : undefined
  const runDenied = tracked.status === 'failed' && tracked.failure?.code === 'media-canvas/denied'
  const run = runDenied ? undefined : local && local.state !== 'running' && observed?.state === 'running' ? local : observed ?? local
  const foundStart = uncertain !== undefined && (run?.id === uncertain.id || summaries.some(item => item.id === uncertain.id))
  const unresolvedStart = uncertain !== undefined && !foundStart
  const locked = pending || proposal !== undefined || unresolvedStart
  const active = run?.state === 'running' || run?.state === 'stopping' || summaries.some(item => item.state === 'running' || item.state === 'stopping')
  const node = draft.nodes.find(entry => entry.id === selected)

  useEffect(() => () => { command.current?.abort(); protectWorkspace(false) }, [protectWorkspace])
  useEffect(() => {
    if (!dirty && !unresolvedStart) return
    function block(event: BeforeUnloadEvent) { event.preventDefault() }
    window.addEventListener('beforeunload', block)
    return () => { window.removeEventListener('beforeunload', block) }
  }, [dirty, unresolvedStart])

  function nameOf(entry: CanvasNode): string {
    return t('nodeNumber', { node: t(`node.${entry.kind}`), number: draft.nodes.indexOf(entry) + 1 })
  }

  function clearCheck(): void {
    setIncomplete([])
    if (!conflicted) setMessage(undefined)
  }

  function replace(next: CanvasGraph): void {
    setDraft(next)
    protectWorkspace(next !== saved)
    clearCheck()
  }

  function edit(next: CanvasGraph): void {
    setUndo(items => [...items.slice(-49), draft])
    setRedo([])
    replace(next)
  }

  function restore(next: CanvasGraph): void {
    setSaved(next)
    setDraft(next)
    setCandidate(undefined)
    setUndo([])
    setRedo([])
    setMessage(undefined)
    setIncomplete([])
    arm(undefined)
    protectWorkspace(false)
  }

  function add(kind: CanvasNode['kind'], assetId?: MediaAssetId): void {
    if (draft.nodes.length >= CANVAS_GRAPH_LIMITS.nodes) return
    const next = createNode(kind, defaultNodePosition(draft.nodes.length), assetId)
    edit({ ...draft, nodes: [...draft.nodes, next] })
    select(next.id)
  }

  function update(next: CanvasNode): void {
    edit({ ...draft, nodes: draft.nodes.map(entry => entry.id === next.id ? next : entry) })
  }

  function move(nodeId: CanvasNodeId, position: Point): void {
    const moved = draft.nodes.find(entry => entry.id === nodeId)
    if (moved) update({ ...moved, position })
  }

  function wire(to: CanvasEdge['to']): void {
    if (!origin) return
    const result = connect(draft, { from: origin, to })
    if (result instanceof CanvasPlanError) {
      setMessage(result.issue === 'multiple_inputs' ? 'duplicateInput' : 'invalidEdge')
      return
    }
    edit(result)
    arm(undefined)
    select(to.nodeId)
  }

  function report(failure: CanvasFailure, unknown: Message): void {
    setMessage(failure === 'invalid' ? 'invalidGraph' : failure === 'unavailable' ? unknown : failure)
  }

  async function perform(action: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (command.current) return
    const controller = new AbortController()
    command.current = controller
    setPending(true)
    try { await action(controller.signal) } finally {
      command.current = undefined
      if (!controller.signal.aborted) setPending(false)
    }
  }

  function save(): void {
    try { parseCanvasGraph(draft) } catch (error) {
      if (error instanceof CanvasPlanError) { setMessage('invalidGraph'); return }
      throw error
    }
    void perform(async (signal) => {
      const result = await requests.saveGraph(workspaceId, draft, signal)
      if (signal.aborted) return
      if (result.kind === 'success') restore(result.value)
      else report(result.kind, 'saveFailed')
    })
  }

  function reload(): void {
    void perform(async (signal) => {
      const result = await requests.readGraph(workspaceId, signal)
      if (signal.aborted) return
      if (result.kind === 'success') {
        const sameDraft = JSON.stringify(result.value.nodes) === JSON.stringify(draft.nodes)
          && JSON.stringify(result.value.edges) === JSON.stringify(draft.edges)
        if (!dirty || sameDraft) restore(result.value)
        else if (result.value.revision === saved.revision) setMessage(undefined)
        else setCandidate(result.value)
      } else report(result.kind, 'saveFailed')
    })
  }

  function requestRun(target: CanvasNodeId | undefined): void {
    const checked = inspectRun(saved, target)
    setIncomplete(checked.incomplete)
    if (checked.incomplete.length === 0) propose({ target, paid: checked.paid, count: checked.scope.length })
  }

  function start(attempt: Start): void {
    propose(undefined)
    void perform(async (signal) => {
      const result = await requests.startRun(workspaceId, attempt.revision, attempt.target, attempt.id, signal)
      if (signal.aborted) return
      if (result.kind === 'success') {
        selectRun(result.value.id)
        setReceipt(result.value)
        setUncertain(undefined)
        setMessage(undefined)
      } else {
        setUncertain(result.kind === 'unavailable' ? attempt : undefined)
        if (result.kind === 'unavailable') selectRun(attempt.id)
        report(result.kind, 'startUnknown')
      }
    })
  }

  function stop(id: CanvasRunId): void {
    void perform(async (signal) => {
      const result = await requests.stopRun(workspaceId, id, signal)
      if (signal.aborted) return
      if (result.kind === 'success') { setReceipt(result.value); setMessage(undefined) }
      else report(result.kind, 'stopUnknown')
    })
  }

  const controlsDisabled = locked || conflicted || dirty || active || history.status !== 'live'
  return <>
    <div className={css.commandBar}>
      <div className={css.actions}>
        <Button size="sm" variant="outline" disabled={!dirty || locked || conflicted} onClick={save}>{t('save')}</Button>
        <Button size="sm" disabled={!dirty || locked || conflicted} onClick={() => { restore(saved) }}>{t('discard')}</Button>
        <span className={css.muted}>{dirty ? t('unsaved') : t('revision', { revision: saved.revision })}</span>
      </div>
      <div className={css.actions}>
        <Button size="sm" variant="outline" disabled={controlsDisabled || !node} onClick={() => { requestRun(node?.id) }}>{t('selectedRun')}</Button>
        <Button size="sm" variant="primary" disabled={controlsDisabled || draft.nodes.length === 0} onClick={() => { requestRun(undefined) }}>{t('allRun')}</Button>
        {run?.state === 'running' && <Button size="sm" variant="outline" disabled={pending} onClick={() => { stop(run.id) }}>{t('stop')}</Button>}
      </div>
    </div>
    {proposal && <div className={css.notice} role="group" aria-label={t('confirmRun', { nodes: proposal.count, paid: proposal.paid })}>
      <span>{t('confirmRun', { nodes: proposal.count, paid: proposal.paid })}</span>
      <Button size="sm" variant="primary" onClick={() => {
        start({ revision: saved.revision, target: proposal.target, id: brandString<CanvasRunId>(randomUUID()) })
      }}>{t('start')}</Button>
      <Button size="sm" onClick={() => { propose(undefined) }}>{t('cancel')}</Button>
    </div>}
    {message && !(message === 'startUnknown' && foundStart) && <div className={css.notice} role="alert">
      <span>{t(message)}</span>
      {conflicted && <Button size="sm" disabled={pending} onClick={reload}>{t('reload')}</Button>}
      {unresolvedStart && <Button size="sm" disabled={pending} onClick={() => { start(uncertain) }}>{t('retry')}</Button>}
    </div>}
    {candidate && <div className={css.notice}>
      <span>{t('checkRevision', { revision: candidate.revision })}</span>
      <Button size="sm" disabled={pending} onClick={() => { restore(candidate) }}>{t('replaceDraft')}</Button>
    </div>}
    {incomplete.length > 0 && <div className={css.notice} role="alert">{t('missingInputs', { nodes: draft.nodes.filter(entry => incomplete.includes(entry.id)).map(nameOf).join(', ') })}</div>}
    {origin && <div className={css.notice}><span>{t('connecting')}</span><Button size="sm" onClick={() => { arm(undefined) }}>{t('cancelConnection')}</Button></div>}
    <div className={css.editor} aria-busy={pending}>
      <div className={css.palette}>
        <h2 className={css.heading}>{t('library')}</h2>
        <div className={css.paletteItems}>
          {kinds.map(kind => <Button key={kind} size="sm" variant="outline" disabled={locked || draft.nodes.length >= CANVAS_GRAPH_LIMITS.nodes} onClick={() => { add(kind) }}>{t(`node.${kind}`)}</Button>)}
        </div>
        <div className={css.actions}>
          <Button size="sm" disabled={locked || undo.length === 0} onClick={() => {
            const previous = undo.at(-1)
            if (!previous) return
            setUndo(undo.slice(0, -1)); setRedo([...redo, draft]); arm(undefined); replace(previous)
          }}>{t('undo')}</Button>
          <Button size="sm" disabled={locked || redo.length === 0} onClick={() => {
            const next = redo.at(-1)
            if (!next) return
            setRedo(redo.slice(0, -1)); setUndo([...undo, draft]); arm(undefined); replace(next)
          }}>{t('redo')}</Button>
        </div>
        <p className={css.help}>{t('graphHelp')}</p>
      </div>
      <CanvasScene graph={draft} selected={selected} origin={origin} locked={locked} nameOf={nameOf}
        select={select} arm={arm} wire={wire} move={move} t={t} />
      <aside className={css.inspector}>
        <section className={css.sideSection}>
          <h2 className={css.heading}>{t('inspector')}</h2>
          <NodeInspector graph={draft} node={node} workspaceId={workspaceId} locked={locked} nameOf={nameOf} update={update}
            remove={() => {
              edit({
                ...draft,
                nodes: draft.nodes.filter(entry => entry.id !== selected),
                edges: draft.edges.filter(edge => edge.from.nodeId !== selected && edge.to.nodeId !== selected),
              })
              if (origin?.nodeId === selected) arm(undefined)
              select(undefined)
            }} disconnect={(to) => {
              edit({ ...draft, edges: draft.edges.filter(edge => edge.to.nodeId !== to.nodeId || edge.to.port !== to.port) })
            }} t={t} />
        </section>
        <section className={css.sideSection}>
          <h2 className={css.heading}>{t('runHistory')}</h2>
          {history.status === 'failed' && <p role="alert">{t('historyFailed')}</p>}
          {history.status === 'live' && summaries.length === 0 && <p className={css.muted}>{t('noRuns')}</p>}
          {summaries.length > 0 && <div className={css.history}>
            {summaries.map(summary => <button key={summary.id} className={css.historyRow} type="button" aria-pressed={runId === summary.id} onClick={() => { selectRun(summary.id) }}>
              <span>{t('revision', { revision: summary.revision })}<br /><time dateTime={new Date(summary.createdAt).toISOString()}>{new Date(summary.createdAt).toLocaleString()}</time></span>
              <CanvasStatus state={summary.state} t={t} />
            </button>)}
          </div>}
          {tracked.status === 'failed' && !unresolvedStart && <p role="alert">{t('runFailed')}</p>}
          {run && <RunDetails run={run} workspaceId={workspaceId} locked={locked || draft.nodes.length >= CANVAS_GRAPH_LIMITS.nodes} reuse={(assetId) => { add('image.asset', assetId) }} t={t} />}
          {(run?.state === 'running' || run?.state === 'stopping') && <p className={css.muted}>{t('stopNote')}</p>}
        </section>
      </aside>
    </div>
  </>
}
