import { createContext, useContext, useLayoutEffect, useState } from 'react'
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

/** For a footer inside a dialog: tells the dialog too. */
export function useFooterBusy(busy: boolean) {
  const hold = useContext(DialogBusyContext)
  useLayoutEffect(() => (busy ? hold?.() : undefined), [busy, hold])
  return useSaveHold(busy)
}
