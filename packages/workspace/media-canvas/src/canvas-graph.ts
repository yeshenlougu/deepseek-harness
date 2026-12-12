/** Shared canvas graph types, typed ports, and admission for stored or transferred revisions. */
import { type Branded, brandString } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { MediaAssetId, MediaOperation, MediaOptions } from '@deepseek-ai/dsh-media-generation/types'
import { canvasOperationSchema, canvasOptionsSchema } from './canvas-media-schema.ts'

/** A node identity within one canvas. */
export type CanvasNodeId = Branded<'CanvasNodeId'>

/** A durable run identity. */
export type CanvasRunId = Branded<'CanvasRunId'>

/** An output port and the value type it emits. */
export type CanvasOutputPort = 'text' | 'image' | 'video'

/** A destination input port, each accepting at most one connection. */
export type CanvasInputPort = 'prompt' | 'image' | 'media'

interface NodeBase {
  readonly id: CanvasNodeId
  /** Canvas coordinates; omitted for nodes without a saved position. */
  readonly position?: { readonly x: number; readonly y: number } | undefined
}

/** Sources, paid operations, and preview sinks admitted in a canvas revision. */
export type CanvasNode = NodeBase & (
  | { readonly kind: 'prompt'; readonly text: string }
  | { readonly kind: 'image.asset'; readonly assetId: MediaAssetId }
  | {
    readonly kind: MediaOperation
    /** An omitted model uses the media service's default at resolution. */
    readonly modelConfigId?: string | undefined
    readonly options?: MediaOptions | undefined
  }
  | { readonly kind: 'preview' }
)

/** A connection between two typed ports within one graph. */
export interface CanvasEdge {
  readonly from: { readonly nodeId: CanvasNodeId; readonly port: CanvasOutputPort }
  readonly to: { readonly nodeId: CanvasNodeId; readonly port: CanvasInputPort }
}

/** A stored canvas revision; drafts may leave inputs unconnected. */
export interface CanvasGraph {
  readonly revision: number
  readonly nodes: readonly CanvasNode[]
  readonly edges: readonly CanvasEdge[]
}

/** Validation failures that can be handled without reading error messages. */
export type CanvasPlanIssue =
  | 'invalid_graph' | 'graph_too_large' | 'duplicate_node' | 'missing_node' | 'unknown_target'
  | 'invalid_output_port' | 'invalid_input_port' | 'type_mismatch' | 'multiple_inputs' | 'missing_input' | 'cycle'

/** No plan is produced when graph or run validation fails. */
export class CanvasPlanError extends HarnessError {
  constructor(readonly issue: CanvasPlanIssue, message: string, options?: ErrorOptions) {
    super(message, 'MEDIA_BAD_REQUEST', options)
  }
}

/** Upper bounds on items decoded and retained in one canvas revision. */
export const CANVAS_GRAPH_LIMITS = { nodes: 256, edges: 512 } as const

const idSchema = z.string().min(1).max(128)
const nodeIdSchema = idSchema.transform(value => brandString<CanvasNodeId>(value))
const nodeBase = { id: nodeIdSchema, position: z.strictObject({ x: z.number(), y: z.number() }).optional() }
const nodeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...nodeBase, kind: z.literal('prompt'), text: z.string() }),
  z.strictObject({ ...nodeBase, kind: z.literal('image.asset'), assetId: idSchema.transform(value => brandString<MediaAssetId>(value)) }),
  z.strictObject({
    ...nodeBase, kind: canvasOperationSchema, modelConfigId: z.string().min(1).optional(), options: canvasOptionsSchema.optional(),
  }),
  z.strictObject({ ...nodeBase, kind: z.literal('preview') }),
])
const parsedNodesSchema = z.array(nodeSchema)
const parsedEdgesSchema = z.array(z.strictObject({
  from: z.strictObject({ nodeId: nodeIdSchema, port: z.enum(['text', 'image', 'video']) }),
  to: z.strictObject({ nodeId: nodeIdSchema, port: z.enum(['prompt', 'image', 'media']) }),
}))
const graphEnvelope = z.strictObject({
  revision: z.int().nonnegative(),
  nodes: z.custom<readonly unknown[]>(Array.isArray),
  edges: z.custom<readonly unknown[]>(Array.isArray),
})

/** Port types and submission requirement for one node kind. */
export interface CanvasNodePorts {
  readonly output?: CanvasOutputPort
  readonly inputs: Readonly<Partial<Record<CanvasInputPort, CanvasOutputPort | 'media'>>>
  readonly paid?: true
}

/** Canonical input and output ports understood by graph validation and rendering. */
export const canvasPortsByKind: Readonly<Record<CanvasNode['kind'], CanvasNodePorts>> = {
  prompt: { output: 'text', inputs: {} },
  'image.asset': { output: 'image', inputs: {} },
  'image.generate': { output: 'image', inputs: { prompt: 'text' }, paid: true },
  'image.edit': { output: 'image', inputs: { prompt: 'text', image: 'image' }, paid: true },
  'video.generate': { output: 'video', inputs: { prompt: 'text' }, paid: true },
  'video.from_image': { output: 'video', inputs: { prompt: 'text', image: 'image' }, paid: true },
  preview: { inputs: { media: 'media' } },
}

