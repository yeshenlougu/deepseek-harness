/** Graph admission and run selection for media canvases. @module */
import { brandString } from '@deepseek-ai/dsh-brand'
import { expect, it } from 'vitest'
import {
  CANVAS_GRAPH_LIMITS, CanvasPlanError, parseCanvasGraph, planCanvas,
  type CanvasEdge, type CanvasGraph, type CanvasInputPort, type CanvasNode, type CanvasNodeId,
  type CanvasOutputPort, type CanvasPlanIssue, type CanvasRunId,
} from '../src/canvas-plan.ts'

const nodeId = brandString<CanvasNodeId>
const runId = brandString<CanvasRunId>('run-1')

function edge(from: string, output: CanvasOutputPort, to: string, input: CanvasInputPort): CanvasEdge {
  return { from: { nodeId: nodeId(from), port: output }, to: { nodeId: nodeId(to), port: input } }
}

function fixture(): CanvasGraph {
  return parseCanvasGraph({
    revision: 3,
    nodes: [
      { id: 'preview-video', kind: 'preview' },
      { id: 'preview-image', kind: 'preview' },
      { id: 'animate', kind: 'video.from_image', options: { seconds: 5 } },
      { id: 'edit', kind: 'image.edit', modelConfigId: 'image-main', options: { format: 'png' } },
      { id: 'draw', kind: 'image.generate' },
      { id: 'film', kind: 'video.generate' },
      { id: 'photo', kind: 'image.asset', assetId: 'asset-1' },
      { id: 'prompt', kind: 'prompt', text: 'Draw a circle', position: { x: -15.75, y: 120 } },
    ],
    edges: [
      edge('animate', 'video', 'preview-video', 'media'), edge('draw', 'image', 'preview-image', 'media'),
      edge('edit', 'image', 'animate', 'image'), edge('photo', 'image', 'edit', 'image'),
      edge('prompt', 'text', 'draw', 'prompt'), edge('prompt', 'text', 'animate', 'prompt'),
      edge('prompt', 'text', 'edit', 'prompt'), edge('prompt', 'text', 'film', 'prompt'),
    ],
  })
}

function expectIssue(run: () => void, issue: CanvasPlanIssue): void {
  expect(run).toThrow(CanvasPlanError)
  expect(run).toThrow(expect.objectContaining({ name: 'CanvasPlanError', code: 'MEDIA_BAD_REQUEST', issue }))
}

it('plans all four operations in dependency order without putting independent nodes on one chain', () => {
  const graph = fixture()
  const plan = planCanvas(graph, { runId })
  expect(plan).toMatchObject({ runId, revision: 3 })
  expect(plan.steps).toHaveLength(graph.nodes.length)
  expect(plan.steps.map(step => step.node.id)).toEqual([
    'photo', 'prompt', 'draw', 'edit', 'film', 'preview-image', 'animate', 'preview-video',
  ])
  expect(Object.fromEntries(plan.steps.map(step => [step.node.id, step.inputs]))).toEqual({
    photo: {}, prompt: {}, draw: { prompt: 'prompt' }, edit: { image: 'photo', prompt: 'prompt' },
    film: { prompt: 'prompt' }, 'preview-image': { media: 'draw' },
    animate: { image: 'edit', prompt: 'prompt' }, 'preview-video': { media: 'animate' },
  })
  expect(plan.steps.filter(step => step.operationId !== undefined).map(step => step.node.id)).toEqual(['draw', 'edit', 'film', 'animate'])
  expect(plan.steps.find(step => step.node.id === 'photo')?.node).toMatchObject({ assetId: 'asset-1' })
  expect(plan.steps.find(step => step.node.id === 'prompt')?.node).toMatchObject({ text: 'Draw a circle', position: { x: -15.75, y: 120 } })
  expect(plan.steps.find(step => step.node.id === 'edit')?.node).toMatchObject({ modelConfigId: 'image-main', options: { format: 'png' } })
  expect(JSON.parse(JSON.stringify(plan))).toEqual(plan)
})

