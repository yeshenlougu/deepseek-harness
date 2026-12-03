/** Derive detached canvas run plans and Host media submission keys. */
import { createHash } from 'node:crypto'
import { type Branded, brandString } from '@deepseek-ai/dsh-brand'
import { CanvasPlanError, indexCanvasGraph, type CanvasGraph, type CanvasInputPort, type CanvasNode, type CanvasNodeId, type CanvasRunId } from './canvas-graph.ts'

export { CanvasPlanError, CANVAS_GRAPH_LIMITS, parseCanvasGraph } from './canvas-graph.ts'
export type { CanvasEdge, CanvasGraph, CanvasInputPort, CanvasNode, CanvasNodeId, CanvasOutputPort, CanvasPlanIssue, CanvasRunId } from './canvas-graph.ts'

/** The media submission key for one paid node in one canvas run. */
export type CanvasOperationId = Branded<'CanvasOperationId'>

/** A full-graph run, or a run of one node and its ancestors. */
export interface CanvasRunRequest {
  readonly runId: CanvasRunId
  readonly targetNodeId?: CanvasNodeId
}

/** Direct prerequisite node IDs keyed by destination port. */
export type CanvasInputBindings = Readonly<Partial<Record<CanvasInputPort, CanvasNodeId>>>

/** Planned work with an operation ID only when the node submits paid work. */
export interface CanvasPlanStep {
  readonly node: CanvasNode
  readonly inputs: CanvasInputBindings
  readonly operationId?: CanvasOperationId
}

/** JSON-serializable run snapshot, ordered with prerequisites before dependents. */
export interface CanvasPlan {
  readonly revision: number
  readonly runId: CanvasRunId
  readonly steps: readonly CanvasPlanStep[]
}

function makeOperationId(runId: CanvasRunId, nodeId: CanvasNodeId): CanvasOperationId {
  const digest = createHash('sha256').update(JSON.stringify([runId, nodeId])).digest('hex')
  return brandString<CanvasOperationId>(`canvas:${digest}`)
}

/**
 * Plan a run without resolving models, authorizing assets, or submitting work.
 * @param graph - typed canvas revision. Use `parseCanvasGraph` for untyped graphs.
 * @param run - ID allocated by the Host and, if present, the target to run with all its ancestors.
 * @returns a detached snapshot. Only the listed input bindings impose dependencies; independent branches can run separately.
 * @throws {CanvasPlanError} The graph topology is invalid, the target is unknown, or any planned input is missing.
 */
export function planCanvas(graph: CanvasGraph, run: CanvasRunRequest): CanvasPlan {
  const { index, ordered } = indexCanvasGraph(graph)
  const target = run.targetNodeId
  const selected = target === undefined ? undefined : new Set([target])
  if (target !== undefined && !index.has(target)) throw new CanvasPlanError('unknown_target', `Canvas target does not exist: ${target}`)
  if (selected) {
    for (const state of ordered.toReversed()) {
      if (!selected.has(state.node.id)) continue
      for (const prerequisite of Object.values(state.inputs)) selected.add(prerequisite)
    }
  }

  const steps: CanvasPlanStep[] = []
  for (const { node, inputs, ports } of ordered) {
    if (selected && !selected.has(node.id)) continue
    for (const port of Object.keys(ports.inputs)) {
      if (!Object.hasOwn(inputs, port)) throw new CanvasPlanError('missing_input', `Connect the ${port} input of ${node.id} before running it`)
    }
    steps.push({ node: structuredClone(node), inputs, ...(ports.paid ? { operationId: makeOperationId(run.runId, node.id) } : {}) })
  }
  return { revision: graph.revision, runId: run.runId, steps }
}
