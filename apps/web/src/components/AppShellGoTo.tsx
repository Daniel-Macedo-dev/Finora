import { useCallback, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import { filterDestinations } from './appShellDestinations'
import { Input } from './ui/input'

interface AppShellGoToProps {
  /** Asks the shell to close the dialog around this list. */
  onClose: () => void
  /** Who is signed in, under the list. */
  footer: ReactNode
}

/** A keyboard that pops up over half the list helps nobody on a touch screen. */
function hasTouchPointer(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
}

/**
 * The content of "Ir para…": a field that filters the destinations as one types,
 * and the destinations as real links. Arrows move the focus through them, Enter
 * opens the focused one (or, from the field, the first match).
 */
export default function AppShellGoTo({ onClose, footer }: AppShellGoToProps) {
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)
  const navigate = useNavigate()
  const id = useId()

  const groups = filterDestinations(query)
  const matches = groups.flatMap((group) => group.items)
  const typed = query.trim() !== ''
  const first = typed ? matches[0] : undefined

  // showModal() focuses the element carrying the attribute; React's autoFocus
  // would run before the dialog is open and be lost.
  const focusOnOpen = useCallback((input: HTMLInputElement | null) => {
    inputRef.current = input
    if (input && !hasTouchPointer()) input.setAttribute('autofocus', '')
  }, [])

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    const input = inputRef.current
    const fromInput = event.target === input
    if (event.key === 'Enter') {
      // A focused link opens natively.
      if (fromInput && first) {
        event.preventDefault()
        onClose()
        navigate(first.to)
      }
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const links = Array.from(resultsRef.current?.querySelectorAll<HTMLAnchorElement>('a') ?? [])
      if (links.length === 0) return
      event.preventDefault()
      const down = event.key === 'ArrowDown'
      const index = links.indexOf(event.target as HTMLAnchorElement)
      if (fromInput) links[down ? 0 : links.length - 1].focus()
      else if (!down && index === 0) input?.focus()
      else links[(index + (down ? 1 : -1) + links.length) % links.length].focus()
      return
    }
    // Typing while a link has the focus goes back to the filter.
    const printable = event.key.length === 1 && event.key !== ' '
    if (!fromInput && !event.ctrlKey && !event.metaKey && !event.altKey && (printable || event.key === 'Backspace')) {
      input?.focus()
    }
  }

  return (
    <div className="goto">
      <div className="goto-search" onKeyDown={onKeyDown} data-kit="">
        <div className="goto-field px-4 pt-4 pb-2">
          <Input
            ref={focusOnOpen}
            className="goto-input"
            type="text"
            inputMode="search"
            enterKeyHint="go"
            autoComplete="off"
            spellCheck={false}
            aria-label="Ir para"
            placeholder="Para onde?"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <p role="status" className="visually-hidden">
          {typed ? `${matches.length} ${matches.length === 1 ? 'destino' : 'destinos'}` : ''}
        </p>
        <div className="goto-results px-2 pb-2" ref={resultsRef}>
          {/* The whole list takes two columns where there is room, so none of it
              hides below the fold. */}
          <div className="goto-groups" data-all={typed ? undefined : 'true'}>
            {groups.map((group) => (
              <div key={group.label} className="goto-group pt-2">
                <p className="m-0 px-2 pb-1 text-xs text-muted-foreground">{group.label}</p>
                <ul>
                  {group.items.map((item) => {
                    const wordsId = `${id}${item.to}`
                    return (
                      <li key={item.to} className="border-b border-border">
                        <NavLink
                          to={item.to}
                          className="goto-link flex flex-wrap items-center justify-between gap-x-4 p-2 text-sm text-foreground no-underline hover:bg-muted/50 aria-[current=page]:bg-muted data-[first]:bg-muted"
                          aria-label={item.label}
                          aria-describedby={wordsId}
                          data-first={first?.to === item.to ? 'true' : undefined}
                          onClick={onClose}
                        >
                          <span className="goto-label font-medium">{item.label}</span>
                          <span className="text-xs text-muted-foreground" id={wordsId}>
                            {item.words}
                          </span>
                        </NavLink>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
          </div>
          {matches.length === 0 && (
            <p className="m-0 px-2 py-4 text-sm text-muted-foreground">
              Nada com esse nome. Tente “metas” ou “câmbio”.
            </p>
          )}
        </div>
      </div>
      <div className="goto-footer">{footer}</div>
    </div>
  )
}
