import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { MoreHorizontal } from 'lucide-react'

export interface RowAction {
  /** What the item says on screen. */
  label: string
  /** The accessible name when the row has to be named too ("Editar observação de Loja"). */
  accessibleName?: string
  danger?: boolean
  onSelect: () => void
}

interface Props {
  /** Names the button and the menu: "Ações da observação de Loja". */
  label: string
  actions: RowAction[]
}

/**
 * The one menu of a row: a button that opens a short list of actions.
 *
 * <p>Menu-button pattern: the button says it opens a menu (`aria-haspopup`) and
 * whether it is open (`aria-expanded`); Enter, Space and the arrow keys open it
 * and move into the items; the arrows, Home and End move between them; Escape
 * closes it and gives the focus back to the button; Tab closes it and moves on.
 * A click or a press outside closes it. Choosing an item hands the focus to the
 * button before acting, so a dialog the action opens returns to a control that
 * still exists when it closes.
 */
export default function RowActionsMenu({ label, actions }: Props) {
  const [open, setOpen] = useState(false)
  // Which item takes the focus when the menu opens; null until it is asked to.
  const [entry, setEntry] = useState<number | null>(null)
  const menuId = useId()
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const items = useRef<Array<HTMLButtonElement | null>>([])

  useEffect(() => {
    if (open && entry !== null) items.current[entry]?.focus()
  }, [open, entry])

  useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  function openAt(index: number) {
    setEntry(index)
    setOpen(true)
  }

  function close(returnFocus: boolean) {
    setOpen(false)
    setEntry(null)
    if (returnFocus) button.current?.focus()
  }

  function onButtonKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      openAt(0)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      openAt(actions.length - 1)
    }
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    const current = items.current.findIndex((item) => item === document.activeElement)
    const last = actions.length - 1
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        items.current[current >= last ? 0 : current + 1]?.focus()
        break
      case 'ArrowUp':
        event.preventDefault()
        items.current[current <= 0 ? last : current - 1]?.focus()
        break
      case 'Home':
        event.preventDefault()
        items.current[0]?.focus()
        break
      case 'End':
        event.preventDefault()
        items.current[last]?.focus()
        break
      case 'Escape':
        // The page behind has its own Escape (dialogs): this one is only the menu's.
        event.preventDefault()
        event.stopPropagation()
        close(true)
        break
      case 'Tab':
        // No preventDefault: the focus goes to the button first, so Tab leaves from there.
        close(true)
        break
    }
  }

  return (
    <div className="row-menu" ref={root}>
      <button
        ref={button}
        type="button"
        className="btn btn-ghost btn-icon row-menu-button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close(false) : openAt(0))}
        onKeyDown={onButtonKeyDown}
      >
        <MoreHorizontal size={18} aria-hidden="true" />
      </button>
      {open && (
        <ul id={menuId} role="menu" aria-label={label} className="row-menu-list" onKeyDown={onMenuKeyDown}>
          {actions.map((action, index) => (
            <li key={action.label} role="none">
              <button
                ref={(element) => {
                  items.current[index] = element
                }}
                type="button"
                role="menuitem"
                tabIndex={-1}
                aria-label={action.accessibleName}
                className={`row-menu-item${action.danger ? ' row-menu-item-danger' : ''}`}
                onClick={() => {
                  button.current?.focus()
                  setOpen(false)
                  setEntry(null)
                  action.onSelect()
                }}
              >
                {action.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
