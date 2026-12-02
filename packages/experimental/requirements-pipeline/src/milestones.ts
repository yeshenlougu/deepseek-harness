/** Stage definitions shared by the workflow and its milestone view. */

/** The primary path, with rework branching back into audit. */
export const primaryMilestones = ['analysis', 'design', 'development', 'audit', 'acceptance', 'done'] as const

/** Milestones that may start and advance without owner confirmation. */
export const automaticMilestones = ['analysis', 'development', 'audit', 'rework'] as const
