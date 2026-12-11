/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** Graph drawing, keyboard-accessible port controls, and pointer gestures. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import { canvasPortsByKind, type CanvasEdge, type CanvasGraph, type CanvasNode, type CanvasNodeId } from '../../canvas-graph.ts'
import { compatible, INPUT_PORTS, inputOffset, NODE_HEIGHT, NODE_WIDTH, nodePosition, zoomAt, ZOOM, type Point, type Viewport } from './graphEditor.ts'
import type { CANVAS_NS } from './locale.ts'
import css from './Canvas.module.css'

const initialView: Viewport = { x: 0, y: 0, scale: 1 }
const moves = new Map<string, Point>([['ArrowUp', { x: 0, y: -16 }], ['ArrowDown', { x: 0, y: 16 }], ['ArrowLeft', { x: -16, y: 0 }], ['ArrowRight', { x: 16, y: 0 }]])

type SceneProps = PropsLocale<typeof CANVAS_NS> & {
  graph: CanvasGraph
  selected: CanvasNodeId | undefined
  origin: CanvasEdge['from'] | undefined
  locked: boolean
  nameOf: (node: CanvasNode) => string
  select: (nodeId: CanvasNodeId | undefined) => void
  arm: (from: CanvasEdge['from'] | undefined) => void
  wire: (to: CanvasEdge['to']) => void
  move: (nodeId: CanvasNodeId, point: Point) => void
}

type Gesture = { pointerId: number; from: Point; start: Point; nodeId?: CanvasNodeId }

/**
 * Render the interactive graph view. Node moves commit once at the end of a pointer gesture.
 * @param props - draft, selection, localized labels, and graph editor actions.
 * @returns the graph surface and viewport controls.
 */
