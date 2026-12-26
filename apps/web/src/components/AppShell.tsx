import { Suspense, useCallback, useEffect, useId, useRef, useState, type SyntheticEvent } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { LoadingCards } from './states'
import { PageErrorBoundary } from './ErrorBoundaries'
import Dialog from './Dialog'
import { isDialogHeld } from './dialogBusy'
import AppShellGoTo from './AppShellGoTo'
import { useConnectionNotice } from './connectionNotice'
import { PLACES } from './appShellDestinations'
import { Wordmark } from './signature'
import { LogOut, RefreshCw, Search, WifiOff } from 'lucide-react'
import TransactionDialog from '../features/transactions/TransactionDialog'
import type { TransactionRequest } from '../features/transactions/types'
import { useCurrentUser, useLogout } from '../features/auth/api'
import NotificationBell from '../features/notifications/NotificationBell'
import './AppShell.css'
import { useConnection } from '../offline/connection'
import { usePwa } from '../pwa/PwaProvider'
import { useVault } from '../offline/VaultProvider'
import { ownerUsername } from '../offline/vaultCrypto'
import VaultDeletionDialog from '../offline/VaultDeletionDialog'
import { useVaultRemoval } from '../offline/useVaultRemoval'
import OfflineUnavailable from '../offline/OfflineUnavailable'
import { UNSUPPORTED_OFFLINE_MESSAGE } from '../offline/outbox/useOutbox'
import { isDesktopApp } from '../lib/desktop'
import SyncIndicator from '../features/offline-sync/SyncIndicator'
import { useReplayTriggers } from '../features/offline-sync/useReplayTriggers'
import { initialsOf } from '../features/profile/initials'

/** How long the confirmation of a save made from the frame stays on screen. */
const SAVED_NOTICE_MS = 4000

/** The first name only, so it is never cut mid-word. */
function firstNameOf(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name
}

/** Exported so the destructive sign-out path can be tested on its own. */
export function UserPanel({ onNavigate }: { onNavigate?: () => void }) {
  const usernameId = useId()
  const currentUser = useCurrentUser()
  const vault = useVault()
  const logout = useLogout()
  const navigate = useNavigate()
  const removal = useVaultRemoval(
    'Sua sessão foi encerrada, mas a cópia offline deste computador não pôde ser excluída. '
    + 'Ela continua bloqueada aqui. Tente novamente.',
  )

  const user = currentUser.data ?? vault.owner
  if (!user) {
    return null
  }

  /**
   * Ends the session and deletes the local copy, in that order.
   *
   * The deletion runs whichever way the server call went — a logout the user
   * confirmed must not leave decrypted data on the device because the network
   * happened to be down — but it is still allowed to fail loudly. Navigating to
   * the login screen while the encrypted record is demonstrably still there
   * would report a deletion that did not happen.
   */
  function signOut() {
    logout.mutate(undefined, {
      onSettled: () => {
        void removal.remove().then((removed) => {
          if (removed) navigate('/login', { replace: true })
        })
      },
    })
  }

  /**
   * Signing out deletes the local encrypted copy — including anything the
   * server has never seen. Whether there is anything to lose is a question the
   * application can only answer while the copy is readable, so everything else
   * goes through the warning: an unreadable copy is treated as one that may
   * hold unique work, because assuming the opposite is unrecoverable.
   */
  function handleLogout() {
    if (removal.settling) return
    if (removal.risk === 'NO_LOCAL_COPY' || removal.risk === 'KNOWN_SAFE') {
      signOut()
      return
    }
    removal.ask()
  }

  // The signed-in account and the owner of an offline copy answer alike, even
  // when the copy was written before usernames.
  const username = ownerUsername(user)
  const fullName = user.displayName.trim() || username

  return (
    <div className="user-panel">
      <NavLink
        to="/profile"
        className="user-identity"
        title={`${fullName} (${username}): abrir perfil`}
        aria-label={`Perfil de ${user.displayName}`}
        aria-describedby={usernameId}
        // Already on the profile, the route does not change to close the sheet.
        onClick={onNavigate}
      >
        <span className="user-avatar" aria-hidden="true">
          {initialsOf(fullName)}
        </span>
        <span className="user-meta">
          <span className="user-name">{firstNameOf(fullName)}</span>
          <span id={usernameId} className="user-username">
            {username}
          </span>
        </span>
      </NavLink>
      {/* Disabled only while the vault state is still settling: deleting a copy
          the application has not finished looking at is a guess, and the one
          guess that cannot be taken back. */}
      <button
        type="button"
        className="btn btn-ghost btn-icon"
        onClick={handleLogout}
        disabled={logout.isPending || removal.removing || removal.settling}
        aria-label="Sair da conta"
        aria-describedby={removal.settling ? 'logout-settling' : undefined}
        title="Sair"
      >
        <LogOut size={18} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {removal.settling && (
        <span id="logout-settling" role="status" className="visually-hidden">
          Verificando a cópia offline deste computador antes de permitir sair.
        </span>
      )}

      <VaultDeletionDialog
        open={removal.confirming}
        risk={removal.risk}
        counts={vault.counts}
        intent="LOGOUT"
        busy={removal.removing}
        failure={removal.failure}
        onCancel={removal.dismiss}
        onReview={() => {
          removal.dismiss()
          navigate('/offline-sync')
        }}
        onConfirm={signOut}
      />
    </div>
  )
}

