/** Labeled pipeline field backed by the shared, portaled selection menu. */
import { useCallback, useId, useState } from 'react'
import { Button, IconChevronDownOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './select-field.module.css'

/** Choose an item by stable ID, including inside scrollable dialogs.
 * @param props - Localized caption, available choices, current ID, fallback text and selection handler.
 * @returns A menu trigger and the selected label or placeholder.
 */
export function SelectField<Value>({ label, items, selectedId, placeholder, disabled, change }: {
  label: string
  items: readonly { id: string; label: string; value: Value }[]
  selectedId: string | undefined
  placeholder: string
  disabled: boolean
  change: (value: Value) => void
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const close = useCallback(() => { setOpen(false) }, [])
  const toggle = useCallback(() => { setOpen(current => !current) }, [])
  const select = useCallback((key: string) => {
    close()
    const next = items.find(item => item.id === key)
    if (next && key !== selectedId) change(next.value)
  }, [change, close, items, selectedId])
  const selected = items.find(item => item.id === selectedId)
  const expanded = open && !disabled && items.length > 0
  return <div className={css.field}>
    <span id={id}>{label}</span>
    <Menu open={expanded} onClose={close} portal autoFocus minWidthFromAnchor maxVisibleRows={8}
      items={items} selectedId={selectedId} onSelect={select}
      anchor={<Button variant="outline" className={css.choice} aria-haspopup="menu" aria-expanded={expanded}
        aria-labelledby={id + ' ' + id + '-value'} disabled={disabled || !items.length} onClick={toggle}>
        <span id={id + '-value'}>{selected?.label ?? placeholder}</span>
        <IconChevronDownOutlineRegular />
      </Button>} />
  </div>
}