export function CanvasScene({ graph, selected, origin, locked, nameOf, select, arm, wire, move, t }: SceneProps): ReactNode {
  const viewport = useRef<HTMLDivElement>(null)
  const drag = useRef<Gesture | undefined>(undefined)
  const [preview, setPreview] = useState<{ nodeId: CanvasNodeId; position: Point }>()
  const [view, setView] = useState(initialView)
  const nodes = graph.nodes.map((node, index) => ({
    node, position: preview?.nodeId === node.id ? preview.position : nodePosition(node, index),
  }))
  const positions = new Map(nodes.map(entry => [entry.node.id, entry]))

  function begin(event: PointerEvent, start: Point, nodeId?: CanvasNodeId): void {
    if (!viewport.current || event.button !== 0 || drag.current) return
    if (nodeId) select(nodeId)
    else { select(undefined); arm(undefined) }
    if (nodeId && locked) return
    drag.current = {
      pointerId: event.pointerId,
      from: { x: event.clientX, y: event.clientY },
      start,
      ...(nodeId === undefined ? {} : { nodeId }),
    }
    viewport.current.setPointerCapture(event.pointerId)
  }

  function movePointer(event: PointerEvent): Point | undefined {
    const gesture = drag.current
    if (!gesture || gesture.pointerId !== event.pointerId) return
    const scale = gesture.nodeId ? view.scale : 1
    return { x: gesture.start.x + (event.clientX - gesture.from.x) / scale, y: gesture.start.y + (event.clientY - gesture.from.y) / scale }
  }

  function endPointer(event: PointerEvent, cancelled: boolean): void {
    const point = movePointer(event)
    if (!point) return
    const gesture = drag.current
    drag.current = undefined
    setPreview(undefined)
    if (!cancelled && gesture?.nodeId && !locked && (point.x !== gesture.start.x || point.y !== gesture.start.y)) {
      move(gesture.nodeId, point)
    }
  }

  function zoom(by: number): void {
    const rect = viewport.current?.getBoundingClientRect()
    if (rect) setView(current => zoomAt(current, { x: rect.width / 2, y: rect.height / 2 }, current.scale + by))
  }

  function fit(): void {
    const surface = viewport.current
    if (!surface || nodes.length === 0) return
    const inset = 26
    const left = Math.min(...nodes.map(({ position }) => position.x))
    const top = Math.min(...nodes.map(({ position }) => position.y))
    const width = Math.max(...nodes.map(({ position }) => position.x)) + NODE_WIDTH - left
    const height = Math.max(...nodes.map(({ position }) => position.y)) + NODE_HEIGHT - top
    const scale = Math.max(ZOOM.min, Math.min(1, (surface.clientWidth - 2 * inset) / width, (surface.clientHeight - 2 * inset) / height))
    setView({
      scale,
      x: (surface.clientWidth - width * scale) / 2 - scale * left,
      y: (surface.clientHeight - height * scale) / 2 - scale * top,
    })
  }

  return (
    <section className={css.scene} aria-label={t('graph')}>
      <div
        ref={viewport}
        className={css.viewport}
        role="group"
        aria-label={t('graph')}
        tabIndex={0}
        style={{ '--canvas-x': `${view.x}px`, '--canvas-y': `${view.y}px`, '--canvas-scale': view.scale } as CSSProperties}
        onPointerDown={(event) => { if (event.target === event.currentTarget) begin(event, view) }}
        onPointerMove={(event) => {
          const point = movePointer(event)
          if (!point) return
          const nodeId = drag.current?.nodeId
          if (nodeId) setPreview({ nodeId, position: point })
          else setView(current => ({ ...current, ...point }))
        }}
        onPointerUp={(event) => { endPointer(event, false) }}
        onPointerCancel={(event) => { endPointer(event, true) }}
        onLostPointerCapture={(event) => { endPointer(event, true) }}
        onWheel={(event) => {
          const rect = event.currentTarget.getBoundingClientRect()
          const pivot = { x: event.clientX - rect.left, y: event.clientY - rect.top }
          const factor = Math.exp(-event.deltaY * 0.002)
          setView(current => zoomAt(current, pivot, current.scale * factor))
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') arm(undefined)
          const offset = moves.get(event.key)
          if (offset && event.target === event.currentTarget) {
            event.preventDefault()
            setView(current => ({ ...current, x: current.x + offset.x, y: current.y + offset.y }))
          }
        }}
      >
        {nodes.length === 0 && <div className={css.empty}><strong>{t('empty')}</strong><span>{t('graphHelp')}</span></div>}
        <div className={css.world}>
          <svg className={css.wires} aria-hidden="true">
            {graph.edges.map(({ from, to }) => {
              const left = positions.get(from.nodeId)
              const right = positions.get(to.nodeId)
              if (!left || !right) return null
              const x1 = left.position.x + NODE_WIDTH
              const y1 = left.position.y + 32
              const x2 = right.position.x
              const y2 = right.position.y + inputOffset(right.node, to.port)
              const curve = Math.max(42, Math.abs(x2 - x1) * 0.44)
              return <path key={`${to.nodeId}:${to.port}`} data-port={from.port} d={`M ${x1} ${y1} C ${x1 + curve} ${y1}, ${x2 - curve} ${y2}, ${x2} ${y2}`} />
            })}
          </svg>
          {nodes.map(({ node, position }) => {
            const { output, inputs } = canvasPortsByKind[node.kind]
            const name = nameOf(node)
            return (
              <article key={node.id} className={css.node} data-selected={selected === node.id}
                style={{ '--node-x': `${position.x}px`, '--node-y': `${position.y}px`, '--node-width': `${NODE_WIDTH}px` } as CSSProperties}>
                <button type="button" className={css.nodeTitle} aria-pressed={selected === node.id}
                  onClick={() => { select(node.id) }}
                  onPointerDown={(event) => { begin(event, position, node.id) }}
                  onKeyDown={(event) => {
                    const offset = moves.get(event.key)
                    if (!offset || locked) return
                    event.preventDefault()
                    move(node.id, { x: position.x + offset.x, y: position.y + offset.y })
                  }}>
                  {name}
                </button>
                {output && <button type="button" className={css.outputPort} data-port={output}
                  disabled={locked} aria-pressed={origin?.nodeId === node.id}
                  aria-label={t('portLabel', { node: name, port: t('output'), type: t(`type.${output}`) })}
                  onClick={() => { arm(origin?.nodeId === node.id ? undefined : { nodeId: node.id, port: output }) }}>
                  <span aria-hidden="true" className={css.portDot} />{t(`type.${output}`)}
                </button>}
                {INPUT_PORTS.flatMap((port) => {
                  const type = inputs[port]
                  if (!type) return []
                  const connected = graph.edges.some(edge => edge.to.nodeId === node.id && edge.to.port === port)
                  return [<button key={port} type="button" className={css.inputPort} data-port={type} data-connected={connected}
                    disabled={locked || !origin || origin.nodeId === node.id || !compatible(origin.port, type)}
                    aria-label={t('portLabel', { node: name, port: t(`port.${port}`), type: t(`type.${type}`) })}
                    onClick={() => { wire({ nodeId: node.id, port }) }}>
                    <span aria-hidden="true" className={css.portDot} />{t(`port.${port}`)}
                  </button>]
                })}
              </article>
            )
          })}
        </div>
      </div>
      <div className={css.viewportControls}>
        <Button size="sm" variant="outline" onClick={() => { zoom(-ZOOM.step) }} disabled={view.scale <= ZOOM.min}>{t('zoomOut')}</Button>
        <output className={css.zoom}>{t('zoomLevel', { percent: Math.round(100 * view.scale) })}</output>
        <Button size="sm" variant="outline" onClick={() => { zoom(ZOOM.step) }} disabled={view.scale >= ZOOM.max}>{t('zoomIn')}</Button>
        <Button size="sm" variant="outline" onClick={fit} disabled={nodes.length === 0}>{t('fit')}</Button>
      </div>
    </section>
  )
}
