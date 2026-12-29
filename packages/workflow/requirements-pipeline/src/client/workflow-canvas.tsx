/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Drag and keyboard actions target the displayed connection or node. */
/** Controlled workflow canvas. Camera and pointer gestures are local to the selected version. */
import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { Button, IconPlusOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkflowDefinition, WorkflowRoute } from '../types.ts'
import { designNode } from '../workflow-policy.ts'
import { approvalPolicy } from '../results.ts'
import { workflowLimits } from '../workflow-files.ts'
import { connect, kinds, nodeTitle, outputPorts, ports, predicates } from './workflow-editor.ts'
import { nodeHeight, nodeWidth, outputPoint, placeNodes, routeGeometry } from './workflow-layout.ts'
import type { PlacedNode } from './workflow-layout.ts'
import type { T } from './view.ts'
import css from './workflow-canvas.module.css'

type Camera = { x: number; y: number; width: number; height: number }
type Gesture = {
  pointer: number
  clientX: number
  clientY: number
  scale: number
  camera: Camera
  node?: PlacedNode | undefined
  port?: WorkflowRoute['port'] | undefined
}
type Point = { x: number; y: number }
type Wire = { start: Point; end: Point; port: WorkflowRoute['port'] }

function fit(nodes: PlacedNode[]): Camera {
  const left = Math.min(...nodes.map(node => node.x))
  const top = Math.min(...nodes.map(node => node.y))
  const right = Math.max(...nodes.map(node => node.x)) + nodeWidth
  const bottom = Math.max(...nodes.map(node => node.y)) + nodeHeight
  return { x: left - 32, y: top - 32, width: right - left + 64, height: bottom - top + 76 }
}

function clamp(value: number): number {
  return Math.max(-workflowLimits.maxCoordinate, Math.min(workflowLimits.maxCoordinate, Math.round(value)))
}

function arrowDelta(key: string): [number, number] | undefined {
  if (key === 'ArrowLeft') return [-1, 0]
  if (key === 'ArrowRight') return [1, 0]
  if (key === 'ArrowUp') return [0, -1]
  if (key === 'ArrowDown') return [0, 1]
}

/** Display and edit the same nodes and connections used for publication and simulation.
 * @param props - Current draft, selection, draft actions and localized labels.
 * @returns The interactive graph with keyboard and pointer controls.
 */
