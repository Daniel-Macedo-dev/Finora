import { Suspense, useEffect, useId, useState, useSyncExternalStore } from 'react'
import { matchPath, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { LoadingCards } from './states'
import { PageErrorBoundary } from './ErrorBoundaries'
import Dialog from './Dialog'
import { Wordmark } from './signature'
import {
  ArrowLeftRight,
  Coins,
  CreditCard,
  Ellipsis,
  FileText,
  FileUp,
  Gift,
  History,
  House,
  Landmark,
  LogOut,
  RefreshCw,
  Repeat,
  Settings,
  Target,
  TrendingUp,
  Wallet,
  WifiOff,
  type LucideIcon,
} from 'lucide-react'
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

interface NavItem {
  to: string
  /** The full name: the accessible name and the label in the sidebar and the "Mais" sheet. */
  label: string
  icon: LucideIcon
}

/**
 * The four groups of the navigation, as the 220px sidebar and the "Mais" sheet
 * both show them: a small plain heading over its items. Every route of the app
 * is listed exactly once.
 */
const NAV_GROUPS: ReadonlyArray<{ label: string; items: ReadonlyArray<NavItem> }> = [
  {
    label: 'Dia a dia',
    items: [
      { to: '/dashboard', label: 'Visão geral', icon: House },
      { to: '/transactions', label: 'Transações', icon: ArrowLeftRight },
      { to: '/commitments', label: 'Recorrentes', icon: Repeat },
      { to: '/statement-imports', label: 'Importar extrato', icon: FileUp },
    ],
  },
  {
    label: 'Cartões e crédito',
    items: [
      { to: '/credit-cards', label: 'Cartões', icon: CreditCard },
      { to: '/legacy-credit', label: 'Crédito legado', icon: History },
    ],
  },
  {
    label: 'Planejamento',
    items: [
      { to: '/budgets', label: 'Orçamentos', icon: Wallet },
      { to: '/goals', label: 'Metas', icon: Target },
      { to: '/forecast', label: 'Previsão', icon: TrendingUp },
      { to: '/reports', label: 'Relatório anual', icon: FileText },
      { to: '/wishlist', label: 'Lista de desejos', icon: Gift },
    ],
  },
  {
    label: 'Conta',
    items: [
      { to: '/accounts', label: 'Contas', icon: Landmark },
      { to: '/exchange-rates', label: 'Câmbio', icon: Coins },
      { to: '/settings', label: 'Configurações', icon: Settings },
    ],
  },
]

const NAV_ITEMS = NAV_GROUPS.flatMap((group) => group.items)

/** The four destinations that get a tab; everything else lives behind "Mais". */
const TAB_ITEMS = [
  { to: '/dashboard', label: 'Início', icon: House },
  { to: '/transactions', label: 'Transações', icon: ArrowLeftRight },
  { to: '/credit-cards', label: 'Cartões', icon: CreditCard },
  { to: '/goals', label: 'Metas', icon: Target },
]

/** What the shell hands to the page inside it. */
export interface ShellOutletContext {
  /** Opens the "Mais" sheet; absent where the sidebar replaces it. */
  openMore?: () => void
}

/** Same threshold as the 900px breakpoint in AppShell.css: sidebar from here up. */
const DESKTOP_QUERY = '(min-width: 900px)'

/** True from 900px up, where the sidebar replaces the tab bar and the sheet. */
function useDesktopLayout(): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof window.matchMedia !== 'function') return () => undefined
      const query = window.matchMedia(DESKTOP_QUERY)
      query.addEventListener('change', notify)
      return () => query.removeEventListener('change', notify)
    },
    () => (typeof window.matchMedia === 'function' ? window.matchMedia(DESKTOP_QUERY).matches : true),
    () => true,
  )
}

/**
 * One list per group, each under a small sentence-case heading. The lists are
 * deliberately not named after their heading: a list called "Conta" or
 * "Cartões" would answer to the same label as the form fields of the pages.
 */
