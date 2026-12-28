/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Revision controls capture the selected file. */
/** On-demand document history, Markdown download and bounded comparison. */
import { useMemo, useState } from 'react'
import { diffLines } from 'diff'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { DocumentVersion, RequirementId } from '../types.ts'
import type { ArchivedDocument } from '../workflow-documents.ts'
import { usePipelineAction } from './view.ts'
import type { Commands, T } from './view.ts'
import css from './board.module.css'
import page from './page.module.css'

function download(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.download = fileName
  link.href = url
  link.click()
  setTimeout(() => { URL.revokeObjectURL(url) }, 0)
}

/** Fetch historical revisions only when the owner opens the history dialog.
 * @param props - Archive coordinates and currently displayed Markdown.
 * @returns Download and comparison controls.
 */
export function DocumentHistory({ item, file, current, commands, t }: {
  item: RequirementId
  file: ArchivedDocument
  current: string
  commands: Commands
  t: T
}) {
  const [history, setHistory] = useState<DocumentVersion[]>()
  const [selected, setSelected] = useState<{ revision: DocumentVersion; body: string }>()
  const [compare, setCompare] = useState(false)
  const { action, failure, busy, clearFailure } = usePipelineAction(t)
  const changes = useMemo(() => selected && compare ? diffLines(selected.body, current, { maxEditLength: 2_000 }) : undefined,
    [compare, current, selected])
  const close = () => { setSelected(undefined); setHistory(undefined); clearFailure() }
  return <>
    <Button size="sm" variant="outline" onClick={() => { download(file.fileName, current) }}>{t('docDownload')}</Button>
    <Button size="sm" variant="outline" disabled={busy} onClick={() => {
      action(() => commands.documentHistory(item, file.nodeId), setHistory)
    }}>{t('docVersions')}</Button>
    {history && <Modal open onClose={close} title={t('docVersions')} description={file.fileName} closeLabel={t('close')}
      className={css.detailDialog ?? ''} contentClassName={css.reasonContent ?? ''}>
      <div className={css.review}>
        {history.length ? history.toReversed().map((entry, index) => <Button size="sm" variant="outline" key={entry.id}
          aria-pressed={selected?.revision.id === entry.id} disabled={busy} onClick={() => {
            action(() => commands.documentRevision(item, entry.runId, entry.nodeId, entry.id), (body) => {
              setSelected({ revision: entry, body })
              setCompare(false)
            })
          }}>
          {t('roleVersion', { version: history.length - index })} · {t(entry.author === 'owner' ? 'docAuthorOwner' : 'docAuthorAgent')}
          {' · '}{new Date(entry.at).toLocaleString()}
        </Button>) : <p>{t('boardDocumentMissing')}</p>}
        {selected && <>
          <div className={css.reviewActions}>
            <Button size="sm" variant="outline" onClick={() => { download(selected.revision.fileName, selected.body) }}>{t('docDownload')}</Button>
            <Button size="sm" variant="outline" aria-pressed={compare} onClick={() => { setCompare(!compare) }}>{t('docCompare')}</Button>
          </div>
          {compare && !changes && <p>{t('docDiffLimit')}</p>}
          <pre className={page.output}>{compare ? changes?.map((change, index) => {
            if (change.added) return <ins key={index}>{change.value}</ins>
            if (change.removed) return <del key={index}>{change.value}</del>
            return <span key={index}>{change.value}</span>
          }) : selected.body}</pre>
        </>}
        {failure && <p className={page.notice} role="alert">{failure}</p>}
      </div>
    </Modal>}
    {!history && failure && <p className={page.notice} role="alert">{failure}</p>}
  </>
}
