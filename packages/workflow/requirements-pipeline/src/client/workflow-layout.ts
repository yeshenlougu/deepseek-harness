/** Canvas geometry derived from the workflow draft, including incomplete and cyclic drafts. */
import type { WorkflowDefinition, WorkflowNode, WorkflowRoute } from '../types.ts'

/** Node box in canvas coordinates. */
export const nodeWidth = 176
/** Node height in canvas coordinates. */
export const nodeHeight = 88
const columnWidth = nodeWidth + 76
const rowHeight = nodeHeight + 66

/** Node with a resolved layout used only for rendering. */
export type PlacedNode = WorkflowNode & { x: number; y: number; direction: number }

function graphRoutesBySource(routes: WorkflowRoute[]): Map<string, string[]> {
  const forward = new Map<string, string[]>()
  for (const route of routes) {
    if (route.port === 'return') continue
    const edges = forward.get(route.source) ?? []
    edges.push(route.target)
    forward.set(route.source, edges)
  }
  return forward
}

/** Lay out the forward graph in rows, keeping parallel work together and return-only nodes below their sources.
 * @param graph - Current draft or version.
 * @param columns - Number of forward steps that fit in a row.
 * @returns Nodes in original order, with owner placements taking precedence.
 */
export function placeNodes(graph: WorkflowDefinition, columns = 4): PlacedNode[] {
  const { nodes, routes } = graph
  const start = nodes.find(node => node.kind === 'start')
  const forward = graphRoutesBySource(routes)
  const ranks = new Map<string, number>()
  if (start) ranks.set(start.id, 0)
  const incoming = new Map<string, number>()
  for (const id of ranks.keys()) {
    for (const target of forward.get(id) ?? []) {
      if (!ranks.has(target)) ranks.set(target, (ranks.get(id) ?? 0) + 1)
      incoming.set(target, (incoming.get(target) ?? 0) + 1)
    }
  }
  // Place merges after the longest branch. Cyclic drafts keep the first reachable rank.
  const ready = [...ranks.keys()].filter(id => !incoming.has(id))
  for (const id of ready) {
    for (const target of forward.get(id) ?? []) {
      ranks.set(target, Math.max(ranks.get(target) ?? 0, (ranks.get(id) ?? 0) + 1))
      const remaining = (incoming.get(target) ?? 0) - 1
      if (remaining === 0) ready.push(target)
      incoming.set(target, remaining)
    }
  }
  const rows = new Map<number, number>()
  const counts = new Map<number, number>()
  for (const rank of ranks.values()) {
    const row = Math.floor(rank / columns)
    const count = (counts.get(rank) ?? 0) + 1
    counts.set(rank, count)
    rows.set(row, Math.max(count, rows.get(row) ?? 0))
  }
  const offsets: number[] = [0]
  for (let row = 0; row <= Math.max(-1, ...rows.keys()); row++) offsets.push((offsets[row] ?? 0) + (rows.get(row) ?? 1))
  const levels = new Map<number, number>()
  const placed = new Map<string, PlacedNode>()
  for (const node of nodes) {
    const rank = ranks.get(node.id)
    if (rank === undefined) continue
    const row = Math.floor(rank / columns)
    const reverse = row % 2 === 1
    const column = reverse ? columns - 1 - rank % columns : rank % columns
    const offset = levels.get(rank) ?? 0
    levels.set(rank, offset + 1)
    const level = (offsets[row] ?? 0) + offset + ((rows.get(row) ?? 1) - (counts.get(rank) ?? 1)) / 2
    placed.set(node.id, { ...node, direction: reverse ? -1 : 1, x: column * columnWidth, y: level * rowHeight, ...node.position })
  }
  let extra = 0
  return nodes.map((node) => {
    const position = placed.get(node.id)
    if (position) return position
    const sources = routes.filter(edge => edge.port === 'return' && edge.target === node.id)
      .flatMap(edge => placed.get(edge.source) ?? [])
    const index = extra++
    let x = index % columns * columnWidth
    let y = ((offsets.at(-1) ?? 0) + Math.floor(index / columns)) * rowHeight
    if (sources.length && index === 0) {
      const target = placed.get(forward.get(node.id)?.[0] ?? '')
      const row = Math.max(...sources.map(source => source.y)) + rowHeight
      if (target && ![...placed.values()].some(value =>
        Math.abs(value.y - row) < nodeHeight && Math.abs(value.x - target.x) < nodeWidth)) {
        x = target.x
        y = row
      }
    }
    return { ...node, x, y, direction: 1, ...node.position }
  })
}

