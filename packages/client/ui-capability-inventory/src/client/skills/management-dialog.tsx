/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Existing dev callbacks require a separate UI migration. */
/** Create, edit, and remove dialogs for the local owner skill inventory. */

import { useId, useRef, useState, type ReactNode } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CapabilityTranslate } from '../locales.ts'
import type { SkillManagementLocaleKey } from './management-locales.ts'
import dialogCss from '../shared/management-dialog.module.css'
import css from './page.module.css'

type Remote = Context['remote']['skillManagement']

/** The independent skill management calls the owning registration supplies. */
export type SkillsManagementActions = Pick<Remote, 'create' | 'open' | 'update'> & { readonly remove: Remote['removeSkill'] }

/** Existing skill identity from the inventory read. */
export type SkillSelection = Parameters<Remote['open']>[0]

type Document = Extract<Awaited<ReturnType<Remote['open']>>, { ok: true }>['value']

/** A selected operation and, for existing skills, its revision-bearing read. */
export type SkillEditRequest = { kind: 'create' } | {
  kind: 'edit' | 'remove'
  selection: SkillSelection
  loaded?: Document
  problem?: SkillManagementLocaleKey
}

/**
 * Convert an operation failure to a localized next action.
 * @param code - stable Remote failure discriminator.
 * @returns the matching localized UI notice key.
 */
export function skillProblem(code: string): SkillManagementLocaleKey {
  switch (code) {
    case 'skillManagement/invalid': return 'skillInvalid'
    case 'skillManagement/not-managed': return 'skillNotManaged'
    case 'skillManagement/conflict': return 'skillConflict'
    case 'skillManagement/owner-only': return 'skillOwnerOnly'
    default: return 'skillIoFailed'
  }
}

interface Props {
  request: SkillEditRequest
  actions: SkillsManagementActions
  t: CapabilityTranslate
  close(): void
  commit(): void
}

/**
 * Render the current operation; pending reads cannot expose mutation controls.
 * @param props - selected operation, Remote calls, and lifecycle callbacks.
 * @returns a focused Modal for the selected skill operation.
 */
export function SkillManagementDialog(props: Props): ReactNode {
  const { request, t, close } = props
  const title = t(request.kind === 'create' ? 'skillCreate' : request.kind === 'edit' ? 'skillEdit' : 'skillRemove')
  if (request.kind !== 'create' && request.loaded === undefined) {
    return (
      <Modal open title={title} closeLabel={t('skillCancel')} onClose={close} className={dialogCss.dialog ?? ''} contentClassName={dialogCss.content ?? ''}>
        {request.problem === undefined ? <p role="status">{t('loading')}</p> : <p role="alert">{t(request.problem)}</p>}
      </Modal>
    )
  }
  return <Editor {...props} title={title} />
}

function Editor({ request, actions, t, title, close, commit }: Props & { title: string }): ReactNode {
  const formId = useId()
  const creating = request.kind === 'create'
  const removing = request.kind === 'remove'
  const [name, setName] = useState(creating ? '' : request.selection.name)
  const [description, setDescription] = useState('')
  const [content, setContent] = useState(creating ? '' : request.loaded?.content ?? '')
  const [pending, setPending] = useState(false)
  const [problem, setProblem] = useState<SkillManagementLocaleKey>()
  const inFlight = useRef(false)
  const blocked = problem !== undefined && problem !== 'skillInvalid' && problem !== 'skillNameConflict'
  const dismiss = (): void => { if (!inFlight.current) close() }
  const submit = async (): Promise<void> => {
    if (inFlight.current || blocked) return
    inFlight.current = true
    setPending(true)
    setProblem(undefined)
    let failure: SkillManagementLocaleKey | undefined
    try {
      if (request.kind === 'create') {
        const result = await actions.create({ name, content: `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n\n${content}` })
        if (!result.ok) failure = result.error.code === 'skillManagement/conflict' ? 'skillNameConflict' : skillProblem(result.error.code)
      } else if (request.loaded !== undefined) {
        const expected = { ...request.selection, revision: request.loaded.revision }
        const result = request.kind === 'edit' ? await actions.update({ ...expected, content }) : await actions.remove(expected)
        if (!result.ok) failure = skillProblem(result.error.code)
      }
    } catch {
      failure = 'skillIoFailed'
    }
    inFlight.current = false
    if (failure === undefined) commit()
    else {
      setPending(false)
      setProblem(failure)
    }
  }
  return (
    <Modal open title={title} closeLabel={t('skillCancel')} onClose={dismiss}
      className={dialogCss.dialog ?? ''} contentClassName={dialogCss.content ?? ''}
      {...creating ? { description: t('skillCreateLocation') } : {}}
      {...removing ? { tone: 'warning' as const } : {}}
      footer={<>
        <Button variant="outline" disabled={pending} onClick={dismiss}>{t('skillCancel')}</Button>
        <Button type="submit" form={formId} variant="primary" disabled={pending || blocked}>
          {pending ? t('skillSaving') : removing ? t('skillRemove') : t('skillSave')}
        </Button>
      </>}
    >
      <form id={formId} className={css.editor} onSubmit={(event) => { event.preventDefault(); void submit() }}>
        {removing ? <p>{t('skillRemovePrompt', { name })}</p> : <fieldset className={css.editorFields} disabled={pending}>
          <label className={css.editorField}>
            <span>{t('skillName')}</span>
            <Input required value={name} readOnly={!creating} maxLength={64}
              onChange={(event) => { setName(event.target.value); if (!blocked) setProblem(undefined) }} />
          </label>
          {creating ? <label className={css.editorField}>
            <span>{t('skillDescription')}</span>
            <Input required value={description}
              onChange={(event) => { setDescription(event.target.value); if (!blocked) setProblem(undefined) }} />
          </label> : null}
          <label className={css.editorField}>
            <span>{t('skillInstructions')}</span>
            <textarea className={css.instructions} rows={9} spellCheck={false} value={content}
              onChange={(event) => { setContent(event.target.value); if (!blocked) setProblem(undefined) }} />
          </label>
        </fieldset>}
        {problem === undefined ? null : <p className={css.editorError} role="alert">{t(problem)}</p>}
      </form>
    </Modal>
  )
}