it('includes only the target and its transitive ancestors, even with an incomplete independent draft', () => {
  const graph = fixture()
  const incomplete = { ...graph, edges: graph.edges.filter(item => item.to.nodeId !== 'film') }
  const plan = planCanvas(incomplete, { runId, targetNodeId: nodeId('preview-video') })
  expect(plan.steps.map(step => step.node.id)).toEqual(['photo', 'prompt', 'edit', 'animate', 'preview-video'])
  expectIssue(() => planCanvas(incomplete, { runId }), 'missing_input')
  expectIssue(() => planCanvas(incomplete, { runId, targetNodeId: nodeId('film') }), 'missing_input')
  expectIssue(() => planCanvas(graph, { runId, targetNodeId: nodeId('absent') }), 'unknown_target')
})

it('uses the same paid operation keys after graph decoding and when selecting a different run scope', () => {
  const graph = fixture()
  const ids = (plan: ReturnType<typeof planCanvas>) => new Map(plan.steps.map(step => [step.node.id, step.operationId]))
  const original = ids(planCanvas(graph, { runId }))
  expect(original.get(nodeId('animate'))).toBe('canvas:5ca366b4a55371484e729a68d436bcc84051807b96067756ce29b6fb33dedf60')
  const reversed = parseCanvasGraph(JSON.parse(JSON.stringify({ ...graph, nodes: graph.nodes.toReversed() })))
  expect(ids(planCanvas(reversed, { runId }))).toEqual(original)
  const selected = ids(planCanvas(graph, { runId, targetNodeId: nodeId('preview-video') }))
  expect(selected.get(nodeId('animate'))).toBe(original.get(nodeId('animate')))
  expect(selected.get(nodeId('edit'))).toBe(original.get(nodeId('edit')))
  expect(original.get(nodeId('draw'))).not.toBe(original.get(nodeId('edit')))
  const rerun = ids(planCanvas(graph, { runId: brandString<CanvasRunId>('run-2') }))
  expect(rerun.get(nodeId('animate'))).not.toBe(original.get(nodeId('animate')))
})

it('snapshots node parameters and coordinates independently of edits to the source objects', () => {
  const prompt = { id: nodeId('prompt'), kind: 'prompt', position: { x: 2, y: 4 }, text: 'before' } satisfies CanvasNode
  const draw = { id: nodeId('draw'), kind: 'image.generate', options: { format: 'png', size: '1024x1024' } } satisfies CanvasNode
  const graph = { revision: 1, nodes: [prompt, draw], edges: [edge('prompt', 'text', 'draw', 'prompt')] }
  const parsed = parseCanvasGraph(graph)
  const plan = planCanvas(graph, { runId })
  prompt.position.x = 9
  prompt.text = 'after'
  draw.options.size = '512x512'
  expect(parsed.nodes[0]).toMatchObject({ text: 'before', position: { x: 2 } })
  expect(plan.steps[0]?.node).toMatchObject({ text: 'before', position: { x: 2 } })
  expect(plan.steps[1]?.node).toMatchObject({ options: { size: '1024x1024' } })
})

it('admits draft revisions but refuses to run missing image or preview inputs', () => {
  const graph = fixture()
  for (const id of ['edit', 'animate', 'preview-video']) {
    const incomplete = parseCanvasGraph({
      ...graph,
      edges: graph.edges.filter(item => item.to.nodeId !== id || item.to.port === 'prompt'),
    })
    expectIssue(() => planCanvas(incomplete, { runId, targetNodeId: nodeId(id) }), 'missing_input')
  }
})

it.each<[CanvasPlanIssue, CanvasEdge]>([
  ['missing_node', edge('absent', 'image', 'edit', 'image')],
  ['missing_node', edge('photo', 'image', 'absent', 'image')],
  ['invalid_output_port', edge('photo', 'video', 'preview-image', 'media')],
  ['invalid_output_port', edge('preview-video', 'video', 'preview-image', 'media')],
  ['invalid_input_port', edge('photo', 'image', 'draw', 'image')],
  ['type_mismatch', edge('photo', 'image', 'draw', 'prompt')],
  ['type_mismatch', edge('prompt', 'text', 'preview-image', 'media')],
  ['type_mismatch', edge('film', 'video', 'edit', 'image')],
  ['multiple_inputs', edge('prompt', 'text', 'edit', 'prompt')],
  ['multiple_inputs', edge('photo', 'image', 'preview-video', 'media')],
])('rejects a connection tagged %s', (issue, invalidEdge) => {
  const graph = fixture()
  const invalid = { ...graph, edges: [...graph.edges, invalidEdge] }
  expectIssue(() => parseCanvasGraph(invalid), issue)
  expectIssue(() => planCanvas(invalid, { runId }), issue)
})

