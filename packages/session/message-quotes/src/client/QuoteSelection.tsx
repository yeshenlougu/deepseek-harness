/** Quote action rendered through the Chat text-interaction Slot. */
import { useEffect } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import css from './QuoteSelection.module.css'

/** Both areas that offer the quote action: the transcript and a Sidebar tab body. */
type QuoteSurface = 'conversation.chat.text-interaction' | 'sidebar.right.pane.text-interaction'

/**
 * Render the action for a selection admitted by the Quote plugin.
 * @param props - area-local text interaction and standard Session/composer seats.
 * @returns the quote button after a valid selection in a writable conversation.
 */
export function QuoteSelectionAction({ dismiss, readText, readSummary, clearSelection, plainText, inputActions, useSession, t }:
PropsRuntime<QuoteSurface> & PropsLocale<'messageQuotes'>) {
  const enabled = useSession(s => !s.removed && (s.subagent === null
    || s.subagent.address.mode === 'continuable'))
  useEffect(() => {
    if (!enabled) dismiss()
  }, [enabled, dismiss])
  if (!enabled) return null
  return <button type="button" className={css.action} aria-label={t('quote.add')}
    onPointerDown={(event) => { event.preventDefault() }}
    onClick={() => {
      const text = readText()
      if (text === null) { dismiss(); return }
      const inserted = plainText === true
        ? inputActions.insertText(text, inputActions.captureInsertion())
        : inputActions.insertQuote(text, readSummary?.())
      if (!inserted) return
      clearSelection()
      dismiss()
    }}>{t('quote.add')}</button>
}
