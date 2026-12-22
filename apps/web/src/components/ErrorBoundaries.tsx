import { useCallback, useLayoutEffect, useRef, type ReactNode } from 'react'
import { ErrorBoundary } from 'react-error-boundary'
import { useLocation } from 'react-router-dom'
import { LastResortFallback, PageFallback, ScreenFallback } from './errorFallbacks'

/**
 * Going somewhere else is a way out of an error, so it resets the boundary. Each
 * address also gets one second chance: the error screen asking the server again
 * on its own, once, so that bad data cannot keep it asking.
 */
function useAddressVisit() {
  const { pathname, search } = useLocation()
  const used = useRef(false)

  // A layout effect: it has to run before the error screen's own effect.
  useLayoutEffect(() => {
    used.current = false
  }, [pathname, search])

  const claimSecondChance = useCallback(() => {
    const free = !used.current
    used.current = true
    return free
  }, [])

  return { resetKeys: [pathname, search], claimSecondChance }
}

/** Around the page inside the shell. */
export function PageErrorBoundary({ children }: { children: ReactNode }) {
  const { resetKeys, claimSecondChance } = useAddressVisit()
  return (
    <ErrorBoundary
      resetKeys={resetKeys}
      fallbackRender={(props) => <PageFallback {...props} claimSecondChance={claimSecondChance} />}
    >
      {children}
    </ErrorBoundary>
  )
}

/** Below the providers, around the shell and the pages outside it. */
export function ScreenErrorBoundary({ children }: { children: ReactNode }) {
  const { resetKeys, claimSecondChance } = useAddressVisit()
  return (
    <ErrorBoundary
      resetKeys={resetKeys}
      fallbackRender={(props) => <ScreenFallback {...props} claimSecondChance={claimSecondChance} />}
    >
      {children}
    </ErrorBoundary>
  )
}

/** The outermost screen, so that a failing provider does not leave a blank window. */
export function AppErrorBoundary({ children }: { children: ReactNode }) {
  return <ErrorBoundary FallbackComponent={LastResortFallback}>{children}</ErrorBoundary>
}
