/** Draft geometry and validation shared by canvas controls. */
import { brandString } from '@deepseek-ai/dsh-brand'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import {
  CanvasPlanError, canvasPortsByKind, indexCanvasGraph,
  type CanvasEdge, type CanvasGraph, type CanvasInputPort, type CanvasNode, type CanvasNodeId, type CanvasOutputPort,
} from '../../canvas-graph.ts'
import type { MediaAssetId } from '@deepseek-ai/dsh-media-generation/types'

/** Position in graph or viewport coordinates. */
export interface Point { readonly x: number; readonly y: number }
/** Graph origin in viewport coordinates, and the scale applied to graph units. */
export interface Viewport extends Point { readonly scale: number }
/** Card width used by the scene and its wires. */
export const NODE_WIDTH = 184
/** Card height used for fit and first placement. */
export const NODE_HEIGHT = 132
/** Stable drawing order of input rows. */
export const INPUT_PORTS = ['prompt', 'image', 'media'] as const
/** Scale bounds shared by button and wheel zoom. */
export const ZOOM = { min: 0.35, max: 2, step: 0.15 }

/**
 * Use saved coordinates, or place an older positionless node on a grid.
 * @param node - graph node.
 * @param index - node's slot in the graph.
 * @returns graph coordinates.
 */
export function nodePosition(node: CanvasNode, index: number): Point {
  return node.position ?? defaultNodePosition(index)
}

/**
 * Choose the default grid position for a newly added or positionless node.
 * @param index - node's slot in the graph.
 * @returns graph coordinates.
 */
export function defaultNodePosition(index: number): Point {
  return { x: 28 + index % 3 * 240, y: 32 + Math.floor(index / 3) * 170 }
}

/**
 * Create a node with its default draft fields and a Client-generated identity.
 * @param kind - node kind to add.
 * @param position - placement in graph units.
 * @param assetId - published image to initialize an image source with, if any.
 * @returns the draft node.
 */
export function createNode(kind: CanvasNode['kind'], position: Point, assetId?: MediaAssetId): CanvasNode {
  const base = { id: brandString<CanvasNodeId>(randomUUID()), position }
  switch (kind) {
    case 'prompt': return { ...base, kind, text: '' }
    case 'image.asset': return { ...base, kind, assetId: assetId ?? brandString<MediaAssetId>('') }
    case 'preview': return { ...base, kind }
    case 'image.generate': case 'image.edit': case 'video.generate': case 'video.from_image': return { ...base, kind }
  }
}

/**
 * Check whether a port accepts the selected output's value type.
 * @param output - source port type.
 * @param input - destination value type.
 * @returns whether the value can be wired to the port.
 */
export function compatible(output: CanvasOutputPort, input: CanvasOutputPort | 'media'): boolean {
  return input === 'media' ? output !== 'text' : input === output
}

/**
 * Append one connection after canonical graph validation.
 * @param graph - currently edited graph.
 * @param edge - connection between distinct ports.
 * @returns the new draft or the structured graph issue.
 */
export function connect(graph: CanvasGraph, edge: CanvasEdge): CanvasGraph | CanvasPlanError {
  const next = { ...graph, edges: [...graph.edges, edge] }
  try {
    indexCanvasGraph(next)
    return next
  } catch (error) {
    if (error instanceof CanvasPlanError) return error
    throw error
  }
}

/**
 * Find nodes included in a run and the ones that still need input.
 * @param graph - validated graph topology.
 * @param target - selected node, or undefined for all nodes.
 * @returns run scope, incomplete nodes, and number of generation submissions.
 */
export function inspectRun(graph: CanvasGraph, target?: CanvasNodeId): { scope: CanvasNode[]; incomplete: CanvasNodeId[]; paid: number } {
  const { index, ordered } = indexCanvasGraph(graph)
  const necessary = target === undefined ? undefined : new Set<CanvasNodeId>([target])
  if (necessary) {
    for (const { node, inputs } of ordered.toReversed()) {
      if (necessary.has(node.id)) for (const prerequisite of Object.values(inputs)) necessary.add(prerequisite)
    }
  }
  const scope = ordered.filter(({ node }) => !necessary || necessary.has(node.id))
  return {
    scope: scope.map(({ node }) => node),
    incomplete: scope.flatMap(({ node, inputs, ports }) => {
      const unconnected = INPUT_PORTS.some(port => ports.inputs[port] !== undefined && inputs[port] === undefined)
      const emptySource = (node.kind === 'prompt' && !node.text.trim()) || (node.kind === 'image.asset' && !node.assetId.trim())
      return unconnected || emptySource ? [node.id] : []
    }),
    paid: scope.filter(({ node }) => index.get(node.id)?.ports.paid).length,
  }
}

/**
 * Zoom around a fixed screen point and clamp the resulting scale.
 * @param view - current viewport.
 * @param pivot - anchor in viewport coordinates.
 * @param scale - requested scale.
 * @returns viewport keeping the point under the anchor fixed.
 */
export function zoomAt(view: Viewport, pivot: Point, scale: number): Viewport {
  const next = Math.min(ZOOM.max, Math.max(ZOOM.min, scale))
  const ratio = next / view.scale
  return { x: pivot.x + (view.x - pivot.x) * ratio, y: pivot.y + (view.y - pivot.y) * ratio, scale: next }
}

/**
 * Locate an input port's row, independent of which other ports the node has.
 * @param node - destination node.
 * @param port - destination input.
 * @returns vertical offset from the top edge of the card.
 */
export function inputOffset(node: CanvasNode, port: CanvasInputPort): number {
  const inputs = canvasPortsByKind[node.kind].inputs
  return 64 + INPUT_PORTS.filter(key => inputs[key] !== undefined).indexOf(port) * 32
}
