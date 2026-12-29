import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { cn } from 'cn'
import AlertItem from '../../components/AlertItem'
import { Button, buttonVariants } from '../../components/ui/button'
import { WRAPS } from '../../components/buttonClasses'
import { useConnection } from '../../offline/connection'
import { useOptionalVault } from '../../offline/VaultProvider'
import { useCurrentUser } from '../auth/api'
import './recovery-notice.css'

/**
 * A label wraps inside its button when narrow; on Home the sides are tighter.
 * Home is matched by attribute: written as a class selector, kit-css.test.ts
 * reads it as a utility that clashes with the class of the home sheet.
 */
const ACTION = `${WRAPS} [[class~=home]_&]:px-2`

/** Accounts that dismissed the notice since the page loaded, storage or not. */
const dismissedSinceLoad = new Set<number>()

/** Keyed by account id, never by username: a preference, with no financial data. */
function dismissalKey(accountId: number): string {
  return `finora.recoveryNoticeDismissed.${accountId}`
}

function isDismissed(accountId: number): boolean {
  if (dismissedSinceLoad.has(accountId)) {
    return true
  }
  try {
    return localStorage.getItem(dismissalKey(accountId)) === 'true'
  } catch {
    return false
  }
}

function dismiss(accountId: number): void {
  dismissedSinceLoad.add(accountId)
  try {
    localStorage.setItem(dismissalKey(accountId), 'true')
  } catch {
    // Storage is blocked: the notice stays hidden until the page is reloaded.
  }
}

/** Outside a connection provider there is no notion of being offline. */
function useIsOnline(): boolean {
  try {
    return useConnection().state === 'ONLINE'
  } catch {
    return true
  }
}

/**
 * Tells a signed-in, online person that the account has no recovery code. It
 * shows only on a definite "no": anything unknown or malformed shows nothing.
 */
export default function RecoveryCodeNotice() {
  const user = useCurrentUser().data
  const online = useIsOnline()
  const vault = useOptionalVault()
  // Which account was answered, not just that one was: another may take over the
  // screen while this stays mounted.
  const [dismissedId, setDismissedId] = useState<number | null>(null)
  const dismissedRef = useRef<HTMLSpanElement>(null)

  // The button is gone with the notice: keep the keyboard where it was.
  useEffect(() => {
    if (dismissedId !== null) {
      dismissedRef.current?.focus()
    }
  }, [dismissedId])

  if (dismissedId !== null && dismissedId === user?.id) {
    return (
      <span ref={dismissedRef} tabIndex={-1} className="visually-hidden">
        Aviso dispensado.
      </span>
    )
  }

  if (
    typeof user?.id !== 'number' ||
    user.hasRecoveryCode !== false ||
    !online ||
    vault?.state === 'UNLOCKED_OFFLINE' ||
    isDismissed(user.id)
  ) {
    return null
  }

  const accountId = user.id
  return (
    <div role="note" className="recovery-notice">
      <AlertItem tone="warning">
        <div className="recovery-notice-body">
          <p className="recovery-notice-text">
            Sua conta ainda não tem um código de recuperação. Se você esquecer a senha, perderá o
            acesso a ela.
          </p>
          <div className="recovery-notice-actions" data-kit="">
            <Link
              className={cn(buttonVariants({ variant: 'outline' }), ACTION, 'no-underline')}
              to="/profile"
            >
              Gerar código no perfil
            </Link>
            <Button
              type="button"
              variant="ghost"
              className={cn(ACTION, 'text-muted-foreground')}
              // Allowed on a read-only screen: it only hides this note.
              data-offline-allowed="true"
              onClick={() => {
                dismiss(accountId)
                setDismissedId(accountId)
              }}
            >
              Dispensar
            </Button>
          </div>
        </div>
      </AlertItem>
    </div>
  )
}
