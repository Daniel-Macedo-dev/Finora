import { createContext, useContext, useLayoutEffect } from 'react'

/** Provided by the session gate. Holding returns the function that lets go. */
export const CodeStepHoldContext = createContext<(() => () => void) | null>(null)

/**
 * While `open`, a session read that fails (network or server error) does not
 * take the screen away: a code that cannot be had again is on it, or on its way
 * to it. A session that ends or changes account still removes it. The gate only
 * learns that a step is open, never the code.
 */
export function useHoldCodeStep(open: boolean) {
  const hold = useContext(CodeStepHoldContext)
  useLayoutEffect(() => (open ? hold?.() : undefined), [hold, open])
}
