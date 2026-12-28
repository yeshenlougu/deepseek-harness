/** Inline preview and owner editing of one archived Markdown document. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ComponentProps } from 'react'
import type { RequirementId } from '../types.ts'
import { workflowDocumentLimit } from '../workflow-documents.ts'
import type { ArchivedDocument } from '../workflow-documents.ts'
import { DocumentHistory } from './document-history.tsx'
import { usePipelineAction } from './view.ts'
import type { Commands, T } from './view.ts'
import css from './board.module.css'

type Draft = { original: string | null; markdown: string }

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
  const [body, setBody] = useState<string | null>()
  const [readFailed, setReadFailed] = useState(false)
  const [saved, setSaved] = useState(false)
  const [attempt, retry] = useState(0)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const { action, busy, failure, clearFailure } = usePipelineAction(t)
  const { runId, nodeId } = document
  const { readDocument, saveDocument } = commands
  const editing = draft !== undefined && !preview && !readOnly
  useEffect(() => { if (active && editing) textarea.current?.focus() }, [active, editing])
  useEffect(() => {
    if (!active || busy || draft !== undefined) return
    let cancelled = false
    void readDocument(item, nodeId, runId).then((reply) => {
      if (cancelled) return
      setReadFailed(!reply.ok)
      setBody(reply.ok ? reply.value : undefined)
    }, () => { if (!cancelled) { setReadFailed(true); setBody(undefined) } })
    return () => { cancelled = true }
  }, [active, attempt, busy, draft, item, nodeId, readDocument, runId, document.revision])
  const markdown = draft?.markdown ?? body
  const edit = useCallback(() => {
    if (body === undefined) return
    setDraft({ original: body, markdown: body ?? '' })
    setPreview(false)
    setSaved(false)
    clearFailure()
  }, [body, clearFailure])
  const togglePreview = useCallback(() => { setPreview(value => !value) }, [])
  const cancel = useCallback(() => { setDraft(undefined); setBody(undefined); clearFailure() }, [clearFailure])
  const retryRead = useCallback(() => { setReadFailed(false); retry(value => value + 1) }, [])
  const save = useCallback(() => {
    if (!draft) return
    action(() => saveDocument(item, nodeId, runId, draft.original, draft.markdown), () => {
      setBody(draft.markdown)
      setSaved(true)
      setDraft(undefined)
    })
  }, [action, draft, item, nodeId, runId, saveDocument])
  if (!active) return null
  return <>
    <header className={css.documentToolbar}>
      <code>{document.fileName}</code>
      {draft === undefined && typeof body === 'string' && <div className={css.documentActions}>
        <DocumentHistory item={item} file={document} current={body} commands={commands} t={t} />
      </div>}
      {!readOnly && <div className={css.documentActions}>
        {draft === undefined && <Button size="sm" variant="outline" disabled={body === undefined} onClick={edit}>{t('boardEditDocument')}</Button>}
        {draft !== undefined && <>
          <Button size="sm" variant="outline" disabled={busy} onClick={togglePreview}>
            {t(preview ? 'boardEditDocument' : 'boardPreviewDocument')}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={cancel}>{t('cancel')}</Button>
          <Button variant="primary" size="sm" disabled={busy || !draft.markdown.trim() || draft.markdown === (draft.original ?? '')} onClick={save}>
            {t('boardSaveDocument')}
          </Button>
        </>}
      </div>}
    </header>
    {editing && <label className={css.documentSource}>
      {t('boardDocumentSource')}
      <textarea ref={textarea} rows={8} maxLength={workflowDocumentLimit} value={draft.markdown} disabled={busy}
        onChange={(event) => { setDraft({ ...draft, markdown: event.currentTarget.value }) }} />
    </label>}
    {!editing && <div className={css.documentMarkdown}>
      {readFailed && <div className={css.documentActions}>
        <p role="alert">{t('boardDocumentReadFailed')}</p><Button size="sm" variant="outline" onClick={retryRead}>{t('retry')}</Button>
      </div>}
      {!readFailed && markdown === undefined && <p role="status">{t('boardDocumentLoading')}</p>}
      {markdown === null && <p>{t('boardDocumentMissing')}</p>}
      {typeof markdown === 'string' && (markdown.trim() ? <MarkdownText text={markdown} labels={labels} omitHtml /> : <p>{t('boardDocumentEmpty')}</p>)}
    </div>}
    {failure && <p className={css.documentFeedback} role="alert">{failure}</p>}
    {saved && <p className={css.documentFeedback} role="status">{t('boardDocumentSaved')}</p>}
  </>
}
