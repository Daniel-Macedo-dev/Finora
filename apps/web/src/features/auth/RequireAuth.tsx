import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { isSaveUnanswered, onSaveUnansweredChange } from '../../components/dialogBusy'
import { ErrorState, LoadingCards } from '../../components/states'
import { useCurrentUser } from './api'
import { CodeStepHoldContext } from './codeStepHold'
import { useOptionalVault } from '../../offline/VaultProvider'
import OfflineUnlock from '../../offline/OfflineUnlock'

/**
 * Gate for the authenticated application. Distinguishes the three states
 * deliberately: hydrating (skeleton, no content flash), unauthenticated
 * (redirect to login with safe return path) and network failure (retry UI —
 * never treated as "logged out"). The retry UI waits while a recovery-code step
 * is open over a signed-in account, while a save from one of its forms or from a
 * line of the statement is unanswered, and while such a line has yet to show the
 * answer of a save that was out when the session could not be read.
 */
export default function RequireAuth({ children }: { children: ReactNode }) {
  const currentUser = useCurrentUser()
  const vault = useOptionalVault()
  const location = useLocation()
  const refetchCurrentUser = currentUser.refetch

  useEffect(() => {
    const retry = () => void refetchCurrentUser()
    window.addEventListener('finora:retry-connection', retry)
    return () => window.removeEventListener('finora:retry-connection', retry)
  }, [refetchCurrentUser])

  useEffect(() => {
    if (vault?.state === 'UNLOCKED_OFFLINE' && currentUser.isSuccess) {
      vault.reconcileOnline(currentUser.data)
    }
  }, [currentUser.data, currentUser.isSuccess, vault])

  // Not the dialog's hold, which lets go as soon as Finora stops answering.
  const saving = useSyncExternalStore(onSaveUnansweredChange, isSaveUnanswered)
  const [openCodeSteps, setOpenCodeSteps] = useState(0)
  const holdCodeStep = useCallback(() => {
    setOpenCodeSteps((count) => count + 1)
    return () => setOpenCodeSteps((count) => count - 1)
  }, [])
  // The same element on every path that shows the app: it is never remounted.
  const app = (
    <CodeStepHoldContext.Provider value={holdCodeStep}>{children}</CodeStepHoldContext.Provider>
  )

  // A successfully decrypted vault is an explicit local session mode. It must
  // not be hidden by a new pending /auth/me attempt while the browser is offline.
  if (vault?.state === 'UNLOCKED_OFFLINE') return app

  if (currentUser.isPending) {
    return (
      <main style={{ padding: 'var(--space-6)', maxWidth: 960, margin: '0 auto' }}>
        <LoadingCards count={3} height={120} />
      </main>
    )
  }

  // A failed read does not say the session ended.
  const keepsScreen = (openCodeSteps > 0 || saving) && Boolean(currentUser.data)
  if (currentUser.isError && !keepsScreen) {
    if (vault && (vault.state === 'LOCKED' || vault.state === 'CORRUPTED' || vault.state === 'UNLOCKING')) {
      return <OfflineUnlock />
    }
    return (
      <main style={{ padding: 'var(--space-6)', maxWidth: 640, margin: '0 auto' }}>
        <ErrorState error={currentUser.error} onRetry={() => currentUser.refetch()} />
      </main>
    )
  }

  if (currentUser.data === null) {
    // Only internal paths are kept as return targets (no open redirects).
    const from = `${location.pathname}${location.search}`
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: from.startsWith('/') ? from : '/dashboard' }}
      />
    )
  }

  return app
}