function NavGroups({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <>
      {NAV_GROUPS.map((group) => (
        <div key={group.label} className="nav-group">
          <p className="nav-group-label">{group.label}</p>
          <ul className="nav-list">
            {group.items.map(({ to, label, icon: Icon }) => (
              <li key={to}>
                <NavLink to={to} className="nav-link" onClick={onNavigate}>
                  <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
                  <span className="nav-link-label">{label}</span>
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  )
}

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
    'Sua sessão foi encerrada, mas a cópia offline deste dispositivo não pôde ser excluída. '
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
          Verificando a cópia offline deste dispositivo antes de permitir sair.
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
  const [moreOpen, setMoreOpen] = useState(false)
  const location = useLocation()
  const connection = useConnection()
  const pwa = usePwa()
  const vault = useVault()
  const desktop = useDesktopLayout()
  useReplayTriggers()
  const offlineUnlocked = vault.state === 'UNLOCKED_OFFLINE'
  const offlineRouteSupported =
    new Set(['/dashboard', '/transactions', '/credit-cards', '/budgets', '/commitments', '/forecast', '/goals', '/wishlist', '/settings', '/notifications', '/offline-sync']).has(location.pathname)
    // A wishlist item's own page is where purchase options and price
    // observations are added, so it has to be reachable offline for the
    // dependency chain to exist at all. Its detail query is part of the bounded
    // offline dataset for that reason; an exact-match list quietly excluded it.
    || /^\/wishlist\/[^/]+$/.test(location.pathname)
  const windowsApp = isDesktopApp()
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

  // "Mais" opens the shared Dialog (a bottom sheet below 640px): focus, Escape,
  // the inert background and the return of focus to the button come from it.
  const closeSheet = () => setMoreOpen(false)

  // A link inside the sheet closes it itself; this covers the other way a route
  // changes, such as the browser's back button.
  useEffect(() => {
    setMoreOpen(false)
  }, [location.pathname])

  // A sheet left open while the window grows into the desktop layout has no
  // reason to exist any more.
  useEffect(() => {
    if (desktop) setMoreOpen(false)
  }, [desktop])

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

  /** "Mais" is the current place when the route is in the sheet but has no tab. */
  const moreIsCurrent = [...NAV_ITEMS.map((item) => item.to), '/profile'].some(
    (to) =>
      !TAB_ITEMS.some((tab) => tab.to === to) &&
      matchPath({ path: to, end: false }, location.pathname) !== null,
  )

  /** Lets a page offer a way back into the sheet, only where the sheet exists. */
  const outletContext: ShellOutletContext = {
    openMore: desktop ? undefined : () => setMoreOpen(true),
  }

  return (
    <div className={`app-shell ${offlineUnlocked ? 'offline-unlocked' : ''}`}>
      <a className="skip-link" href="#main-content">
        Pular para o conteúdo
      </a>
      {connection.state !== 'ONLINE' && (
        <div className="connection-banner" role="status" aria-live="polite">
          {connection.state === 'OFFLINE' ? <WifiOff size={18} strokeWidth={1.8} aria-hidden="true" /> : <RefreshCw size={18} strokeWidth={1.8} aria-hidden="true" />}
          <span>{windowsApp ? 'Sem resposta do Finora. Nada novo pode ser salvo agora.' : connection.state === 'OFFLINE' ? 'Sem conexão. Algumas alterações podem ser feitas e ficam na fila até a conexão voltar.' : 'Reconectando ao Finora…'}</span>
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

      <nav className="sidebar" aria-label="Navegação principal">
        <div className="sidebar-brand">
          <Wordmark />
        </div>
        <div className="sidebar-nav">
          <NavGroups />
        </div>
        <div className="sidebar-footer">
          <UserPanel />
        </div>
      </nav>

      {/* One header, outside <main> on every width: the sync indicator and the bell
          are shell controls, so the offline sweep scoped to #main-content never
          sees them. Below 900px it is the sticky top bar (wordmark + tools); from
          900px the wordmark is hidden and the tools float to the end of the
          content column, where the page header row makes room for them. */}
      <header className="shell-header">
        <span className="shell-header-brand">
          <Wordmark size="sm" />
        </span>
        <div className="shell-tools">
          <SyncIndicator />
          <NotificationBell />
        </div>
      </header>

      <main id="main-content" className="app-main">
        {offlineUnlocked && (
          <div className="offline-context" role="status">
            <strong>{offlineWritableRoute ? 'Modo offline' : 'Modo offline (somente leitura)'}</strong>
            <span>Dados salvos em {vault.updatedAt ? new Date(vault.updatedAt).toLocaleString('pt-BR') : 'data desconhecida'}.</span>
            <span>
              {offlineWritableRoute && !windowsApp
                ? 'As alterações desta tela ficam na fila até a conexão voltar.'
                : 'Os valores podem estar desatualizados.'}
            </span>
            <button data-offline-allowed="true" type="button" className="btn btn-secondary" onClick={vault.lock}>Bloquear dados offline</button>
          </div>
        )}
        {offlineUnlocked && !offlineRouteSupported ? <OfflineUnavailable /> : (
          <PageErrorBoundary>
            <Suspense fallback={<LoadingCards count={3} height={120} />}>
              <Outlet context={outletContext} />
            </Suspense>
          </PageErrorBoundary>
        )}
      </main>

      <nav className="tabbar" aria-label="Navegação rápida">
        {TAB_ITEMS.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} className="tabbar-item">
            <Icon size={20} strokeWidth={1.75} aria-hidden="true" />
            <span>{label}</span>
          </NavLink>
        ))}
        <button
          type="button"
          className="tabbar-item"
          data-current={moreIsCurrent ? 'true' : undefined}
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen(true)}
        >
          <Ellipsis size={20} strokeWidth={1.75} aria-hidden="true" />
          <span>Mais</span>
        </button>
      </nav>

      <Dialog open={moreOpen} title="Navegação" onClose={closeSheet}>
        <div className="nav-sheet">
          <nav aria-label="Todas as seções">
            <NavGroups onNavigate={closeSheet} />
          </nav>
          <div className="nav-sheet-user">
            <UserPanel onNavigate={closeSheet} />
          </div>
        </div>
      </Dialog>
    </div>
  )
}
