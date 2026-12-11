/** The Settings navigation entry that leaves Settings for one capability panel. */

import { useEffect, type ReactNode } from 'react'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the `settings.section` declaration this entry registers into.
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'

/** What a settings entry receives from the panel it opens. */
export interface SettingsLinkInjected {
  /** Select the capability panel in the main column. */
  readonly open: () => void
}

/** Full component props assembled by the settings shell. */
export type SettingsLinkProps = PropsRuntime<'settings.section'> & InjectFace<SettingsLinkInjected>

/**
 * Selecting the entry closes Settings and opens its panel; the entry has no page of its own.
 * @param props - the shell's leave action and the injected navigation.
 * @returns nothing; the entry renders no content.
 */
export function SettingsLink({ close, open }: SettingsLinkProps): ReactNode {
  // Mounting is the selection: the shell mounts a page only when its navigation entry is chosen.
  useEffect(() => {
    close()
    open()
  }, [close, open])
  return null
}
