/** Inline preview and owner editing of one archived Markdown document. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ComponentProps } from 'react'
import type { RequirementId } from '../types.ts'
import { workflowDocumentLimit } from '../workflow-documents.ts'
import type { ArchivedDocument } from '../workflow-documents.ts'
import { usePipelineAction } from './view.ts'
import type { Commands, T } from './view.ts'
import css from './board.module.css'

type Draft = { original: ArchivedDocument; markdown: string }

/** Render the document preview and let owners save a Markdown edit in place.
 * @param props - Current archive, tab visibility, owner commands, and localized strings.
 * @returns The current document panel contents.
 */
export function DocumentEditor({ document, active, item, commands, readOnly, labels, t }: {
  document: ArchivedDocument
  active: boolean
  item: RequirementId
  commands: Commands
  readOnly: boolean
  labels: ComponentProps<typeof MarkdownText>['labels']
  t: T
}) {
  const [draft, setDraft] = useState<Draft>()
  const [preview, setPreview] = useState(false)
  const [saved, setSaved] = useState<Draft>()
  const textarea = useRef<HTMLTextAreaElement>(null)
  const { action, busy, failure, clearFailure } = usePipelineAction(t)
  const editing = draft !== undefined && !preview && !readOnly
  useEffect(() => { if (active && editing) textarea.current?.focus() }, [active, editing])
  const committed = saved?.original.runId === document.runId
    && (saved.original.markdown === document.markdown || saved.markdown === document.markdown) ? saved : undefined
  const markdown = draft?.markdown ?? committed?.markdown ?? document.markdown
  const edit = useCallback(() => {
    setDraft({ original: { ...document, markdown }, markdown })
    setPreview(false)
    setSaved(undefined)
    clearFailure()
  }, [document, markdown, clearFailure])
  const togglePreview = useCallback(() => { setPreview(value => !value) }, [])
  const cancel = useCallback(() => { setDraft(undefined); clearFailure() }, [clearFailure])
  const save = useCallback(() => {
    if (!draft) return
    const saveDraft = () => commands.saveDocument(item, document.nodeId, draft.original.runId, draft.original.markdown, draft.markdown)
    action(saveDraft, () => {
      setSaved(draft)
      setDraft(undefined)
    })
  }, [action, commands, document.nodeId, draft, item])
  if (!active) return null
  return <>
    <header className={css.documentToolbar}>
      <code>{document.fileName}</code>
      {!readOnly && <div className={css.documentActions}>
        {draft === undefined ? <Button size="sm" variant="outline" onClick={edit}>{t('boardEditDocument')}</Button> : <>
          <Button size="sm" variant="outline" disabled={busy} onClick={togglePreview}>
            {t(preview ? 'boardEditDocument' : 'boardPreviewDocument')}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={cancel}>{t('cancel')}</Button>
          <Button variant="primary" size="sm" disabled={busy || draft.markdown === draft.original.markdown} onClick={save}>
            {t('boardSaveDocument')}
          </Button>
        </>}
      </div>}
    </header>
    {editing ? <label className={css.documentSource}>
      {t('boardDocumentSource')}
      <textarea ref={textarea} rows={8} maxLength={workflowDocumentLimit} value={draft.markdown} disabled={busy}
        onChange={(event) => { setDraft({ ...draft, markdown: event.currentTarget.value }) }} />
    </label> : <div className={css.documentMarkdown}>
      {markdown.trim() ? <MarkdownText text={markdown} labels={labels} omitHtml /> : <p>{t('boardDocumentEmpty')}</p>}
    </div>}
    {failure && <p className={css.documentFeedback} role="alert">{failure}</p>}
    {committed && <p className={css.documentFeedback} role="status">{t('boardDocumentSaved')}</p>}
  </>
}
