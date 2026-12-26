import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useConnection } from '../offline/connection'
import { isOfflineUnlocked } from '../offline/session'

/** Given by a dialog to the footers inside it: a save is unanswered. Returns the undo. */
export const DialogBusyContext = createContext<(() => () => void) | null>(null)

/**
 * Whether an unanswered save still holds the person on its form. Once the app
 * says Finora is not answering it lets go, until that save is answered, and the
 * form has to say that the record could not be confirmed.
 */
export function useSaveHold(busy: boolean): { held: boolean; unconfirmed: boolean } {
  let silent = false
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const { state } = useConnection()
    // A copy unlocked offline writes to its own queue: Finora is not awaited.
    silent = state !== 'ONLINE' && !isOfflineUnlocked()
  } catch {
    // No connection provider: nothing says Finora is not answering.
  }
  const [released, setReleased] = useState(false)
  const unconfirmed = busy && (released || silent)
  if (released !== unconfirmed) setReleased(unconfirmed)
  return { held: busy && !unconfirmed, unconfirmed }
}

/** The position react-router writes in each history entry it makes. */
const positionOf = (state: unknown) => (state as { idx?: number } | null)?.idx

/** A modified click, or a link to elsewhere than this page, leaves it be. */
function refuseLink(event: Event) {
  const { target, ctrlKey, metaKey, shiftKey, altKey } = event as MouseEvent
  const link = (target as Element).closest('a[href]')
  if (!link || ctrlKey || metaKey || shiftKey || altKey) return
  if ((link.getAttribute('target') || '_self') !== '_self') return
  event.preventDefault()
  event.stopPropagation()
}

/**
 * While held, the browser's back and forward and the links inside the dialog
 * leave it where it is. A step is walked back before the router hears of it
 * (`useBlocker` does not work under BrowserRouter).
 */
export function useStayWhileHeld(held: boolean, dialog: RefObject<HTMLElement | null>) {
  const place = useRef<{ state: unknown; url: string }>({ state: null, url: '' })
  // From a refused step until the history is back.
  const away = useRef(false)

  // No dependencies: the app may move its own address while the dialog is held.
  useEffect(() => {
    if (!held) {
      away.current = false
      return
    }
    if (!away.current) place.current = { state: window.history.state, url: window.location.href }

    const refuseStep = (event: PopStateEvent) => {
      event.stopImmediatePropagation()
      const { state, url } = place.current
      const from = positionOf(state)
      const to = positionOf(event.state)
      if (from === undefined || to === undefined) {
        // An entry the router did not number: the place goes back on top.
        window.history.pushState(state, '', url)
        return
      }
      away.current = from !== to
      if (away.current) window.history.go(from - to)
    }
    const element = dialog.current
    // Capture: ahead of the router's own listeners.
    window.addEventListener('popstate', refuseStep, true)
    element?.addEventListener('click', refuseLink, true)
    return () => {
      window.removeEventListener('popstate', refuseStep, true)
      element?.removeEventListener('click', refuseLink, true)
    }
  })
}

/** For a footer inside a dialog: tells the dialog too. */
export function useFooterBusy(busy: boolean) {
  const hold = useContext(DialogBusyContext)
  useLayoutEffect(() => (busy ? hold?.() : undefined), [busy, hold])
  return useSaveHold(busy)
}
