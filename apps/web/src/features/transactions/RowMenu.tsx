import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Ellipsis } from 'lucide-react'
import { cn } from 'cn'
import { buttonVariants } from '../../components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu'

export interface RowAction {
  label: string
  danger?: boolean
  /** Makes the item a link to this route. */
  to?: string
  onSelect?: () => void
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
 * The actions of one row, on the kit's dropdown menu. It behaves as the app's
 * ActionMenu does: it opens on click only, so a scroll that starts on the button
 * does not open it; an item is focused however it was opened (ArrowUp: the last
 * one); Tab leaves the menu; and the button holds the focus before an action
 * runs, so a dialog the action opens returns to it.
 */
export default function RowMenu({ label, actions }: { label: string; actions: RowAction[] }) {
  // Measured on each opening; the menu is open while there is a measure.
  const [margins, setMargins] = useState<ReturnType<typeof visibleMargins>>()
  const triggerRef = useRef<HTMLButtonElement>(null)
  // Whether a key opened it: the list then focuses the item itself.
  const byKey = useRef(false)
  // Until the first focus lands: a press leaves it on the panel, not on an item.
  const landing = useRef(false)

  function setOpen(next: boolean) {
    landing.current = next
    setMargins(next ? visibleMargins() : undefined)
  }

  return (
    <DropdownMenu open={margins !== undefined} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger
        ref={triggerRef}
        aria-label={label}
        className={cn(
          buttonVariants({ variant: 'ghost', size: 'icon-xs' }),
          // The kit's 8px corner, said by name: its own class reads Finora's variable.
          'tx-menu-button rounded-md',
        )}
        // The kit's trigger opens on press; only its click is left to open it.
        onPointerDown={(event) => {
          byKey.current = false
          event.preventBaseUIHandler()
        }}
        onMouseDown={(event) => event.preventBaseUIHandler()}
        onKeyDown={() => {
          byKey.current = true
        }}
      >
        <Ellipsis strokeWidth={1.5} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        data-kit=""
        // The kit sizes its menu by the button, which here is 24px: size it by
        // what it holds instead, over the kit's 128px floor.
        className="w-max max-w-(--available-width)"
        align="end"
        collisionPadding={margins}
        // Scrolled with its row gone under the header, it stays clear of it.
        sticky
        // A menu opened with the pointer starts on its first item too.
        onFocus={(event) => {
          if (!landing.current) return
          landing.current = false
          if (byKey.current || event.target !== event.currentTarget) return
          event.currentTarget
            .querySelector<HTMLElement>('[role="menuitem"]')
            ?.focus({ preventScroll: true })
        }}
        // No `finalFocus`: by default the closing menu gives the focus back to
        // its button only when nothing else took it. A callback would take it
        // back from whatever a press outside just focused.
        // The focus goes to the button and the browser moves on from there;
        // Shift+Tab stops on the button.
        onKeyDownCapture={(event) => {
          if (event.key !== 'Tab') return
          event.stopPropagation()
          if (event.shiftKey) event.preventDefault()
          triggerRef.current?.focus()
          setOpen(false)
        }}
      >
        {actions.map((action) => (
          <DropdownMenuItem
            key={action.label}
            variant={action.danger ? 'destructive' : 'default'}
            render={action.to === undefined ? undefined : <Link to={action.to} />}
            onClick={() => {
              triggerRef.current?.focus()
              action.onSelect?.()
            }}
          >
            {action.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