export function WorkflowCanvas({ graph, selected, disabled, expanded, select, change, expand, add, t }: {
  graph: WorkflowDefinition
  selected: string
  disabled: boolean
  expanded: boolean
  select: (id: string) => void
  change: (update: Partial<WorkflowDefinition>) => void
  expand: () => void
  add: () => void
  t: T
}) {
  const id = useId()
  const svg = useRef<SVGSVGElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const [view, setView] = useState<Camera>()
  const [wire, setWire] = useState<Wire>()
  const [moving, setMoving] = useState<{ id: string; position: Point }>()
  const [compact, setCompact] = useState(false)
  useEffect(() => {
    const frame = svg.current?.parentElement
    if (!frame || typeof ResizeObserver === 'undefined') return
    // SVG paths and ports need the same column count as the node coordinates.
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setCompact(entry.contentRect.width <= 580)
    })
    observer.observe(frame)
    return () => { observer.disconnect() }
  }, [])
  const automaticLayout = !graph.nodes.some(node => node.position)
  const narrowLayout = compact && automaticLayout
  const layout = placeNodes(graph, narrowLayout ? 2 : 4)
  const nodes = moving ? layout.map(node => node.id === moving.id ? { ...node, ...moving.position } : node) : layout
  const lookup = new Map(nodes.map(node => [node.id, node]))
  const bounds = fit(layout)
  const camera = view ?? bounds
  const active = lookup.get(selected)
  const update = (node: PlacedNode, position: Point) => {
    if (disabled) return
    const nodes = graph.nodes.map((value) => {
      if (value.id === node.id) return { ...value, position }
      const placed = lookup.get(value.id)
      if (!narrowLayout || !placed) return value
      return { ...value, position: { x: placed.x, y: placed.y } }
    })
    change({ nodes })
  }

  function zoom(factor: number) {
    const width = Math.min(bounds.width * 4, Math.max(nodeWidth * 1.35, camera.width * factor))
    const height = camera.height * width / camera.width
    setView({ x: camera.x + (camera.width - width) / 2, y: camera.y + (camera.height - height) / 2, width, height })
  }

  function locate(node: PlacedNode) {
    const width = nodeWidth * 2.5
    const height = nodeHeight * 2.5
    setView({ x: node.x + (nodeWidth - width) / 2, y: node.y + (nodeHeight - height) / 2, width, height })
  }

  function handleKey(event: KeyboardEvent, node?: PlacedNode) {
    if (event.key === 'Escape' && gesture.current) {
      event.preventDefault()
      cancel()
      return
    }
    const delta = arrowDelta(event.key)
    if (!delta || (node && disabled)) return
    event.preventDefault()
    event.stopPropagation()
    if (!node) {
      setView({ ...camera, x: camera.x + delta[0] * camera.width / 12, y: camera.y + delta[1] * camera.height / 12 })
      return
    }
    const step = event.shiftKey ? 40 : 10
    select(node.id)
    setView(camera)
    update(node, { x: clamp(node.x + delta[0] * step), y: clamp(node.y + delta[1] * step) })
  }

  function point(node: PlacedNode, port: WorkflowRoute['port']) {
    const route = graph.routes.find(value => value.source === node.id && value.port === port)
    return outputPoint(node, port, route && lookup.get(route.target))
  }

  function begin(event: PointerEvent, node?: PlacedNode, port?: WorkflowRoute['port']) {
    event.stopPropagation()
    if (event.button !== 0 || !event.isPrimary || gesture.current || !svg.current) return
    if (node) select(node.id)
    if (node && disabled) return
    const rect = svg.current.getBoundingClientRect()
    const scale = Math.min(rect.width / camera.width, rect.height / camera.height)
    if (scale <= 0) return
    svg.current.setPointerCapture(event.pointerId)
    gesture.current = { pointer: event.pointerId, clientX: event.clientX, clientY: event.clientY, scale, camera, node, port }
    if (port && node) {
      const start = point(node, port)
      setWire({ start, end: start, port })
    }
  }

  function drag(event: PointerEvent<SVGSVGElement>) {
    const start = gesture.current
    if (start?.pointer !== event.pointerId) return
    const dx = (event.clientX - start.clientX) / start.scale
    const dy = (event.clientY - start.clientY) / start.scale
    if (start.node && start.port) {
      const transform = event.currentTarget.getScreenCTM()
      if (transform) {
        const end = new DOMPoint(event.clientX, event.clientY).matrixTransform(transform.inverse())
        setWire({ start: point(start.node, start.port), end, port: start.port })
      }
    } else if (!start.node) {
      setView({ ...start.camera, x: start.camera.x - dx, y: start.camera.y - dy })
    } else if (!disabled && (moving || Math.hypot(dx, dy) * start.scale >= 4)) {
      setMoving({ id: start.node.id, position: { x: clamp(start.node.x + dx), y: clamp(start.node.y + dy) } })
    }
  }

  function cancel() {
    gesture.current = null
    setMoving(undefined)
    setWire(undefined)
  }

  function end(event: PointerEvent<SVGSVGElement>) {
    const start = gesture.current
    if (start?.pointer !== event.pointerId) return
    cancel()
    if (disabled || !start.node || event.type !== 'pointerup') return
    if (start.port) {
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-workflow-node]')
      const targetId = target?.getAttribute('data-workflow-node')
      if (!target || !svg.current?.contains(target) || !targetId) return
      const routes = connect(graph, { source: start.node.id, target: targetId, port: start.port })
      if (routes !== graph.routes) change({ routes })
    } else if (moving?.id === start.node.id) {
      setView(start.camera)
      update(start.node, moving.position)
    }
  }

  return <section className={css.workspace} data-expanded={expanded} aria-labelledby={id}>
    <header className={css.toolbar}>
      <h3 id={id}>{t('flowNodes')} <span>{t('flowCount', { nodes: nodes.length, routes: graph.routes.length })}</span></h3>
      <div className={css.buttons}>
        <Button size="sm" variant="outline" disabled={disabled || nodes.length >= workflowLimits.maxNodes}
          icon={<IconPlusOutlineRegular size={14} />} onClick={add}>{t('flowAdd')}</Button>
        <Button size="sm" variant="outline" onClick={expand}>{t(expanded ? 'flowCollapse' : 'flowExpand')}</Button>
      </div>
    </header>
    <div className={css.canvas} data-compact={bounds.height > bounds.width} role="region" aria-label={t('flowCanvas')}>
      <span id={`${id}-keys`} hidden>{t('flowCanvasKeys')}</span>
      <span id={`${id}-move`} hidden>{t('flowNodeKeys')}</span>
      <svg ref={svg} className={css.graph} viewBox={`${camera.x} ${camera.y} ${camera.width} ${camera.height}`}
        aria-describedby={`${id}-keys`} tabIndex={0}
        onPointerDown={(event) => { begin(event) }} onPointerMove={drag} onPointerUp={end}
        onPointerCancel={end} onLostPointerCapture={end}
        onKeyDown={(event) => { if (event.target === event.currentTarget) handleKey(event) }}>
        <defs>
          {Object.keys(ports).map(port => <marker key={port} id={`${id}-${port}`} markerWidth="10" markerHeight="10"
            refX="9" refY="5" orient="auto" markerUnits="userSpaceOnUse">
            <path className={css.arrow} data-outcome={port} d="M 0 0 L 10 5 L 0 10 Z" />
          </marker>)}
        </defs>
        <g aria-hidden="true">{graph.routes.map(({ source, target, port }, index) => {
          const from = lookup.get(source)
          const to = lookup.get(target)
          if (!from || !to) return null
          const line = routeGeometry(from, to, port)
          return <g key={index} data-outcome={port} data-from={source} data-to={target}>
            <path className={css.route} d={line.path} markerEnd={`url(#${id}-${port})`} />
            {(port === 'yes' || port === 'no') && <text className={css.routeLabel}
              x={line.x} y={line.y - 6} textAnchor="middle">{t(ports[port])}</text>}
          </g>
        })}</g>
        {nodes.map((node) => {
          const name = nodeTitle(node, t)
          const kind = t(kinds[node.kind])
          let detail = node.id
          if (node.kind === 'agent' || node.kind === 'discussion' || node.completionRole) {
            detail = designNode(node) ? t('flowDesignChoice') : t(node.automatic ? 'flowAutomatic' : 'flowManual')
            if (node.kind !== 'end') detail += ' · ' + t(approvalPolicy(node) === 'automatic' ? 'flowAutoReview' : 'flowOwnerReview')
          } else if (node.kind === 'condition' && node.condition) detail = t(predicates[node.condition])
          else if (node.kind === 'human' && node.stage) detail = t(node.stage)
          return <foreignObject key={node.id} x={node.x} y={node.y} width={nodeWidth} height={nodeHeight}
            className={css.foreign} data-workflow-node={node.id}>
            <button className={css.node} type="button" title={name} data-kind={node.kind} data-stage={node.stage}
              aria-pressed={node.id === selected} aria-label={t('flowNodeLabel', { name, kind, id: node.id })}
              aria-describedby={disabled ? undefined : `${id}-move`}
              onClick={() => { select(node.id) }} onKeyDown={(event) => { handleKey(event, node) }}
              onPointerDown={(event) => { begin(event, node) }}>
              <span className={css.nodeCaption}>{kind}</span>
              <span className={css.nodeTitle}>{name}</span>
              <span className={css.nodeRole}>{detail}</span>
            </button>
          </foreignObject>
        })}
        {wire && <line className={css.wire} data-outcome={wire.port} aria-hidden="true"
          x1={wire.start.x} y1={wire.start.y} x2={wire.end.x} y2={wire.end.y} />}
        {!disabled && nodes.flatMap(node => outputPorts(node).map((port) => {
          const { x, y } = point(node, port)
          return <circle key={`${node.id}-${port}`} className={css.port} data-outcome={port}
            data-workflow-port={port} data-source-node={node.id} cx={x} cy={y} r={8}
            aria-hidden="true" onPointerDown={(event) => { begin(event, node, port) }}>
            <title>{t('flowConnect', { port: t(ports[port]) })}</title>
          </circle>
        }))}
      </svg>
    </div>
    <footer className={css.toolbar}>
      <div className={css.legend}>
        <span>{t('flowPass')}</span><span data-outcome="return">{t('flowReturn')}</span>
      </div>
      <div className={css.buttons}>
        <Tooltip label={t('flowZoomOut')} portal>
          <Button variant="ghost" size="sm" aria-label={t('flowZoomOut')} onClick={() => { zoom(1.25) }}>−</Button>
        </Tooltip>
        <Tooltip label={t('flowZoomIn')} portal>
          <Button variant="ghost" size="sm" aria-label={t('flowZoomIn')} icon={<IconPlusOutlineRegular size={14} />} onClick={() => { zoom(0.8) }} />
        </Tooltip>
        <Button variant="outline" size="sm" onClick={() => { setView(undefined) }}>{t('flowFit')}</Button>
        {active && <Button variant="outline" size="sm" onClick={() => { locate(active) }}>{t('flowLocate')}</Button>}
        {!automaticLayout && <Button variant="outline" size="sm" disabled={disabled} onClick={() => {
          setView(undefined)
          change({ nodes: graph.nodes.map(({ position: _position, ...node }) => node) })
        }}>{t('flowLayout')}</Button>}
      </div>
    </footer>
  </section>
}
