/** Sidebar glyphs for the two capability panels; the sidebar owns the button, label, and selection. */

import type { ReactNode } from 'react'
import { IconRemoteConnectionOutlineRegular, IconSparkleRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/**
 * Render the MCP servers glyph at the size the sidebar asks for.
 * @param props - the sidebar's icon share.
 * @returns the icon element.
 */
export function McpPanelIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return <IconRemoteConnectionOutlineRegular size={size} />
}

/**
 * Render the skills glyph at the size the sidebar asks for.
 * @param props - the sidebar's icon share.
 * @returns the icon element.
 */
export function SkillsPanelIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return <IconSparkleRegular size={size} />
}
