import type { ReactNode } from 'react'
import { ErrorBoundary } from 'react-error-boundary'
import { useLocation } from 'react-router-dom'
import { LastResortFallback, PageFallback, ScreenFallback } from './errorFallbacks'

/** Going somewhere else is a way out of an error, so it resets the boundary. */
function useAddressKeys(): string[] {
  const { pathname, search } = useLocation()
  return [pathname, search]
}

/** Around the page inside the shell. */
export function PageErrorBoundary({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary FallbackComponent={PageFallback} resetKeys={useAddressKeys()}>
      {children}
    </ErrorBoundary>
  )
}

/** Below the providers, around the shell and the pages outside it. */
export function ScreenErrorBoundary({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary FallbackComponent={ScreenFallback} resetKeys={useAddressKeys()}>
      {children}
    </ErrorBoundary>
  )
}

/** The outermost screen, so that a failing provider does not leave a blank window. */
export function AppErrorBoundary({ children }: { children: ReactNode }) {
  return <ErrorBoundary FallbackComponent={LastResortFallback}>{children}</ErrorBoundary>
}
