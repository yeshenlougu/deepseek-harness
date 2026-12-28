/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** Pane-scoped workflow preview, graph editor, and local routing simulation. */
import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent, SubmitEvent } from 'react'
import { Button, Checkbox, IconPlusOutlineRegular, Input, Switch, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { automaticMilestones } from '../milestones.ts'
import { defaultWorkflowDocumentName } from '../workflow-documents.ts'
import type { ActiveStage, WorkflowDiagram, WorkflowDiagramNode, WorkflowDiagramRoute } from '../types.ts'
import { isWorkflowDocumentName, nodeAutomationEnabled, validateWorkflowDiagram, workflowDiagramLimits } from '../workflow-diagram.ts'
import type { WorkflowDiagramIssue } from '../workflow-diagram.ts'
import type { Key } from './locale.ts'
import { stages, usePipelineAction } from './view.ts'
import type { Commands, T } from './view.ts'
import css from './settings-workflow.module.css'

const nodeWidth = 152
const nodeHeight = 90
const outcomeLabels = { pass: 'workflowPass', return: 'workflowReturn' } as const
const outcomes = ['pass', 'return'] as const
const issueLabels = {
  nodes: 'workflowIssueNodes', routes: 'workflowIssueRoutes', nodeId: 'workflowIssueNodeId',
  nodeName: 'workflowIssueNodeName', documentName: 'workflowIssueDocumentName', roleStages: 'workflowIssueRoleStages', position: 'workflowIssuePosition',
  endpoints: 'workflowIssueEndpoints', route: 'workflowIssueRoute', duplicateRoute: 'workflowIssueDuplicateRoute',
  passCycle: 'workflowIssuePassCycle', missingPass: 'workflowIssueMissingPass',
} as const satisfies Record<WorkflowDiagramIssue['reason'], Key>
const roleStages = stages.filter((stage): stage is ActiveStage => stage !== 'done')

type Outcome = WorkflowDiagramRoute['outcome']
type Wire = { source: string; outcome: Outcome; pointer: number; x: number; y: number }
type Camera = { x: number; y: number; width: number; height: number }
type Gesture = {
  pointer: number
  clientX: number
  clientY: number
  scale: number
  camera: Camera
  node: WorkflowDiagramNode | undefined
  moved: boolean
}
type Panel = { kind: 'overview' } | { kind: 'node'; id: string } | { kind: 'create' } | { kind: 'simulation' }
type TraceStep = { node: string; outcome?: Outcome }
type WorkflowProps = {
  diagram: WorkflowDiagram
  t: T
  readOnly: boolean
  save: Commands['setWorkflowDiagram']
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  active?: boolean
}

function fit(nodes: WorkflowDiagramNode[]): Camera {
  const left = Math.min(...nodes.map(node => node.x))
  const top = Math.min(...nodes.map(node => node.y))
  const right = Math.max(...nodes.map(node => node.x)) + nodeWidth
  const bottom = Math.max(...nodes.map(node => node.y)) + nodeHeight
  return { x: left - 36, y: top - 48, width: right - left + 72, height: bottom - top + 112 }
}

function center(camera: Camera, node: WorkflowDiagramNode): Camera {
  return { ...camera, x: node.x + (nodeWidth - camera.width) / 2, y: node.y + (nodeHeight - camera.height) / 2 }
}

function clampCoordinate(value: number): number {
  return Math.max(-workflowDiagramLimits.maxCoordinate, Math.min(workflowDiagramLimits.maxCoordinate, Math.round(value)))
}

function starterName(node: WorkflowDiagramNode, t: T): string {
  const stage = stages.find(candidate => candidate === node.id)
  return stage ? t(stage) : t('workflowUnnamed')
}

function routeKey(route: WorkflowDiagramRoute): string {
  return `${route.source}:${route.outcome}`
}

function targetFor(graph: WorkflowDiagram, source: string, outcome: Outcome): string {
  return graph.routes.find(route => route.source === source && route.outcome === outcome)?.target ?? ''
}

function outputPoint(node: WorkflowDiagramNode, outcome: Outcome) {
  if (outcome === 'return') return { x: node.x + nodeWidth * 0.72, y: node.y + nodeHeight }
  if (node.id === 'rework') return { x: node.x + nodeWidth * 0.36, y: node.y }
  return { x: node.x + nodeWidth, y: node.y + nodeHeight / 2 }
}

function routeGeometry(source: WorkflowDiagramNode, target: WorkflowDiagramNode, outcome: Outcome) {
  const dx = target.x - source.x
  const dy = target.y - source.y
  if (outcome === 'return') {
    const fromX = source.x + nodeWidth * 0.72
    const fromY = source.y + nodeHeight
    const toX = target.x + nodeWidth * (dx > 0 ? 0.55 : 0.65)
    const toY = dy >= nodeHeight + 32 ? target.y : target.y + nodeHeight
    const bend = fromY < toY && dy >= nodeHeight + 32 ? (fromY + toY) / 2 : Math.max(fromY, toY) + 56
    return { path: `M ${fromX} ${fromY} C ${fromX} ${bend}, ${toX} ${bend}, ${toX} ${toY}`, x: (fromX + toX) / 2, y: (fromY + toY + 6 * bend) / 8 }
  }
  if (Math.abs(dx) >= nodeWidth + 18) {
    const fromX = source.x + (dx > 0 ? nodeWidth : 0)
    const toX = target.x + (dx > 0 ? 0 : nodeWidth)
    const fromY = source.y + nodeHeight / 2
    const toY = target.y + nodeHeight / 2
    const mid = (fromX + toX) / 2
    return { path: `M ${fromX} ${fromY} C ${mid} ${fromY}, ${mid} ${toY}, ${toX} ${toY}`, x: mid, y: (fromY + toY) / 2 }
  }
  const fromX = source.x + nodeWidth * 0.36
  const toX = target.x + nodeWidth * 0.36
  const fromY = source.y + (dy > 0 ? nodeHeight : 0)
  const toY = target.y + (dy > 0 ? 0 : nodeHeight)
  const mid = (fromY + toY) / 2
  return { path: `M ${fromX} ${fromY} C ${fromX} ${mid}, ${toX} ${mid}, ${toX} ${toY}`, x: (fromX + toX) / 2, y: mid }
}

function arrowDelta(key: string): [number, number] | undefined {
  if (key === 'ArrowLeft') return [-1, 0]
  if (key === 'ArrowRight') return [1, 0]
  if (key === 'ArrowUp') return [0, -1]
  if (key === 'ArrowDown') return [0, 1]
}

function NodeOptions({ nodes, name, except, t }: {
  nodes: WorkflowDiagramNode[]
  name: (node: WorkflowDiagramNode) => string
  except?: string
  t: T
}) {
  const counts = new Map<string, number>()
  for (const node of nodes) counts.set(name(node), (counts.get(name(node)) ?? 0) + 1)
  return nodes.filter(node => node.id !== except).map(node => <option value={node.id} key={node.id}>
    {counts.get(name(node)) === 1 ? name(node) : t('workflowNodeOption', { name: name(node), id: node.id })}
  </option>)
}

/** Render the Settings workflow without changing production scheduling routes.
 * @param props - Committed diagram, locale, Remote save, and pane expansion controls.
 * @returns A preview, expanded viewer, or editor with a draft retained across mode changes.
 */
export function SettingsWorkflow({ diagram, t, readOnly, save, expanded, onExpandedChange, active = true }: WorkflowProps) {
  const titleId = useId()
  const nodeDescription = useId()
  const canvasDescription = useId()
  const inspectorId = useId()
  const modeAction = useRef<HTMLButtonElement>(null)
  const inspectorTitle = useRef<HTMLHeadingElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const focusMode = useRef(false)
  const focusInspector = useRef(false)
  const gesture = useRef<Gesture | null>(null)
  const [edit, setEdit] = useState(false)
  const [draft, setDraft] = useState<WorkflowDiagram>()
  const [acknowledged, setAcknowledged] = useState<{ previous: string; value: WorkflowDiagram }>()
  const [panel, setPanel] = useState<Panel>({ kind: 'overview' })
  const [steps, setSteps] = useState<TraceStep[]>([])
  const [camera, setCamera] = useState<Camera>()
  const [wire, setWire] = useState<Wire>()
  const [issue, setIssue] = useState<WorkflowDiagramIssue>()
  const [notice, setNotice] = useState<'workflowSaved' | 'workflowResetDone'>()
  const { action, busy, failure, clearFailure } = usePipelineAction(t)
  const showing = active && expanded
  const editing = showing && edit
  const simulating = showing && panel.kind === 'simulation'
  const disabled = readOnly || busy
  const fromServer = JSON.stringify(diagram)
  const committed = acknowledged?.previous === fromServer ? acknowledged.value : diagram
  const viewing = editing && draft ? draft : committed
  const { nodes, routes, start, end } = viewing
  const selectedNode = editing && panel.kind === 'node' ? nodes.find(node => node.id === panel.id) : undefined
  const defaultDocumentName = selectedNode === undefined ? '' : defaultWorkflowDocumentName(selectedNode)
  const currentStep = simulating ? steps.at(-1) : undefined
  const currentNode = currentStep && nodes.find(node => node.id === currentStep.node)
  const graphCamera = showing && camera ? camera : fit(nodes)
  const nameOf = (node: WorkflowDiagramNode) => (viewing === draft ? node.name.trim() : node.name || starterName(node, t)) || t('workflowUnnamed')
  const stageOf = (node: WorkflowDiagramNode) => {
    if (node.id === start) return 'workflowStart'
    if (node.id === end) return 'workflowEnd'
    return node.id === 'rework' || routes.some(route => route.target === node.id && route.outcome === 'return') ? 'workflowRework' : 'workflowMilestone'
  }

  useEffect(() => {
    if (!active || !focusMode.current) return
    focusMode.current = false
    modeAction.current?.focus({ preventScroll: true })
  }, [active, editing, showing])

  useEffect(() => {
    if (!focusInspector.current) return
    focusInspector.current = false
    inspectorTitle.current?.focus()
  }, [panel])

  function showPanel(next: Panel, focus = false) {
    focusInspector.current = focus
    setPanel(next)
  }

  function switchMode(next: 'preview' | 'view' | 'edit') {
    focusMode.current = true
    gesture.current = null
    setWire(undefined)
    setEdit(next === 'edit')
    setPanel({ kind: 'overview' })
    setCamera(undefined)
    onExpandedChange(next !== 'preview')
  }

  function update(transform: (value: WorkflowDiagram) => WorkflowDiagram) {
    setDraft(previous => transform(previous ?? {
      ...committed, nodes: committed.nodes.map(node => ({ ...node, name: node.name || starterName(node, t) })),
    }))
    setIssue(undefined)
    setNotice(undefined)
    clearFailure()
  }

  function updateNode(id: string, changes: Partial<WorkflowDiagramNode>) {
    update(previous => ({ ...previous, nodes: previous.nodes.map(node => node.id === id ? { ...node, ...changes } : node) }))
  }

  function setDestination(source: string, outcome: Outcome, target: string) {
    update(previous => ({ ...previous, routes: [
      ...previous.routes.filter(route => route.source !== source || route.outcome !== outcome),
      ...(target ? [{ source, target, outcome }] : []),
    ] }))
  }

  function beginWire(event: PointerEvent<SVGCircleElement>, node: WorkflowDiagramNode, outcome: Outcome) {
    if (!canEditNodes || event.button !== 0 || !event.isPrimary || wire || gesture.current) return
    const svg = svgRef.current
    if (!svg) return
    event.preventDefault()
    event.stopPropagation()
    svg.setPointerCapture(event.pointerId)
    setCamera(graphCamera)
    setWire({ source: node.id, outcome, pointer: event.pointerId, ...outputPoint(node, outcome) })
  }

  function finishWire(event: PointerEvent<SVGSVGElement>) {
    if (wire?.pointer !== event.pointerId) return
    setWire(undefined)
    if (!canEditNodes || event.type !== 'pointerup') return
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-workflow-node]')
    const targetId = target?.getAttribute('data-workflow-node')
    if (!target || !svgRef.current?.contains(target) || !targetId || targetId === wire.source) return
    if (!nodes.some(node => node.id === targetId)) return
    setDestination(wire.source, wire.outcome, targetId)
    showPanel({ kind: 'node', id: wire.source })
  }

  function moveNode(node: WorkflowDiagramNode, x: number, y: number) {
    const next = { x: clampCoordinate(x), y: clampCoordinate(y) }
    if (next.x !== node.x || next.y !== node.y) updateNode(node.id, next)
  }

  function beginGesture(event: PointerEvent, node?: WorkflowDiagramNode) {
    if (!showing || event.button !== 0 || !event.isPrimary || gesture.current) return
    const svg = svgRef.current
    if (!svg) return
    const rect = svg.getBoundingClientRect()
    const scale = Math.min(rect.width / graphCamera.width, rect.height / graphCamera.height)
    if (scale <= 0) return
    svg.setPointerCapture(event.pointerId)
    gesture.current = {
      pointer: event.pointerId, clientX: event.clientX, clientY: event.clientY, scale, camera: graphCamera, node, moved: false,
    }
    if (node) showPanel({ kind: 'node', id: node.id })
  }

  function drag(event: PointerEvent<SVGSVGElement>) {
    if (wire?.pointer === event.pointerId) {
      const transform = event.currentTarget.getScreenCTM()
      if (transform) {
        const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse())
        setWire({ ...wire, x: point.x, y: point.y })
      }
      return
    }
    const running = gesture.current
    if (running?.pointer !== event.pointerId) return
    const dx = event.clientX - running.clientX
    const dy = event.clientY - running.clientY
    if (!running.moved && Math.hypot(dx, dy) < 4) return
    running.moved = true
    if (!running.node) setCamera({ ...running.camera, x: running.camera.x - dx / running.scale, y: running.camera.y - dy / running.scale })
    else if (!disabled) {
      const current = nodes.find(node => node.id === running.node?.id)
      if (!current) return
      setCamera(running.camera)
      moveNode(current, running.node.x + dx / running.scale, running.node.y + dy / running.scale)
    }
  }

  function zoom(factor: number) {
    const base = fit(nodes)
    const width = Math.min(base.width * 4, Math.max(Math.min(base.width / 2, 220), graphCamera.width * factor))
    const ratio = width / graphCamera.width
    const height = graphCamera.height * ratio
    setCamera({ x: graphCamera.x + (graphCamera.width - width) / 2, y: graphCamera.y + (graphCamera.height - height) / 2, width, height })
  }

  function focusNode(node: WorkflowDiagramNode) {
    const cropped = graphCamera.width > nodeWidth * 3 && fit([node])
    setCamera(center(cropped || graphCamera, node))
  }

  function onNodeKey(event: KeyboardEvent, node: WorkflowDiagramNode) {
    const delta = arrowDelta(event.key)
    if (!delta || disabled) return
    event.preventDefault()
    event.stopPropagation()
    const step = event.shiftKey ? 40 : 10
    setCamera(graphCamera)
    moveNode(node, node.x + delta[0] * step, node.y + delta[1] * step)
    if (selectedNode?.id !== node.id) showPanel({ kind: 'node', id: node.id })
  }

  function createNode(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editing || disabled || nodes.length >= workflowDiagramLimits.maxNodes) return
    const fields = new FormData(event.currentTarget)
    const nameValue = fields.get('name')
    const idValue = fields.get('id')
    const name = typeof nameValue === 'string' ? nameValue.trim() : ''
    const id = typeof idValue === 'string' ? idValue.trim() : ''
    if (!name || !/^[\w-]+$/u.test(id) || nodes.some(node => node.id === id)) {
      const field = name ? 'id' : 'name'
      setIssue({ reason: name ? 'nodeId' : 'nodeName' })
      const input = event.currentTarget.elements.namedItem(field)
      if (input instanceof HTMLInputElement) input.focus()
      return
    }
    const right = Math.max(...nodes.map(node => node.x))
    const node: WorkflowDiagramNode = { id, name, roleStages: [], x: clampCoordinate(right + nodeWidth + 51), y: nodes[0]?.y ?? 0 }
    update(previous => ({ ...previous, nodes: [...previous.nodes, node] }))
    focusNode(node)
    showPanel({ kind: 'node', id }, true)
  }

  function persist() {
    if (!draft || disabled) return
    const next = { ...draft, nodes: draft.nodes.map(({ name, documentName, ...node }) => ({
      ...node, name: name.trim(), ...(documentName ? { documentName } : {}),
    })) }
    const problem = validateWorkflowDiagram(next)
    setIssue(problem)
    if (problem) {
      const node = next.nodes.find(candidate => candidate.id === problem.nodeId)
      showPanel(node ? { kind: 'node', id: node.id } : { kind: 'overview' }, true)
      if (node) focusNode(node)
      return
    }
    action(() => save(next), () => {
      setAcknowledged({ previous: fromServer, value: next })
      setDraft(undefined)
      setNotice('workflowSaved')
    })
  }

  function reset() {
    setDraft(undefined)
    setCamera(undefined)
    setIssue(undefined)
    clearFailure()
    setNotice('workflowResetDone')
    showPanel({ kind: 'overview' }, true)
  }

  function startSimulation() {
    const node = nodes.find(candidate => candidate.id === start)
    if (!node) return
    setSteps([{ node: start }])
    setCamera(graphCamera)
    showPanel({ kind: 'simulation' }, true)
  }

  function takeStep(outcome: Outcome) {
    if (!currentStep || currentStep.node === end) return
    const target = targetFor(viewing, currentStep.node, outcome)
    const node = nodes.find(candidate => candidate.id === target)
    if (!node) return
    setSteps(previous => [...previous, { node: node.id, outcome }])
    setCamera(center(graphCamera, node))
  }

  let panelTitle = selectedNode ? nameOf(selectedNode) : t('workflowOverview')
  if (panel.kind === 'create') panelTitle = t('workflowAdd')
  if (simulating) panelTitle = t('workflowSimulate')
  const inspector = editing || simulating
  const canEditNodes = editing && !simulating && !disabled
  const endGesture = (event: PointerEvent<SVGSVGElement>) => {
    finishWire(event)
    if (gesture.current?.pointer === event.pointerId) gesture.current = null
  }
  const wireSource = wire && nodes.find(node => node.id === wire.source)
  const wireStart = wire && wireSource ? outputPoint(wireSource, wire.outcome) : undefined

  return <section className={css.workspace} data-expanded={showing} aria-labelledby={titleId} aria-busy={busy} onKeyDown={(event) => {
    if (showing && event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
      event.preventDefault()
      event.stopPropagation()
      if (simulating) {
        showPanel({ kind: 'overview' })
        modeAction.current?.focus()
      } else switchMode(editing ? 'view' : 'preview')
    }
  }}>
    <header className={css.toolbar}>
      <div className={css.heading}>
        <h3 id={titleId}>{t('workflowTitle')}</h3>
        {!showing && <p>{t('workflowCount', { nodes: nodes.length, routes: routes.length })}</p>}
      </div>
      <div className={css.actions}>
        {!showing && <Button ref={modeAction} variant="outline" aria-expanded={false} onClick={() => { switchMode('view') }}>{t('workflowExpand')}</Button>}
        {showing && <>
          {editing && <Button variant="outline" icon={<IconPlusOutlineRegular size={14} />} disabled={disabled || simulating || nodes.length >= workflowDiagramLimits.maxNodes} onClick={() => {
            setIssue(undefined)
            showPanel({ kind: 'create' }, true)
          }}>{t('workflowAdd')}</Button>}
          <Button variant="outline" onClick={() => { if (simulating) showPanel({ kind: 'overview' }, editing); else startSimulation() }}>{t(simulating ? 'workflowStopSimulation' : 'workflowSimulate')}</Button>
          {editing && <Button variant="primary" disabled={!draft || disabled || simulating} onClick={persist}>{t(busy ? 'workflowSaving' : 'workflowSave')}</Button>}
          <Button ref={modeAction} variant={editing || readOnly ? 'outline' : 'primary'} aria-disabled={!editing && (readOnly || busy || simulating)} onClick={() => {
            if (editing) switchMode('view')
            else if (!disabled && !simulating) switchMode('edit')
          }}>{t(editing ? 'workflowFinish' : 'workflowEdit')}</Button>
          <Button variant="ghost" onClick={() => { switchMode('preview') }}>{t('workflowCollapse')}</Button>
        </>}
      </div>
    </header>
    <div className={css.body} data-inspector={inspector}>
      <div className={css.canvas} role="region" aria-label={t('workflowCanvas')}>
        <span id={canvasDescription} hidden>{t('workflowCanvasKeys')}</span>
        <span id={nodeDescription} hidden>{t('workflowNodeKeys')}</span>
        <svg ref={svgRef} className={css.graph} viewBox={`${graphCamera.x} ${graphCamera.y} ${graphCamera.width} ${graphCamera.height}`}
          aria-describedby={showing ? canvasDescription : undefined} tabIndex={showing ? 0 : undefined}
          onPointerDown={(event) => { beginGesture(event) }} onPointerMove={drag} onPointerUp={endGesture}
          onPointerCancel={endGesture} onLostPointerCapture={endGesture}
          onKeyDown={(event) => {
            if (!showing || event.target !== event.currentTarget) return
            const delta = arrowDelta(event.key)
            if (!delta) return
            event.preventDefault()
            setCamera({
              ...graphCamera,
              x: graphCamera.x + delta[0] * graphCamera.width / 12,
              y: graphCamera.y + delta[1] * graphCamera.height / 12,
            })
          }}>
          <defs>
            {outcomes.map(outcome => <marker key={outcome} id={`${titleId}-${outcome}`} markerWidth="10" markerHeight="10" refX="9" refY="5" orient="auto" markerUnits="userSpaceOnUse">
              <path className={css.arrow} data-outcome={outcome} d="M 0 0 L 10 5 L 0 10 Z" />
            </marker>)}
          </defs>
          <g aria-hidden="true">{routes.map((route) => {
            const source = nodes.find(node => node.id === route.source)
            const target = nodes.find(node => node.id === route.target)
            if (!source || !target) return null
            const line = routeGeometry(source, target, route.outcome)
            return <g key={routeKey(route)} data-outcome={route.outcome}>
              <path className={css.route} d={line.path} markerEnd={`url(#${titleId}-${route.outcome})`} />
              {showing && <text className={css.routeLabel} x={line.x} y={line.y - 7} textAnchor="middle">{t(outcomeLabels[route.outcome])}</text>}
            </g>
          })}</g>
          {nodes.map((node) => {
            const name = nameOf(node)
            const kind = stageOf(node)
            const checked = node.id === selectedNode?.id || node.id === currentStep?.node
            const content = <>
              <span className={css.nodeCaption}>{t(kind)}</span>
              <span className={css.nodeTitle}>{name}</span>
              <span className={css.nodeRole}>{node.roleStages.length ? node.roleStages.map(stage => t(stage)).join(' · ') : t('workflowUnbound')}</span>
            </>
            return <foreignObject key={node.id} x={node.x} y={node.y} width={nodeWidth} height={nodeHeight}
              className={css.foreign} data-workflow-node={node.id}>
              {editing && !simulating && <button className={css.node} type="button" title={name} data-kind={kind} aria-pressed={checked}
                aria-label={t('workflowNodeLabel', { name, kind: t(kind) })} aria-describedby={canEditNodes ? nodeDescription : undefined}
                onClick={(event) => { showPanel({ kind: 'node', id: node.id }, event.detail === 0) }} onKeyDown={(event) => { onNodeKey(event, node) }}
                onPointerDown={(event) => { event.stopPropagation(); if (canEditNodes) beginGesture(event, node) }}>{content}</button>}
              {(!editing || simulating) && <div className={css.node} data-kind={kind} data-highlighted={checked}
                title={name}>{content}</div>}
            </foreignObject>
          })}
          {wire && wireStart && <line className={css.wire} data-outcome={wire.outcome} aria-hidden="true"
            x1={wireStart.x} y1={wireStart.y} x2={wire.x} y2={wire.y} />}
          {canEditNodes && nodes.filter(node => node.id !== end).flatMap(node => outcomes.map((outcome) => {
            const point = outputPoint(node, outcome)
            return <circle key={`${node.id}:${outcome}`} className={css.port} data-outcome={outcome}
              data-workflow-port={outcome} data-source-node={node.id} cx={point.x} cy={point.y} r={8}
              aria-hidden="true" onPointerDown={(event) => { beginWire(event, node, outcome) }}>
              <title>{t(outcome === 'pass' ? 'workflowPassDestination' : 'workflowReturnDestination')}</title>
            </circle>
          }))}
        </svg>
        {showing && <>
          <div className={css.legend} role="group" aria-label={t('workflowLegend')}>
            {outcomes.map(outcome => <span key={outcome} data-outcome={outcome}>{t(outcomeLabels[outcome])}</span>)}
          </div>
          <div className={css.viewport} role="group" aria-label={t('workflowZoom')}>
            <Tooltip label={t('workflowZoomOut')} portal><Button variant="outline" aria-label={t('workflowZoomOut')} onClick={() => { zoom(1.25) }}>−</Button></Tooltip>
            <Tooltip label={t('workflowZoomIn')} portal><Button variant="outline" aria-label={t('workflowZoomIn')} icon={<IconPlusOutlineRegular size={14} />} onClick={() => { zoom(0.8) }} /></Tooltip>
            <Button variant="outline" onClick={() => { setCamera(undefined) }}>{t('workflowFit')}</Button>
          </div>
        </>}
      </div>
      {inspector && <aside className={css.inspector} aria-labelledby={inspectorId}>
        <div className={css.inspectorHeader}>
          <h4 id={inspectorId} ref={inspectorTitle} tabIndex={-1}>
            {panelTitle}
          </h4>
          {selectedNode && <Button variant="ghost" size="sm" onClick={() => { setIssue(undefined); showPanel({ kind: 'overview' }, true) }}>{t('workflowBack')}</Button>}
        </div>
        <p className={css.note}>{t('workflowSchedulerNote')}</p>
        {issue && !simulating && <p className={css.error} role="alert">{t(issueLabels[issue.reason])}</p>}
        {panel.kind === 'overview' && editing && <>
          <label className={css.field}>{t('workflowStart')}<select value={start} disabled={disabled} onChange={(event) => {
            const value = event.currentTarget.value
            update(previous => ({ ...previous, start: value }))
          }}><NodeOptions nodes={nodes} name={nameOf} except={end} t={t} /></select></label>
          <label className={css.field}>{t('workflowEnd')}<select value={end} disabled={disabled} onChange={(event) => {
            const value = event.currentTarget.value
            update(previous => ({ ...previous, end: value, routes: previous.routes.filter(route => route.source !== value) }))
          }}><NodeOptions nodes={nodes} name={nameOf} except={start} t={t} /></select></label>
          <label className={css.field}>{t('workflowLocate')}<select value="" onChange={(event) => {
            const node = nodes.find(candidate => candidate.id === event.currentTarget.value)
            if (!node) return
            focusNode(node)
            showPanel({ kind: 'node', id: node.id }, true)
          }}><option value="" disabled>{t('workflowChoose')}</option><NodeOptions nodes={nodes} name={nameOf} t={t} /></select></label>
        </>}
        {panel.kind === 'create' && editing && <form className={css.form} onSubmit={createNode} noValidate onChange={() => { setIssue(undefined) }}>
          <label className={css.field}>{t('workflowName')}<Input name="name" maxLength={workflowDiagramLimits.maxNameLength} disabled={disabled} aria-invalid={issue?.reason === 'nodeName'} /></label>
          <label className={css.field}>{t('workflowId')}<Input name="id" maxLength={workflowDiagramLimits.maxIdLength} disabled={disabled} autoComplete="off" spellCheck={false} aria-invalid={issue?.reason === 'nodeId'} /></label>
          <div className={css.actions}>
            <Button type="submit" variant="primary" disabled={disabled}>{t('workflowAddSubmit')}</Button>
            <Button variant="outline" onClick={() => { setIssue(undefined); showPanel({ kind: 'overview' }, true) }}>{t('cancel')}</Button>
          </div>
        </form>}
        {selectedNode && <>
          <p className={css.nodeId}>{t('workflowId')} <code>{selectedNode.id}</code></p>
          <label className={css.field}>{t('workflowName')}<Input value={viewing === draft ? selectedNode.name : nameOf(selectedNode)} maxLength={workflowDiagramLimits.maxNameLength}
            disabled={disabled} aria-invalid={issue?.reason === 'nodeName'} onChange={(event) => { updateNode(selectedNode.id, { name: event.currentTarget.value }) }} /></label>
          <fieldset className={css.fields} disabled={disabled}>
            <legend>{t('workflowAutomation')}</legend>
            <div className={css.automationRow}>
              <span>{t('workflowEnableAutomation')}</span>
              <Switch checked={nodeAutomationEnabled(selectedNode)} label={t('workflowEnableAutomation')}
                describedBy={`${titleId}-automation`}
                onChange={(checked) => { updateNode(selectedNode.id, { automatic: checked }) }} />
            </div>
            <div id={`${titleId}-automation`} className={css.automationHelp}>
              {selectedNode.id !== 'done' && <p className={css.note}>{t(selectedNode.id === 'analysis' ? 'workflowAnalysisAutomationHelp' : 'workflowAutomationHelp')}</p>}
              {(selectedNode.id === 'design' || selectedNode.id === 'acceptance') && <p className={css.note}>{t('workflowFinalizeAutomationHelp')}</p>}
              {selectedNode.id === 'audit' && <p className={css.note}>{t('workflowAuditAutomationHelp')}</p>}
              {selectedNode.id === 'done' && <>
                <p className={css.note}>{t('workflowDoneAutomationHelp')}</p>
                {!selectedNode.roleStages.length && <p className={css.note}>{t('workflowDoneRoleRequired')}</p>}
              </>}
              {!automaticMilestones.some(stage => stage === selectedNode.id) && <p className={css.note}>{t('workflowCustomAutomationHelp')}</p>}
            </div>
          </fieldset>
          <fieldset className={css.fields} disabled={disabled}>
            <legend>{t('workflowRoles')}</legend>
            {roleStages.map(stage => <Checkbox key={stage} label={t(stage)} checked={selectedNode.roleStages.includes(stage)}
              onChange={(checked) => {
                const roleStages = checked ? [...selectedNode.roleStages, stage] : selectedNode.roleStages.filter(value => value !== stage)
                updateNode(selectedNode.id, { roleStages })
              }} />)}
          </fieldset>
          <div className={css.field}>
            <label className={css.field}>{t('workflowDocumentName')}
              <Input value={selectedNode.documentName ?? defaultDocumentName} placeholder={defaultDocumentName}
                maxLength={workflowDiagramLimits.maxDocumentNameLength} disabled={disabled}
                aria-invalid={!!selectedNode.documentName && !isWorkflowDocumentName(selectedNode.documentName)}
                aria-describedby={`${titleId}-document-name`}
                onChange={(event) => { updateNode(selectedNode.id, { documentName: event.currentTarget.value }) }} />
            </label>
            <p className={css.note} id={`${titleId}-document-name`}>{t('workflowDocumentNameDefault', { name: defaultDocumentName })}</p>
          </div>
          {selectedNode.id !== end && <fieldset className={css.fields} disabled={disabled}>
            <legend>{t('workflowDestinations')}</legend>
            {outcomes.map(outcome => <label key={outcome} className={css.field}>
              {t(outcome === 'pass' ? 'workflowPassDestination' : 'workflowReturnDestination')}
              <select value={targetFor(viewing, selectedNode.id, outcome)} onChange={(event) => {
                setDestination(selectedNode.id, outcome, event.currentTarget.value)
              }}>
                <option value="">{t(outcome === 'pass' ? 'workflowNoPass' : 'workflowNoReturn')}</option>
                <NodeOptions nodes={nodes} name={nameOf} except={selectedNode.id} t={t} />
              </select>
            </label>)}
          </fieldset>}
          {selectedNode.id !== start && selectedNode.id !== end && <div className={css.remove}>
            <Button variant="outline" disabled={disabled} aria-describedby={`${titleId}-remove`} onClick={() => {
              const id = selectedNode.id
              update(previous => ({
                ...previous,
                nodes: previous.nodes.filter(node => node.id !== id),
                routes: previous.routes.filter(route => route.source !== id && route.target !== id),
              }))
              showPanel({ kind: 'overview' }, true)
            }}>{t('workflowRemove')}</Button>
            <p id={`${titleId}-remove`} className={css.note}>{t('workflowRemoveHelp')}</p>
          </div>}
        </>}
        {currentStep && <>
          <p className={css.simulationStatus} role="status">
            {currentStep.node === end && t('workflowSimulationDone')}
            {currentStep.node !== end && t('workflowSimulationCurrent', { name: currentNode ? nameOf(currentNode) : currentStep.node })}
          </p>
          <div className={css.actions}>
            {outcomes.map((outcome) => {
              const unavailable = currentStep.node === end || !targetFor(viewing, currentStep.node, outcome)
              return <Button key={outcome} variant="outline" aria-disabled={unavailable} onClick={() => { takeStep(outcome) }}>{t(outcomeLabels[outcome])}</Button>
            })}
            <Button variant="ghost" onClick={() => { startSimulation(); setCamera(undefined) }}>{t('workflowRestart')}</Button>
          </div>
          {currentStep.node !== end && outcomes.every(outcome => !targetFor(viewing, currentStep.node, outcome)) && <p className={css.note}>{t('workflowNoRoute')}</p>}
          <ol className={css.trace}>
            {steps.map(({ node, outcome }, index) => {
              const match = nodes.find(candidate => candidate.id === node)
              return <li key={`${index}:${node}`}>{outcome && <span>{t(outcomeLabels[outcome])} → </span>}{match ? nameOf(match) : node}</li>
            })}
          </ol>
        </>}
      </aside>}
    </div>
    {(failure || draft || (editing && notice)) && <footer className={css.footer}>
      {failure && <p className={css.error} role="alert">{failure}</p>}
      {!failure && <p className={css.note} role="status">
        {notice && t(notice)}
        {!notice && draft && t(editing ? 'workflowUnsaved' : 'workflowResumeDraft')}
      </p>}
      {editing && draft && <Button variant="outline" disabled={disabled} onClick={reset}>{t('workflowReset')}</Button>}
    </footer>}
  </section>
}