function aroundSibling(source: PlacedNode, target: PlacedNode): boolean {
  return Math.abs(source.x - target.x) < nodeWidth && Math.abs(source.y - target.y) > rowHeight * 1.5
}

function vertical(source: PlacedNode, target: PlacedNode): boolean {
  return Math.abs(source.y - target.y) >= nodeHeight && Math.abs(source.x - target.x) < nodeWidth
}

/** Locate a draggable output, including a port that has no connection yet.
 * @param source - Originating node.
 * @param port - Port kind.
 * @param target - Connected destination when known.
 * @returns Output handle position.
 */
export function outputPoint(source: PlacedNode, port: WorkflowRoute['port'], target?: PlacedNode): { x: number; y: number } {
  const { x, y } = source
  if (port === 'return') return { x: x + nodeWidth * 0.72, y: y + nodeHeight }
  if (target && port === 'pass' && aroundSibling(source, target)) {
    return { x: x + (source.direction > 0 ? nodeWidth : 0), y: y + nodeHeight / 2 }
  }
  if (target && port === 'pass' && vertical(source, target)) {
    return { x: x + nodeWidth * 0.36, y: y + (target.y > y ? nodeHeight : 0) }
  }
  const right = target && port === 'pass' ? target.x >= x : source.direction > 0
  let offset = 0.5
  if (port === 'yes') offset = 0.28
  if (port === 'no') offset = 0.72
  return { x: x + (right ? nodeWidth : 0), y: y + nodeHeight * offset }
}

/** Draw a directed connection, keeping forward and return edges on separate ports.
 * @param source - Originating node.
 * @param target - Destination node.
 * @param port - Route kind.
 * @returns Curve path and label position.
 */
export function routeGeometry(source: PlacedNode, target: PlacedNode, port: WorkflowRoute['port']): { path: string; x: number; y: number } {
  const from = outputPoint(source, port, target)
  if (port === 'pass' && aroundSibling(source, target)) {
    const x = target.x + (source.direction > 0 ? nodeWidth : 0)
    const y = target.y + nodeHeight / 2
    const bend = from.x + source.direction * 34
    return { path: `M ${from.x} ${from.y} C ${bend} ${from.y}, ${bend} ${y}, ${x} ${y}`,
      x: bend, y: (from.y + y) / 2 }
  }
  if (port === 'return' || (port === 'pass' && vertical(source, target))) {
    const downward = target.y > source.y
    const x = target.x + nodeWidth * (port === 'return' ? 0.72 : 0.36)
    const y = target.y + (downward ? 0 : nodeHeight)
    const bend = port === 'return' && !downward ? Math.max(from.y, y) + 50 : (from.y + y) / 2
    return { path: `M ${from.x} ${from.y} C ${from.x} ${bend}, ${x} ${bend}, ${x} ${y}`,
      x: (from.x + x) / 2, y: (from.y + y + 6 * bend) / 8 }
  }
  const x = target.x + (target.x < source.x ? nodeWidth : 0)
  const y = target.y + nodeHeight / 2
  const mid = (from.x + x) / 2
  return { path: `M ${from.x} ${from.y} C ${mid} ${from.y}, ${mid} ${y}, ${x} ${y}`,
    x: mid, y: (from.y + y) / 2 }
}