export default function AppShell() {
  const [goToOpen, setGoToOpen] = useState(false)
  const [expenseOpen, setExpenseOpen] = useState(false)
  const [saved, setSaved] = useState('')
  const headerRef = useRef<HTMLElement>(null)
  const accountRef = useRef<HTMLDivElement>(null)
  const location = useLocation()
  const connection = useConnection()
  const banner = useConnectionNotice()?.banner
  const pwa = usePwa()
  const vault = useVault()
  useReplayTriggers()
  const offlineUnlocked = vault.state === 'UNLOCKED_OFFLINE'
  const windowsApp = isDesktopApp()
  // On the web statement the offline copy's own notice says it all: a second
  // banner would promise a queue that this screen does not write to. The Windows
  // app's banner promises none, so it always shows.
  const oneNotice =
    !windowsApp && offlineUnlocked && location.pathname === '/dashboard' && connection.state === 'OFFLINE'
  const offlineRouteSupported =
    new Set(['/dashboard', '/month-summary', '/transactions', '/credit-cards', '/budgets', '/commitments', '/forecast', '/goals', '/wishlist', '/settings', '/notifications', '/offline-sync']).has(location.pathname)
    // A wishlist item's own page is where purchase options and price
    // observations are added, so it has to be reachable offline for the
    // dependency chain to exist at all. Its detail query is part of the bounded
    // offline dataset for that reason; an exact-match list quietly excluded it.
    || /^\/wishlist\/[^/]+$/.test(location.pathname)
  /** Routes whose domains can be queued while offline. */
  const queueableRoute =
    location.pathname === '/transactions'
    || location.pathname === '/budgets'
    || location.pathname === '/goals'
    || location.pathname.startsWith('/wishlist')
  /**
   * Nothing is queued in the Windows app. The sync centre stays usable there, to
   * send or remove what was queued.
   */
  const offlineWritableRoute =
    location.pathname === '/offline-sync' || (!windowsApp && queueableRoute)
  /**
   * Read-only only because this is the Windows app: what these pages mark with
   * `data-reads-only` changes what is shown and nothing else, so it stays on.
   */
  const keepsReading = windowsApp && queueableRoute

  const closeGoTo = useCallback((event?: SyntheticEvent) => {
    // A dialog opened from inside this one (the sign-out warning) has its own
    // Escape, which React also hands to the dialog around it.
    if (event && (event.type === 'cancel' || event.type === 'close') && event.target !== event.currentTarget) {
      return
    }
    // Closing unmounts UserPanel, and a sign-out still on the wire would then
    // lose the step that deletes the local copy.
    if (accountRef.current?.querySelector('button[aria-label="Sair da conta"]:disabled:not([aria-describedby])')) {
      event?.preventDefault()
      return
    }
    setGoToOpen(false)
  }, [])

  // Both frame dialogs belong to the page they were opened on: a link inside
  // them, or the browser's back button, closes them.
  useEffect(() => {
    closeGoTo()
    // Not while its save is unanswered: a page may move the address by itself.
    if (!isDialogHeld()) setExpenseOpen(false)
  }, [location.key, closeGoTo])

  // "Ir para…" and its Ctrl/Cmd+K. It never opens over another dialog, where
  // following a destination would throw away what was being typed.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      if (event.key.toLowerCase() !== 'k') return
      const dialogs = document.querySelectorAll('dialog[open]')
      if (dialogs.length > 1 || (dialogs.length === 1 && !dialogs[0].querySelector('.goto'))) return
      event.preventDefault()
      if (dialogs.length === 0) setGoToOpen(true)
      else closeGoTo()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [closeGoTo])

  function confirmSaved(request: TransactionRequest) {
    const what = request.type === 'INCOME' ? 'Receita anotada.' : 'Gasto anotado.'
    setSaved(offlineUnlocked && !windowsApp ? `${what} Será enviado quando o Finora responder.` : what)
  }

  useEffect(() => {
    if (!saved) return
    const timer = window.setTimeout(() => setSaved(''), SAVED_NOTICE_MS)
    return () => window.clearTimeout(timer)
  }, [saved])

  // The top bar is sticky and can take two or three lines (narrow phone, large
  // text, pending sync): page headings that stick under it need its real height.
  useEffect(() => {
    const header = headerRef.current
    if (!header || typeof ResizeObserver !== 'function') return
    const root = document.documentElement
    const observer = new ResizeObserver(() => {
      root.style.setProperty('--topbar-height', `${header.offsetHeight}px`)
    })
    observer.observe(header)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--topbar-height')
    }
  }, [])

  // Offline mode is no longer read-only, but only the allowlisted domains can
  // be queued. On those routes everything is enabled except controls marked as
  // online-only; everywhere else the whole page stays blocked, so a workflow
  // that was never designed for replay cannot be started by accident. The API
  // client's refusal of unsafe requests remains the real boundary — this is the
  // part that explains it to the user before they try.
  useEffect(() => {
    if (!offlineUnlocked) return
    const selector = offlineWritableRoute
      ? "#main-content [data-offline-blocked='true'] button, " +
        "#main-content button[data-offline-blocked='true']"
      : "#main-content button:not([data-offline-allowed='true'])"
    const disableMutations = () => {
      document.querySelectorAll<HTMLButtonElement>(selector).forEach((button) => {
        if (keepsReading && button.closest('[data-reads-only]')) return
        if (!button.disabled) {
          button.dataset.offlineDisabled = 'true'
          button.disabled = true
          button.title = UNSUPPORTED_OFFLINE_MESSAGE
        }
      })
    }
    disableMutations()
    // Coalesced into a frame, and the observer is detached while the sweep
    // writes: without this, every keystroke in a filter or refetch of a long
    // list re-scans the whole subtree, and the sweep's own disabled/title
    // writes feed straight back into the observer that scheduled it.
    let scheduled = 0
    const main = document.getElementById('main-content')
    const observe = () => main && observer.observe(main, { childList: true, subtree: true })
    const observer = new MutationObserver(() => {
      if (scheduled) return
      scheduled = requestAnimationFrame(() => {
        scheduled = 0
        observer.disconnect()
        disableMutations()
        observe()
      })
    })
    observe()
    return () => {
      if (scheduled) cancelAnimationFrame(scheduled)
      observer.disconnect()
      document.querySelectorAll<HTMLButtonElement>("#main-content button[data-offline-disabled='true']").forEach((button) => {
        button.disabled = false
        delete button.dataset.offlineDisabled
        button.removeAttribute('title')
      })
    }
  }, [location.pathname, offlineUnlocked, offlineWritableRoute, keepsReading])

  return (
    <div className={`app-shell ${offlineUnlocked ? 'offline-unlocked' : ''}`}>
      <a className="skip-link" href="#main-content">
        Pular para o conteúdo
      </a>
      {connection.state !== 'ONLINE' && !oneNotice && (
        <div className="connection-banner" role="status" aria-live="polite">
          {connection.state === 'OFFLINE' ? <WifiOff size={18} strokeWidth={1.8} aria-hidden="true" /> : <RefreshCw size={18} strokeWidth={1.8} aria-hidden="true" />}
          <span>{banner}</span>
          <button type="button" className="btn btn-secondary" onClick={connection.retry}>Tentar novamente</button>
        </div>
      )}
      {pwa.updateAvailable && (
        <div className="update-banner" role="status">
          <span>Uma nova versão do Finora está disponível.</span>
          <button type="button" className="btn btn-primary" onClick={() => void pwa.applyUpdate()}>
            Atualizar agora
          </button>
        </div>
      )}

      {/* The whole frame is one sticky header outside <main>, so the offline sweep
          scoped to #main-content never reaches its controls. From 900px one line:
          places, then tools and the two actions; below it the places take a line
          of their own. The sync indicator and the bell stay quiet until there is
          something to say. */}
      <header className="shell-header" ref={headerRef}>
        <div className="shell-bar">
          <span className="shell-brand">
            <Wordmark size="sm" />
          </span>
          <nav className="shell-places" aria-label="Navegação principal">
            <ul>
              {PLACES.map((place) => (
                <li key={place.to}>
                  <NavLink to={place.to} className="shell-place">
                    {place.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <div className="shell-actions">
            <div className="shell-tools">
              <SyncIndicator />
              <NotificationBell />
            </div>
            <button
              type="button"
              className="btn btn-ghost"
              aria-haspopup="dialog"
              aria-keyshortcuts="Control+K Meta+K"
              onClick={() => setGoToOpen(true)}
            >
              {/* On a phone the glass stands alone; the name stays for readers. */}
              <Search className="shell-goto-icon" size={20} strokeWidth={1.8} aria-hidden="true" />
              <span className="shell-goto-label">Ir para…</span>
              <kbd className="shell-key" aria-hidden="true">
                {/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘ K' : 'Ctrl K'}
              </kbd>
            </button>
            <button
              type="button"
              className="btn btn-ghost shell-add"
              aria-haspopup="dialog"
              onClick={() => setExpenseOpen(true)}
            >
              Anotar gasto
            </button>
          </div>
        </div>
      </header>

      <main id="main-content" className="app-main">
        {offlineUnlocked && (
          <div className="offline-context" role="status">
            {/* The label is about this page only: on the web "Anotar gasto" queues
                from any of them. In the Windows app the whole copy is read-only. */}
            <strong>
              {offlineWritableRoute
                ? 'Modo offline'
                : !offlineRouteSupported
                  ? 'Modo offline (esta tela não está disponível)'
                  : windowsApp
                    ? 'Modo offline (somente leitura)'
                    : 'Modo offline (esta tela é somente leitura)'}
            </strong>
            <span>Dados salvos em {vault.updatedAt ? new Date(vault.updatedAt).toLocaleString('pt-BR') : 'data desconhecida'}.</span>
            <span>
              {offlineRouteSupported && (windowsApp || !offlineWritableRoute) && 'Os valores podem estar desatualizados. '}
              {!windowsApp && (offlineWritableRoute
                ? 'As alterações desta tela ficam na fila até o Finora voltar.'
                : '“Anotar gasto” continua entrando na fila.')}
            </span>
            {oneNotice && (
              <button data-offline-allowed="true" type="button" className="btn btn-secondary" onClick={connection.retry}>Tentar novamente</button>
            )}
            <button data-offline-allowed="true" type="button" className="btn btn-secondary" onClick={vault.lock}>Bloquear dados offline</button>
          </div>
        )}
        {offlineUnlocked && !offlineRouteSupported ? <OfflineUnavailable /> : (
          <PageErrorBoundary>
            <Suspense fallback={<LoadingCards count={3} height={120} />}>
              <Outlet />
            </Suspense>
          </PageErrorBoundary>
        )}
      </main>

      <Dialog open={goToOpen} title="Ir para" onClose={closeGoTo} wide>
        <AppShellGoTo
          onClose={closeGoTo}
          footer={
            <div ref={accountRef}>
              {/* Already on the profile, following its link changes no route. */}
              <UserPanel onNavigate={closeGoTo} />
            </div>
          }
        />
      </Dialog>

      {/* Saving goes the same way as on the transactions page: on the web through
          the queue, so it works offline on every page; in the Windows app straight
          to the API. The person stays where they were. */}
      <TransactionDialog open={expenseOpen} onClose={() => setExpenseOpen(false)} onSaved={confirmSaved} />
      <p className="shell-saved" role="status">
        {saved}
      </p>
    </div>
  )
}
