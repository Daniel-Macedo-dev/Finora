import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import { Archive, ArchiveRestore, Ellipsis, Trash2 } from 'lucide-react'

interface AccountActionsMenuProps {
  accountName: string
  /** Also the id of the trigger, so a list can hand focus back to this row. */
  triggerId: string
  archived: boolean
  /** An archive or restore is in flight for this row: that item waits. */
  archiveDisabled: boolean
  onToggleArchive: () => void
  onDelete: () => void
}

/** Room kept between the menu and the edge of what is visible. */
const EDGE_GAP = 8

/**
 * The part of the window not covered by the app shell's own fixed bars: the
 * sticky page header on top and the phone tab bar at the bottom. A menu that
 * opened under either would be cut off even though the window has room.
 */
function visibleBand(): { top: number; bottom: number } {
  let top = 0
  let bottom = window.innerHeight
  const header = document.querySelector('.shell-header')
  if (header && header.getClientRects().length > 0) {
    top = Math.max(top, header.getBoundingClientRect().bottom)
  }
  const tabbar = document.querySelector('.tabbar')
  if (tabbar && tabbar.getClientRects().length > 0) {
    bottom = Math.min(bottom, tabbar.getBoundingClientRect().top)
  }
  return { top, bottom }
}

/**
 * "Mais ações" of an account row: archive or restore, and delete, as visible
 * words (the row keeps "Editar" on its own). A real menu button:
 * aria-haspopup/aria-expanded on the trigger, role=menu/menuitem inside,
 * arrow/Home/End to move, Escape and an outside click to close, and focus handed
 * back to the trigger. The same pattern as the recurring-entries menu.
 */
export default function AccountActionsMenu({
  accountName,
  triggerId,
  archived,
  archiveDisabled,
  onToggleArchive,
  onDelete,
}: AccountActionsMenuProps) {
  const menuId = useId()
  const [open, setOpen] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  // Where focus lands when the menu opens: the first item, or the last when it
  // is opened with the up arrow.
  const entry = useRef<'first' | 'last'>('first')

  const items = useCallback(
    () =>
      Array.from(
        menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ??
          [],
      ),
    [],
  )

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false)
    if (returnFocus) {
      triggerRef.current?.focus()
    }
  }, [])

  // Flip above the trigger when there is no room below it: never clipped by the
  // window edge. Measured before paint, so there is no frame at the wrong spot.
  useLayoutEffect(() => {
    const menu = menuRef.current
    const trigger = triggerRef.current
    if (!open || !menu || !trigger) {
      return
    }
    const triggerBox = trigger.getBoundingClientRect()
    const needed = menu.offsetHeight + EDGE_GAP
    const { top, bottom } = visibleBand()
    const spaceBelow = bottom - triggerBox.bottom
    const spaceAbove = triggerBox.top - top
    // Written on the node, not into state: the menu is measured once per
    // opening and the answer only picks a CSS rule.
    menu.dataset.placement = spaceBelow < needed && spaceAbove > spaceBelow ? 'above' : 'below'
  }, [open])

  useEffect(() => {
    if (!open) {
      return
    }
    const list = items()
    const target = entry.current === 'last' ? list[list.length - 1] : list[0]
    target?.focus()
  }, [open, items])

  useEffect(() => {
    if (!open) {
      return
    }
    function onPointerDown(event: PointerEvent) {
      if (!wrapperRef.current?.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  function openMenu(from: 'first' | 'last') {
    entry.current = from
    setOpen(true)
  }

  function onTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (open) {
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      openMenu('first')
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      openMenu('last')
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!open) {
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    }
    if (event.key === 'Tab') {
      // Focus moves on by itself; the menu just gets out of the way.
      setOpen(false)
      return
    }
    if (!menuRef.current?.contains(event.target as Node)) {
      return
    }
    const list = items()
    if (list.length === 0) {
      return
    }
    const current = list.indexOf(document.activeElement as HTMLButtonElement)
    let next: number | null = null
    if (event.key === 'ArrowDown') {
      next = (current + 1) % list.length
    } else if (event.key === 'ArrowUp') {
      next = (current - 1 + list.length) % list.length
    } else if (event.key === 'Home') {
      next = 0
    } else if (event.key === 'End') {
      next = list.length - 1
    }
    if (next !== null) {
      event.preventDefault()
      list[next].focus()
    }
  }

  // Focus goes back to the trigger first: a dialog opened by the item remembers
  // the focused element as the one to return to when it closes.
  function choose(action: () => void) {
    close(true)
    action()
  }

  return (
    <div className="account-menu" ref={wrapperRef} onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className="btn btn-ghost btn-icon account-menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Mais ações de ${accountName}`}
        onClick={() => (open ? setOpen(false) : openMenu('first'))}
        onKeyDown={onTriggerKeyDown}
      >
        <Ellipsis size={20} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={`Ações de ${accountName}`}
          data-placement="below"
          className="account-menu-list"
        >
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="account-menu-item"
            disabled={archiveDisabled}
            onClick={() => choose(onToggleArchive)}
          >
            {archived ? (
              <ArchiveRestore size={18} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Archive size={18} strokeWidth={1.75} aria-hidden="true" />
            )}
            {archived ? 'Desarquivar' : 'Arquivar'}
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="account-menu-item account-menu-item-danger"
            onClick={() => choose(onDelete)}
          >
            <Trash2 size={18} strokeWidth={1.75} aria-hidden="true" />
            Excluir
          </button>
        </div>
      )}
    </div>
  )
}
