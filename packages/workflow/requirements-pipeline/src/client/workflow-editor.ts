/** Shared labels and route edits for the workflow canvas and node inspector. */
import { workNode } from '../graph.ts'
import type { WorkflowDefinition, WorkflowNode, WorkflowRoute } from '../types.ts'
import type { T } from './view.ts'

/** Localized labels for the editor's supported node types. */
export const kinds = {
  start: 'flowStart', agent: 'flowAgent', discussion: 'flowChat', human: 'flowHuman', condition: 'flowCondition',
  split: 'flowSplit', join: 'flowJoin', end: 'flowEnd',
} as const

/** Labels for supported route predicates. */
export const predicates = {
  'has-repository': 'flowRepo', 'has-related': 'flowRelated', 'has-criteria': 'flowCriteria', 'high-priority': 'flowPriority',
} as const

/** Edge labels shared by the port handles and keyboard-accessible destination fields. */
export const ports = { pass: 'flowPass', return: 'flowReturn', yes: 'flowYes', no: 'flowNo', branch: 'flowBranch' } as const

/** Use localized titles for untouched starters and preserve owner labels.
 * @param node - Selected draft or published node.
 * @param t - Pipeline labels.
 * @returns Display name for the node.
 */
export function nodeTitle(node: WorkflowNode, t: T): string {
  if (!node.name.trim()) return t('flowNode')
  if (node.id !== node.name) return node.name
  if (node.id === 'related') return t('flowOne')
  if (node.stage && node.stage === node.id) return t(node.stage)
  return t(kinds[node.kind])
}

/** Get the available outputs for one node type. A split can add multiple branches through its port.
 * @param node - Source of a connection.
 * @returns Available port names in display order.
 */
export function outputPorts(node: WorkflowNode): WorkflowRoute['port'][] {
  if (node.kind === 'end') return []
  if (node.kind === 'split') return ['branch']
  if (node.kind === 'condition') return ['yes', 'no']
  return workNode(node) ? ['pass', 'return'] : ['pass']
}

/** Check allowed destinations for both pointer and form edits.
 * @param node - Target candidate.
 * @param source - Originating node ID.
 * @param port - Selected output.
 * @returns Whether this port can target the candidate.
 */
export function canConnect(node: WorkflowNode, source: string, port: WorkflowRoute['port']): boolean {
  return node.id !== source && node.kind !== 'start' && (port !== 'return' || workNode(node))
}

/** Replace a single destination or append a new split branch, preserving all other branch ordinals.
 * @param graph - Current editor draft.
 * @param route - Connection to set. A blank target removes the connection.
 * @param previous - Target to replace on a split. Omit to add a new branch.
 * @returns Updated connections or the original array if the edit is inapplicable.
 */
export function connect(graph: WorkflowDefinition, route: WorkflowRoute, previous?: string): WorkflowRoute[] {
  const { source, port, target } = route
  const node = graph.nodes.find(value => value.id === source)
  if (!node || !outputPorts(node).includes(port)) return graph.routes
  if (target && !graph.nodes.some(value => value.id === target && canConnect(value, source, port))) return graph.routes
  const matches = (entry: WorkflowRoute) => entry.source === source && entry.port === port
  if (graph.routes.some(entry => matches(entry) && entry.target === target)) return graph.routes
  const index = graph.routes.findIndex(entry => matches(entry) && (port !== 'branch' || entry.target === previous))
  if (index < 0) return target ? [...graph.routes, route] : graph.routes
  return target ? graph.routes.with(index, route) : graph.routes.toSpliced(index, 1)
}
