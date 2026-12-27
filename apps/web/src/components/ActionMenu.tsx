import { useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import './ActionMenu.css'

export interface ActionMenuItem {
  label: string
  /** Only when the item has to say more than it shows ("Editar observação de Loja"). */
  accessibleName?: string
  icon?: ReactNode
  danger?: boolean
  /** A rule above the item, setting it apart from the ones before it. */
  divided?: boolean
  disabled?: boolean
  /** Makes the item a link to this route. */
  to?: string
  onSelect?: () => void
}

interface ActionMenuProps {
  /** The accessible name of the open menu. */
  label: string
  /** The button that opens it, with its own name and look. */
  trigger: ReactElement
  items: ActionMenuItem[]
  /** A page's own look for the open menu. */
  className?: string
}

/** Room kept between the menu and the edge of what is visible. */
const EDGE_GAP = 8

/**
 * The margins the menu must stay out of: the window edges, plus the app shell's
 * fixed bars (page header on top, phone tab bar at the bottom).
 */
function visibleMargins() {
  const shown = (selector: string) => {
    const element = document.querySelector(selector)
    return element && element.getClientRects().length > 0 ? element.getBoundingClientRect() : null
  }
  const header = shown('.shell-header')
  const tabbar = shown('.tabbar')
  return {
    top: EDGE_GAP + Math.max(0, header?.bottom ?? 0),
    bottom: EDGE_GAP + (tabbar ? Math.max(0, window.innerHeight - tabbar.top) : 0),
    left: EDGE_GAP,
    right: EDGE_GAP,
  }
}

/**
 * A button that opens a short list of actions. Radix supplies the menu pattern
 * (roles, arrows, Home/End, typeahead, Escape, placement); what is added here:
 * it opens on click, so a scroll that starts on the button does not open it;
 * ArrowUp opens on the last item; Tab leaves the menu; and the button holds the
 * focus before an action runs, so a dialog the action opens returns to it.
 */
export default function ActionMenu({ label, trigger, items, className }: ActionMenuProps) {
  // Measured on each opening; the menu is open while there is a measure.
  const [margins, setMargins] = useState<ReturnType<typeof visibleMargins>>()
  const open = margins !== undefined
  const triggerRef = useRef<HTMLButtonElement>(null)
  const entry = useRef<'first' | 'last'>('first')
  // Set when the focus is already where it belongs, so closing must not move it.
  const focusPlaced = useRef(false)

  // The menu opens with an item focused, however it was opened (Radix focuses
  // the panel after a click). Radix hands this handler to its focus scope but
  // leaves it out of its types, hence the spread.
  const openingFocus = {
    onOpenAutoFocus(event: Event) {
      const enabled = (event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not([data-disabled])',
      )
      const target = enabled[entry.current === 'last' ? enabled.length - 1 : 0]
      if (!target) return
      event.preventDefault()
      target.focus({ preventScroll: true })
      // The height limit arrives when the menu is placed, after this: on the
      // next frame a short menu scrolls down to a focused last item.
      if (entry.current === 'last') {
        requestAnimationFrame(() => {
          if (document.activeElement === target) target.scrollIntoView?.({ block: 'nearest' })
        })
      }
    },
  }

  function setOpen(next: boolean, from: 'first' | 'last' = 'first') {
    if (next) {
      entry.current = from
      focusPlaced.current = false
    }
    setMargins(next ? visibleMargins() : undefined)
  }

  return (
    <DropdownMenu.Root open={open} onOpenChange={(next) => setOpen(next)} modal={false}>
      <DropdownMenu.Trigger
        asChild
        ref={triggerRef}
        // Radix opens on pointerdown unless the event says it was handled. Only
        // that flag is set: a real preventDefault() would also stop the mouse
        // from focusing the button, as a plain button does on a click.
        onPointerDown={(event) => {
          event.defaultPrevented = true
        }}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowUp') return
          event.preventDefault()
          setOpen(true, 'last')
        }}
      >
        {trigger}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className={className ? `action-menu ${className}` : 'action-menu'}
          aria-label={label}
          aria-labelledby={undefined}
          align="end"
          sideOffset={4}
          collisionPadding={margins}
          loop
          {...openingFocus}
          // Radix swallows Tab inside a menu. Hand the focus to the button and
          // let the browser move on from there; Shift+Tab stops on the button.
          onKeyDownCapture={(event) => {
            if (event.key !== 'Tab') return
            event.stopPropagation()
            if (event.shiftKey) event.preventDefault()
            focusPlaced.current = true
            triggerRef.current?.focus()
            setOpen(false)
          }}
          // A press on the button is its own click's business, not an outside one.
          onInteractOutside={(event) => {
            if (triggerRef.current?.contains(event.target as Node)) event.preventDefault()
          }}
          onCloseAutoFocus={(event) => {
            if (focusPlaced.current) event.preventDefault()
          }}
        >
          {items.map((item) => {
            const content = (
              <>
                {item.icon}
                {item.label}
              </>
            )
            return (
              <DropdownMenu.Item
                key={item.label}
                asChild={item.to !== undefined}
                className={[
                  'action-menu-item',
                  item.danger && 'action-menu-item-danger',
                  item.divided && 'action-menu-item-divided',
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-label={item.accessibleName}
                disabled={item.disabled}
                onSelect={() => {
                  focusPlaced.current = true
                  triggerRef.current?.focus()
                  item.onSelect?.()
                }}
              >
                {item.to === undefined ? content : <Link to={item.to}>{content}</Link>}
              </DropdownMenu.Item>
            )
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
