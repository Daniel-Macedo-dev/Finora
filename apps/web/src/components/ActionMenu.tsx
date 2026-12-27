import { Fragment, useCallback, useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { cn } from 'cn'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuUnavailableItem,
} from './ui/dropdown-menu'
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
}

/** Room kept between the menu and the edge of what is visible. */
const EDGE_GAP = 8

/** The items the keys can land on. */
const REACHABLE = '[role="menuitem"]:not([data-disabled])'

/** The box of an app shell bar, as it is now, while it is drawn. */
function shown(selector: string) {
  const element = document.querySelector(selector)
  return element && element.getClientRects().length > 0 ? element.getBoundingClientRect() : null
}

/**
 * Whether the button is wholly behind the fixed header: inside the window, so
 * the library takes it as in view. A button of the header itself, or of a dialog
 * (drawn over the header), is never behind it.
 */
function isBehindHeader(button: Element) {
  if (button.closest('.shell-header, dialog')) return false
  const header = shown('.shell-header')
  return header !== null && button.getBoundingClientRect().bottom <= header.bottom
}

/**
 * The margins the menu must stay out of: the window edges, plus the app shell's
 * fixed bars (page header on top, phone tab bar at the bottom).
 */
function visibleMargins() {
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
 * A button that opens a short list of actions, on the kit's dropdown menu. Base
 * UI supplies the menu pattern (roles, arrows, Home/End, typeahead, Escape,
 * placement); what is added here: it opens on click only, so a scroll that
 * starts on the button does not open it; an item is focused however it was
 * opened (ArrowUp: the last one); Tab leaves the menu; Escape returns to the
 * button and brings it into view; the button holds the focus before an action
 * runs, so a dialog the action opens returns to it; the menu opens clear of the
 * fixed header, then scrolls with its button, under that header, and is not seen
 * while the button is out of view (past the window, or wholly behind the
 * header); a link item stays a link; a disabled item cannot be reached or chosen.
 */
export default function ActionMenu({ label, trigger, items }: ActionMenuProps) {
  const [open, setOpen] = useState(false)
  // Measured on each opening, and kept while the closing menu fades out.
  const [place, setPlace] = useState<{
    margins: ReturnType<typeof visibleMargins>
    /** The modal dialog the button is in: outside it the menu would be inert. */
    dialog: HTMLDialogElement | null
  }>()
  const triggerRef = useRef<HTMLButtonElement>(null)
  // Kept, as `place` is, while the closing menu fades out.
  const [behindHeader, setBehindHeader] = useState(false)
  const checkHeader = useCallback(() => {
    if (triggerRef.current) setBehindHeader(isBehindHeader(triggerRef.current))
  }, [])

  useEffect(() => {
    if (!open) return
    // Captured: a scroll of any box can move the button. A resize changes the
    // header's height, which is read at each check.
    window.addEventListener('scroll', checkHeader, true)
    window.addEventListener('resize', checkHeader)
    return () => {
      window.removeEventListener('scroll', checkHeader, true)
      window.removeEventListener('resize', checkHeader)
    }
  }, [open, checkHeader])

  // The item to start on, by how the button was used.
  const entry = useRef<'first' | 'last'>('first')
  // Set until that item has the focus.
  const landing = useRef(false)

  // As the menu is drawn, not a frame later: a press leaves the focus on the
  // panel, and a key pressed at once would find no item focused. A microtask,
  // for the items to have taken their places in the list by then.
  const land = useCallback((menu: HTMLElement | null) => {
    if (!menu || !landing.current) return
    queueMicrotask(() => {
      const reachable = menu.querySelectorAll<HTMLElement>(REACHABLE)
      const target = reachable[entry.current === 'last' ? reachable.length - 1 : 0]
      if (!target || !landing.current) return
      landing.current = false
      target.focus({ preventScroll: true })
    })
  }, [])

  function change(next: boolean) {
    landing.current = next
    if (next) {
      setPlace({ margins: visibleMargins(), dialog: triggerRef.current?.closest('dialog') ?? null })
      checkHeader()
    }
    setOpen(next)
  }

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next, details) => {
        // The library gives the focus back without scrolling. After Escape the
        // page goes to the button.
        if (!next && details.reason === 'escape-key') triggerRef.current?.focus()
        change(next)
      }}
      modal={false}
    >
      <DropdownMenuTrigger
        ref={triggerRef}
        render={trigger}
        // What the app's button sheet reads to keep the button lit while open.
        data-state={open ? 'open' : 'closed'}
        // The kit's trigger opens on press; only its click is left to open it.
        onPointerDown={(event) => {
          entry.current = 'first'
          event.preventBaseUIHandler()
        }}
        onMouseDown={(event) => event.preventBaseUIHandler()}
        onKeyDown={(event) => {
          entry.current = event.key === 'ArrowUp' ? 'last' : 'first'
        }}
      />
      <DropdownMenuContent
        data-kit=""
        // The kit sizes its menu by the button, which may be an icon alone: size
        // it by what it holds instead, over the kit's 128px floor.
        className="action-menu w-max max-w-(--available-width)"
        aria-label={label}
        aria-labelledby={undefined}
        align="end"
        collisionPadding={place?.margins}
        anchorHidden={behindHeader}
        container={place?.dialog ?? undefined}
        positionMethod={place?.dialog ? 'fixed' : undefined}
        ref={land}
        // Opened again while still fading out, it is not drawn anew.
        onFocus={(event) => {
          if (event.target === event.currentTarget) land(event.currentTarget)
        }}
        // No `finalFocus`: by default the closing menu gives the focus back to
        // its button only when nothing else took it. A callback would take it
        // back from whatever a press outside just focused.
        // Tab: the focus goes to the button and the browser moves on from there;
        // Shift+Tab stops on the button.
        onKeyDownCapture={(event) => {
          // The library goes round the ends a frame later; this menu at once.
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(REACHABLE))
            const [from, to] = [items[0], items[items.length - 1]]
            const [end, next] = event.key === 'ArrowDown' ? [to, from] : [from, to]
            if (document.activeElement !== end) return
            event.preventDefault()
            event.stopPropagation()
            next.focus()
            return
          }
          if (event.key !== 'Tab') return
          event.stopPropagation()
          if (event.shiftKey) event.preventDefault()
          triggerRef.current?.focus()
          change(false)
        }}
      >
        {items.map((item) => {
          const shared = {
            className: cn('action-menu-item', item.danger && 'action-menu-item-danger'),
            variant: item.danger ? ('destructive' as const) : ('default' as const),
            'aria-label': item.accessibleName,
          }
          const content = (
            <>
              {item.icon}
              {item.label}
            </>
          )
          return (
            <Fragment key={item.label}>
              {item.divided && <DropdownMenuSeparator />}
              {item.disabled ? (
                <DropdownMenuUnavailableItem {...shared}>{content}</DropdownMenuUnavailableItem>
              ) : (
                <DropdownMenuItem
                  {...shared}
                  render={item.to === undefined ? undefined : <Link to={item.to} />}
                  onClick={() => {
                    triggerRef.current?.focus()
                    item.onSelect?.()
                  }}
                >
                  {content}
                </DropdownMenuItem>
              )}
            </Fragment>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