it('rejects duplicate node IDs and cycles even in branches outside selection', () => {
  const graph = fixture()
  const { nodes, edges, revision } = graph
  const run = { runId, targetNodeId: nodeId('draw') }
  const duplicate = { ...graph, nodes: [...nodes, { id: nodeId('draw'), kind: 'preview' } satisfies CanvasNode] }
  expectIssue(() => planCanvas(duplicate, run), 'duplicate_node')
  const cycle = { revision, nodes: [...nodes, { id: nodeId('second-edit'), kind: 'image.edit' } satisfies CanvasNode], edges: [
    ...edges.filter(item => item.to.nodeId !== 'edit' || item.to.port !== 'image'),
    edge('second-edit', 'image', 'edit', 'image'), edge('edit', 'image', 'second-edit', 'image'),
  ] }
  expectIssue(() => parseCanvasGraph(cycle), 'cycle')
  expectIssue(() => planCanvas(cycle, run), 'cycle')
  const self = { ...graph, edges: [
    ...edges.filter(item => item.to.nodeId !== 'edit' || item.to.port !== 'image'), edge('edit', 'image', 'edit', 'image'),
  ] }
  expectIssue(() => planCanvas(self, run), 'cycle')
})

it.each([
  null,
  { revision: -1, nodes: [], edges: [] },
  { revision: 1, nodes: {}, edges: [] },
  { revision: 1, nodes: [{ id: 'source', kind: 'unknown' }], edges: [] },
  { revision: 1, nodes: [{ id: '', kind: 'preview' }], edges: [] },
  { revision: 1, nodes: [{ id: 'source', kind: 'prompt', text: 'prompt', position: { x: Infinity, y: 2 } }], edges: [] },
  { revision: 1, nodes: [{ id: 'source', kind: 'image.asset', assetId: 3 }], edges: [] },
  { revision: 1, nodes: [{ id: 'draw', kind: 'image.generate', options: { format: 'bad' } }], edges: [] },
  { revision: 1, nodes: [], edges: [{ from: { nodeId: 'source', port: 'sound' }, to: { nodeId: 'sink', port: 'media' } }] },
])('rejects malformed graph data: %j', (graph) => {
  expectIssue(() => parseCanvasGraph(graph), 'invalid_graph')
})

it('accepts the node limit and rejects excessive nodes or connections before graph traversal', () => {
  const nodes = Array.from({ length: CANVAS_GRAPH_LIMITS.nodes }, (_, index) => ({
    id: nodeId(`prompt:${index}`), kind: 'prompt', text: 'prompt',
  } satisfies CanvasNode))
  const graph = { revision: 1, nodes, edges: [] }
  expect(planCanvas(parseCanvasGraph(graph), { runId }).steps).toHaveLength(CANVAS_GRAPH_LIMITS.nodes)
  const tooManyNodes = { ...graph, nodes: [...nodes, { id: nodeId('extra'), kind: 'preview' } satisfies CanvasNode] }
  const sampleEdge = edge('prompt:0', 'text', 'absent', 'prompt')
  const tooManyEdges = { ...graph, edges: Array<CanvasEdge>(CANVAS_GRAPH_LIMITS.edges + 1).fill(sampleEdge) }
  expectIssue(() => parseCanvasGraph(tooManyNodes), 'graph_too_large')
  expectIssue(() => parseCanvasGraph(tooManyEdges), 'graph_too_large')
  expectIssue(() => planCanvas(tooManyNodes, { runId }), 'graph_too_large')
  expectIssue(() => planCanvas(tooManyEdges, { runId }), 'graph_too_large')
})
