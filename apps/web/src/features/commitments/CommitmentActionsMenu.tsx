import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'
import { ChevronDown, Pause, Pencil, Play, Trash2 } from 'lucide-react'

interface CommitmentActionsMenuProps {
  description: string
  active: boolean
  /** Pause/resume is in flight somewhere on the page: the item waits. */
  toggleDisabled: boolean
  onToggleActive: () => void
  onEdit: () => void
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
 * The "Mais ações" menu of a recurring row: pause or resume, edit and delete as
 * visible words. A real menu button: aria-haspopup/aria-expanded on the trigger,
 * role=menu/menuitem inside, arrow/Home/End to move, Escape and an outside
 * click to close, and focus handed back to the trigger.
 */
export default function CommitmentActionsMenu({
  description,
  active,
  toggleDisabled,
  onToggleActive,
  onEdit,
  onDelete,
}: CommitmentActionsMenuProps) {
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
    <div className="commitment-menu" ref={wrapperRef} onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className="btn btn-ghost commitment-menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Mais ações de ${description}`}
        onClick={() => (open ? setOpen(false) : openMenu('first'))}
        onKeyDown={onTriggerKeyDown}
      >
        Mais ações
        <ChevronDown size={16} aria-hidden="true" className="commitment-menu-chevron" />
      </button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={`Ações de ${description}`}
          data-placement="below"
          className="commitment-menu-list"
        >
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="commitment-menu-item"
            disabled={toggleDisabled}
            onClick={() => choose(onToggleActive)}
          >
            {active ? (
              <Pause size={16} aria-hidden="true" />
            ) : (
              <Play size={16} aria-hidden="true" />
            )}
            {active ? 'Pausar' : 'Retomar'}
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="commitment-menu-item"
            onClick={() => choose(onEdit)}
          >
            <Pencil size={16} aria-hidden="true" />
            Editar
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="commitment-menu-item commitment-menu-item-danger"
            onClick={() => choose(onDelete)}
          >
            <Trash2 size={16} aria-hidden="true" />
            Excluir
          </button>
        </div>
      )}
    </div>
  )
}