interface IndexedNode {
  readonly node: CanvasNode
  readonly ports: CanvasNodePorts
  readonly inputs: Partial<Record<CanvasInputPort, CanvasNodeId>>
  readonly dependents: IndexedNode[]
  remaining: number
}

function checkSize(nodes: readonly unknown[], edges: readonly unknown[]): void {
  if (nodes.length > CANVAS_GRAPH_LIMITS.nodes || edges.length > CANVAS_GRAPH_LIMITS.edges) {
    throw new CanvasPlanError('graph_too_large', `Use at most ${CANVAS_GRAPH_LIMITS.nodes} nodes and ${CANVAS_GRAPH_LIMITS.edges} connections per canvas`)
  }
}

/**
 * Validate graph topology and prepare a dependency index for planning.
 * @param graph - typed canvas revision.
 * @returns indexed nodes and their topological order, with fresh input bindings.
 * @throws {CanvasPlanError} The graph is oversized or its topology is invalid.
 */
export function indexCanvasGraph(graph: CanvasGraph): {
  readonly index: ReadonlyMap<CanvasNodeId, IndexedNode>
  readonly ordered: readonly IndexedNode[]
} {
  checkSize(graph.nodes, graph.edges)
  const index = new Map<CanvasNodeId, IndexedNode>()
  for (const node of graph.nodes) {
    if (index.has(node.id)) throw new CanvasPlanError('duplicate_node', `Duplicate canvas node ID: ${node.id}`)
    index.set(node.id, { node, ports: canvasPortsByKind[node.kind], inputs: {}, dependents: [], remaining: 0 })
  }
  for (const edge of graph.edges) {
    const from = index.get(edge.from.nodeId)
    const to = index.get(edge.to.nodeId)
    if (!from) throw new CanvasPlanError('missing_node', `Connection source does not exist: ${edge.from.nodeId}`)
    if (!to) throw new CanvasPlanError('missing_node', `Connection destination does not exist: ${edge.to.nodeId}`)
    if (from.ports.output !== edge.from.port) {
      throw new CanvasPlanError('invalid_output_port', `Node ${from.node.id} has no ${edge.from.port} output`)
    }
    const inputType = to.ports.inputs[edge.to.port]
    if (!inputType) throw new CanvasPlanError('invalid_input_port', `Node ${to.node.id} has no ${edge.to.port} input`)
    if (inputType === 'media' ? edge.from.port === 'text' : inputType !== edge.from.port) {
      throw new CanvasPlanError('type_mismatch', `Cannot connect ${edge.from.port} output to ${edge.to.port} input of ${to.node.id}`)
    }
    if (to.inputs[edge.to.port] !== undefined) {
      throw new CanvasPlanError('multiple_inputs', `Node ${to.node.id} accepts only one connection to its ${edge.to.port} input`)
    }
    to.inputs[edge.to.port] = from.node.id
    to.remaining++
    from.dependents.push(to)
  }

  const ordered = [...index.values()].filter(state => state.remaining === 0)
  for (const state of ordered) {
    for (const dependent of state.dependents) {
      dependent.remaining--
      if (dependent.remaining === 0) ordered.push(dependent)
    }
  }
  if (ordered.length !== index.size) throw new CanvasPlanError('cycle', 'Remove a connection to break the canvas cycle')
  return { index, ordered }
}

/**
 * Decode a graph from JSON data and validate its topology, allowing unconnected draft inputs.
 * @param value - graph read from storage or received from an untyped caller.
 * @returns a detached revision with optional node positions preserved.
 * @throws {CanvasPlanError} The graph is malformed or has invalid connections.
 */
export function parseCanvasGraph(value: unknown): CanvasGraph {
  const envelope = graphEnvelope.safeParse(value)
  if (!envelope.success) throw new CanvasPlanError('invalid_graph', 'Invalid canvas revision, nodes, or connections', { cause: envelope.error })
  const { revision, nodes, edges } = envelope.data
  checkSize(nodes, edges)
  const parsedNodes = parsedNodesSchema.safeParse(nodes)
  if (!parsedNodes.success) throw new CanvasPlanError('invalid_graph', 'Invalid canvas node data', { cause: parsedNodes.error })
  const parsedEdges = parsedEdgesSchema.safeParse(edges)
  if (!parsedEdges.success) throw new CanvasPlanError('invalid_graph', 'Invalid canvas connection data', { cause: parsedEdges.error })
  const graph = { revision, nodes: parsedNodes.data, edges: parsedEdges.data }
  indexCanvasGraph(graph)
  return graph
}
