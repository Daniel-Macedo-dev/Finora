import { useCallback, useEffect, useState } from 'react'

type Target = () => HTMLElement | null | undefined

/**
 * For a button that its own answer replaces: once the read settles, focus goes
 * to what took its place (or back to the button), unless the person has moved on.
 */
export function useFocusAfter() {
  const [answered, setAnswered] = useState<{ target: Target } | null>(null)
  useEffect(() => {
    // A button that leaves the screen leaves the focus on the page itself.
    if (answered && document.activeElement === document.body) answered.target()?.focus()
  }, [answered])
  return useCallback((reading: Promise<unknown>, target: Target) => {
    void reading.finally(() => setAnswered({ target }))
  }, [])
}
