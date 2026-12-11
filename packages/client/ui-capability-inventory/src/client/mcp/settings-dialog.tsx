/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** MCP Settings dialogs preserve the captured revision and draft until the operation settles. */
import { useId, useRef, useState, type ReactNode } from 'react'
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CapabilityTranslate } from '../locales.ts'
import { buildMcpEdit, readMcpDraft, type McpEditProblem, type McpEditRequest, type McpServerDraft, type McpSettingsOperations, type McpSettingsRead } from './settings.ts'
import chrome from '../shared/management-dialog.module.css'
import css from './page.module.css'

type DialogProps = Pick<McpSettingsOperations, 'writeSettings'> & {
  request: McpEditRequest
  knownNames: readonly string[]
  close: () => void
  committed: () => void
  t: CapabilityTranslate
}

/**
 * Show a Settings action after reading the current profile, or explain a blocked action.
 * @param props - action, revision read, names, and dialog callbacks.
 * @returns the open dialog.
 */
export function McpSettingsDialog({ result, request, knownNames, writeSettings, close, committed, t }: DialogProps & {
  result?: McpSettingsRead | undefined
}): ReactNode {
  const id = useId()
  const [changes, setDraft] = useState<McpServerDraft>()
  const [alternate, setAlternate] = useState<McpServerDraft>()
  const [writeProblem, setProblem] = useState<McpEditProblem>()
  const [saving, setSaving] = useState(false)
  const [revealed, setRevealed] = useState(request.kind !== 'edit')
  const inFlight = useRef(false)
  const view = result !== undefined && 'view' in result ? result.view : undefined
  const read = view === undefined ? result : readMcpDraft(view, request)
  const source = read !== undefined && 'draft' in read ? read : undefined
  const draft = changes ?? source?.draft
  const problem = read !== undefined && 'problem' in read ? read.problem : writeProblem
  const blocked = problem === 'mcpSettingsConflict' || problem === 'mcpSettingsUnknown'
  const toggle = source === undefined ? 'panelMcp' : source.enabled ? 'mcpDisable' : 'mcpEnable'
  const title = t(request.kind === 'add' ? 'mcpAdd' : request.kind === 'edit' ? 'mcpEdit'
    : request.kind === 'remove' ? 'mcpRemove' : toggle)
  const confirmation = request.kind === 'remove' ? t('mcpRemoveConfirm', { name: request.name })
    : request.kind === 'toggle' && source !== undefined
      ? t(source.enabled ? 'mcpDisableConfirm' : 'mcpEnableConfirm', { name: request.name }) : undefined
  const submit = async (): Promise<void> => {
    if (inFlight.current || blocked || view === undefined || source === undefined || draft === undefined) return
    const edit = buildMcpEdit(view, request, source, draft, knownNames)
    if ('problem' in edit) {
      setProblem(edit.problem)
      return
    }
    if (edit.ops.length === 0) {
      close()
      return
    }
    inFlight.current = true
    setSaving(true)
    setProblem(undefined)
    const failure = await writeSettings(edit.ops, view.revision)
    inFlight.current = false
    if (failure === undefined) committed()
    else {
      setSaving(false)
      setProblem(failure)
    }
  }
  const dismiss = (): void => { if (!inFlight.current) close() }
  const change = <K extends keyof McpServerDraft>(key: K, value: McpServerDraft[K]): void => {
    if (draft !== undefined) setDraft({ ...draft, [key]: value })
    setProblem(undefined)
  }
  const newServer = request.kind === 'add'
  const stdio = draft?.transport === 'stdio'
  const varsLabel = t(stdio ? 'mcpEnv' : 'mcpHeaders')
  return (
    <Modal
      open title={result === undefined ? t('panelMcp') : title} closeLabel={t('mcpCancel')} onClose={dismiss}
      className={chrome.dialog as string} contentClassName={chrome.content as string}
      {...request.kind === 'remove' ? { tone: 'warning' as const } : {}}
      footer={draft === undefined || !revealed ? undefined : (
        <>
          <Button variant="outline" disabled={saving} onClick={dismiss}>{t('mcpCancel')}</Button>
          <Button type="submit" form={id} variant="primary" disabled={saving || blocked}>
            {saving ? t('mcpSaving') : confirmation === undefined ? t('mcpSave') : title}
          </Button>
        </>
      )}
    >
      {draft === undefined ? (problem === undefined
        ? <p role="status">{t('loading')}</p>
        : <p role="alert">{t(problem)}</p>) : !revealed ? (
        <Button variant="outline" onClick={() => { setRevealed(true) }}>{t('mcpReveal')}</Button>
      ) : (
        <form id={id} className={css.editor} onSubmit={(event) => { event.preventDefault(); void submit() }}>
          {confirmation === undefined ? (
            <fieldset className={css.editorFields} disabled={saving || blocked}>
              <label className={css.editorField}>
                <span>{t('mcpName')}</span>
                <Input value={draft.name} readOnly={!newServer} onChange={(event) => { change('name', event.target.value) }} />
              </label>
              <label className={css.editorField}>
                <span>{t('transport')}</span>
                <select className={css.editorControl} value={draft.transport} disabled={!newServer} onChange={(event) => {
                  const transport = event.target.value === 'stdio' ? 'stdio' : 'streamable-http'
                  setDraft({ ...(alternate ?? { ...draft, endpoint: '', variables: '{}' }), transport, name: draft.name })
                  setAlternate(draft)
                  setProblem(undefined)
                }}>
                  <option value="streamable-http">{t('mcpHttpTransport')}</option>
                  <option value="stdio">{t('mcpStdioTransport')}</option>
                </select>
              </label>
              <label className={css.editorField}>
                <span>{t(stdio ? 'mcpCommand' : 'mcpUrl')}</span>
                <Input value={draft.endpoint} spellCheck={false} onChange={(event) => { change('endpoint', event.target.value) }} />
              </label>
              {stdio ? (
                <>
                  <label className={css.editorField}>
                    <span>{t('mcpArgs')}</span>
                    <Input value={draft.args} spellCheck={false} onChange={(event) => { change('args', event.target.value) }} />
                  </label>
                  <label className={css.editorField}>
                    <span>{t('mcpCwd')}</span>
                    <Input value={draft.cwd} spellCheck={false} onChange={(event) => { change('cwd', event.target.value) }} />
                  </label>
                </>
              ) : null}
              <label className={css.editorField}>
                <span>{varsLabel}</span>
                <textarea className={css.editorControl} value={draft.variables} spellCheck={false} rows={3} onChange={(event) => { change('variables', event.target.value) }} />
              </label>
            </fieldset>
          ) : <p className={css.editorMessage}>{confirmation}</p>}
          {problem === undefined ? null : <p className={css.editorError} role="alert">{t(problem)}</p>}
        </form>
      )}
    </Modal>
  )
}
