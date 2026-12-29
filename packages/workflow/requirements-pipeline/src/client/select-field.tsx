/** Labeled pipeline field backed by the shared, portaled selection menu. */
import { useCallback, useEffect, useId, useState } from 'react'
import type { KeyboardEvent, Ref } from 'react'
import { Button, IconChevronDownOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { T } from './view.ts'
import css from './select-field.module.css'

const visibleRows = 8

/** Use a primitive choice as both the menu key and its typed value.
 * @param value - Stored value for this choice.
 * @param label - Localized text for the menu and trigger.
 * @returns An item for a pipeline selection field.
 */
export function selectItem<Value extends string | number>(value: Value, label: string) {
  return { id: String(value), label, value }
}

/** Choose an item by stable ID, including inside scrollable dialogs.
 * @param props - Localized caption, available choices, current ID, fallback text and selection handler.
 * @returns A menu trigger and the selected label or placeholder.
 */
export function SelectField<Value>({
  label, items, selectedId, placeholder, disabled, change, className, compact, hideLabel, triggerRef, modalAutofocus, t,
}: {
  className?: string | undefined
  compact?: boolean
  hideLabel?: boolean
  triggerRef?: Ref<HTMLButtonElement>
  modalAutofocus?: boolean
  label: string
  t: T
  items: readonly { id: string; label: string; value: Value }[]
  selectedId: string | undefined
  placeholder?: string
  disabled?: boolean | undefined
  change: (value: Value) => void
}) {
  const [query, setQuery] = useState<string>()
  const id = useId()
  const close = useCallback(() => { setQuery(undefined) }, [])
  const toggle = useCallback(() => { setQuery(current => current === undefined ? '' : undefined) }, [])
  const locked = disabled || !items.length
  useEffect(() => { if (locked) close() }, [close, locked])
  const openWithArrow = useCallback((event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    setQuery('')
  }, [])
  const select = useCallback((key: string) => {
    close()
    const next = items.find(item => item.id === key)
    if (!disabled && next && key !== selectedId) change(next.value)
  }, [change, close, disabled, items, selectedId])
  const selected = items.find(item => item.id === selectedId)
  const text = selected?.label ?? placeholder ?? label
  const expanded = query !== undefined && !locked
  const search = expanded && items.length > visibleRows ? {
    label: t('searchOptions'), clearLabel: t('clearSearch'), value: query, onChange: setQuery, emptyMessage: t('noOptions'),
    skipAutoFocusOnTouch: true,
  } : undefined
  const filter = search?.value.trim().toLowerCase()
  const options = filter ? items.filter(item => item.label.toLowerCase().includes(filter)) : items
  const rows = expanded ? options.map(item => ({ id: item.id, label: <span className={css.option}>{item.label}</span> })) : []
  return <div className={[css.field, className].join(' ')} data-compact={compact}>
    {!hideLabel && <span id={id}>{label}</span>}
    <Menu open={expanded} onClose={close} portal autoFocus minWidthFromAnchor maxVisibleRows={visibleRows}
      search={search} listClassName={search ? css.searchMenu : undefined} items={rows} selectedId={selectedId} onSelect={select}
      anchor={<Button ref={triggerRef} variant="outline" size={compact ? 'sm' : 'md'} className={css.choice}
        data-modal-autofocus={modalAutofocus || undefined} aria-haspopup="menu" aria-expanded={expanded}
        aria-label={hideLabel ? (label === text ? label : label + ' ' + text) : undefined}
        aria-labelledby={hideLabel ? undefined : id + ' ' + id + '-value'}
        disabled={locked} onClick={toggle} onKeyDown={openWithArrow}>
        <span id={id + '-value'}>{text}</span>
        <IconChevronDownOutlineRegular />
      </Button>} />
  </div>
}
