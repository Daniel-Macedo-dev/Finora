import {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { matchPath, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { LoadingCards } from './states'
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
  X,
  type LucideIcon,
} from 'lucide-react'
import { useCurrentUser, useLogout } from '../features/auth/api'
import NotificationBell from '../features/notifications/NotificationBell'
import './AppShell.css'
import { useConnection } from '../offline/connection'
import { usePwa } from '../pwa/PwaProvider'
import { useVault } from '../offline/VaultProvider'
import VaultDeletionDialog from '../offline/VaultDeletionDialog'
import { useVaultRemoval } from '../offline/useVaultRemoval'
import OfflineUnavailable from '../offline/OfflineUnavailable'
import { UNSUPPORTED_OFFLINE_MESSAGE } from '../offline/outbox/useOutbox'
import SyncIndicator from '../features/offline-sync/SyncIndicator'
import { useReplayTriggers } from '../features/offline-sync/useReplayTriggers'

interface NavItem {
  to: string
  /** The full name: the accessible name and the label in the "Mais" sheet. */
  label: string
  /** The word under the glyph in the icon rail; always the start of `label`. */
  short: string
  icon: LucideIcon
}

/**
 * The five groups of the navigation. In the icon rail a hairline separates the
 * groups; in the "Mais" sheet each group has a small plain heading. Every route
 * of the app is listed exactly once.
 */
const NAV_GROUPS: ReadonlyArray<{ label: string | null; items: ReadonlyArray<NavItem> }> = [
  {
    label: null,
    items: [{ to: '/dashboard', label: 'Visão geral', short: 'Visão', icon: House }],
  },
  {
    label: 'Movimento',
    items: [
      { to: '/transactions', label: 'Transações', short: 'Transações', icon: ArrowLeftRight },
      { to: '/statement-imports', label: 'Importar extrato', short: 'Importar', icon: FileUp },
      { to: '/commitments', label: 'Recorrentes', short: 'Recorrentes', icon: Repeat },
    ],
  },
  {
    label: 'Crédito',
    items: [
      { to: '/credit-cards', label: 'Cartões', short: 'Cartões', icon: CreditCard },
      { to: '/legacy-credit', label: 'Crédito legado', short: 'Crédito', icon: History },
    ],
  },
  {
    label: 'Planejamento',
    items: [
      { to: '/budgets', label: 'Orçamentos', short: 'Orçamentos', icon: Wallet },
      { to: '/goals', label: 'Metas', short: 'Metas', icon: Target },
      { to: '/forecast', label: 'Previsão', short: 'Previsão', icon: TrendingUp },
      { to: '/reports', label: 'Relatório anual', short: 'Relatório', icon: FileText },
      { to: '/wishlist', label: 'Lista de desejos', short: 'Lista', icon: Gift },
    ],
  },
  {
    label: 'Conta',
    items: [
      { to: '/accounts', label: 'Contas', short: 'Contas', icon: Landmark },
      { to: '/exchange-rates', label: 'Câmbio', short: 'Câmbio', icon: Coins },
      { to: '/settings', label: 'Configurações', short: 'Config.', icon: Settings },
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

/** Same threshold as the 900px breakpoint in AppShell.css: sidebar from here up. */
const DESKTOP_QUERY = '(min-width: 900px)'
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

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

/** How long the sheet exit runs before it unmounts: --dur-sheet, or nothing under reduced motion. */
function sheetExitDuration(): number {
  if (typeof window.matchMedia !== 'function' || window.matchMedia(REDUCED_MOTION_QUERY).matches) {
    return 0
  }
  const parsed = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dur-sheet'))
  return Number.isFinite(parsed) ? parsed : 240
}

/** The wordmark: "Finora" in Inter, weight 500. */
function BrandMark() {
  return <span className="brand-wordmark">Finora</span>
}

/**
 * One list per group. In the rail (`rail`) each item is a glyph over a short
 * word and the group heading is left out (a hairline separates the groups); in
 * the sheet each item is a full-width row under a small plain heading. The
 * lists are deliberately not named after their heading: a list called "Conta"
 * or "Cartões" would answer to the same label as the form fields of the pages.
 */
function NavGroups({ onNavigate, rail = false }: { onNavigate?: () => void; rail?: boolean }) {
  return (
    <>
      {NAV_GROUPS.map((group) => (
        <div key={group.label ?? 'overview'} className="nav-group">
          {group.label && !rail && <p className="nav-group-label">{group.label}</p>}
          <ul className="nav-list">
            {group.items.map(({ to, label, short, icon: Icon }) => (
              <li key={to}>
                <NavLink
                  to={to}
                  className="nav-link"
                  onClick={onNavigate}
                  aria-label={rail ? label : undefined}
                  title={rail ? label : undefined}
                >
                  <Icon size={18} strokeWidth={1.5} aria-hidden="true" />
                  <span className="nav-link-label">{rail ? short : label}</span>
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  )
}

/** Exported so the destructive sign-out path can be tested on its own. */
export function UserPanel() {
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

  const initial = (user.displayName.trim() || user.email).charAt(0).toUpperCase()

  return (
    <div className="user-panel">
      <NavLink
        to="/profile"
        className="user-identity"
        title="Abrir perfil"
        aria-label={`Perfil de ${user.displayName}`}
      >
        <span className="user-avatar" aria-hidden="true">
          {initial}
        </span>
        <span className="user-meta">
          <span className="user-name">{user.displayName}</span>
          <span className="user-email">{user.email}</span>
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
        <LogOut size={18} strokeWidth={1.8} aria-hidden="true" />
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

type SheetState = 'closed' | 'open' | 'closing'

export default function AppShell() {
  const [sheet, setSheet] = useState<SheetState>('closed')
  const moreButton = useRef<HTMLButtonElement>(null)
  const sheetPanel = useRef<HTMLDivElement>(null)
  const sheetClose = useRef<HTMLButtonElement>(null)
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
  /** Routes whose domains can be queued while offline. */
  const offlineWritableRoute =
    location.pathname === '/transactions'
    || location.pathname === '/budgets'
    || location.pathname === '/goals'
    || location.pathname === '/offline-sync'
    || location.pathname.startsWith('/wishlist')

  const sheetShown = sheet !== 'closed'

  const openSheet = useCallback(() => setSheet('open'), [])
  /** Closing always hands focus back to the "Mais" button that opened the sheet. */
  const closeSheet = useCallback(() => {
    setSheet((current) => (current === 'open' ? 'closing' : current))
    moreButton.current?.focus()
  }, [])

  // A link inside the sheet closes it through closeSheet (which also returns
  // focus); this covers the other way a route changes, such as the browser's back.
  useEffect(() => {
    setSheet((current) => (current === 'open' ? 'closing' : current))
  }, [location.pathname])

  // The exit plays for --dur-sheet and then the sheet leaves the DOM; under
  // reduced motion it leaves at once.
  useEffect(() => {
    if (sheet !== 'closing') return
    const timer = window.setTimeout(() => setSheet('closed'), sheetExitDuration())
    return () => window.clearTimeout(timer)
  }, [sheet])

  // A sheet left open while the window grows into the desktop layout has no
  // reason to exist any more.
  useEffect(() => {
    if (desktop && sheet === 'open') setSheet('closing')
  }, [desktop, sheet])

  // The page behind the sheet does not scroll while it is up.
  useEffect(() => {
    if (!sheetShown) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [sheetShown])

  // Focus moves into the sheet when it opens; Escape closes it; Tab stays in it.
  useEffect(() => {
    if (sheet !== 'open') return
    sheetClose.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      // A confirmation dialog raised from the sheet's own sign-out owns its keys.
      if ((event.target as Element | null)?.closest('dialog')) return
      if (event.key === 'Escape') {
        event.preventDefault()
        closeSheet()
        return
      }
      if (event.key !== 'Tab' || !sheetPanel.current) return
      const focusable = Array.from(
        sheetPanel.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      )
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [sheet, closeSheet])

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
  }, [location.pathname, offlineUnlocked, offlineWritableRoute])

  /** "Mais" is the current place when the route is in the sheet but has no tab. */
  const moreIsCurrent = NAV_ITEMS.some(
    (item) =>
      !TAB_ITEMS.some((tab) => tab.to === item.to) &&
      matchPath({ path: item.to, end: false }, location.pathname) !== null,
  )

  return (
    <div className={`app-shell ${offlineUnlocked ? 'offline-unlocked' : ''}`}>
      <a className="skip-link" href="#main-content">
        Pular para o conteúdo
      </a>
      {connection.state !== 'ONLINE' && (
        <div className="connection-banner" role="status" aria-live="polite">
          {connection.state === 'OFFLINE' ? <WifiOff size={18} strokeWidth={1.8} aria-hidden="true" /> : <RefreshCw size={18} strokeWidth={1.8} aria-hidden="true" />}
          <span>{connection.state === 'OFFLINE' ? 'Sem conexão. Algumas alterações podem ser feitas e ficam na fila até a conexão voltar.' : 'Reconectando ao Finora…'}</span>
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
          <BrandMark />
        </div>
        <div className="sidebar-nav">
          <NavGroups rail />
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
          <BrandMark />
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
              {offlineWritableRoute
                ? 'As alterações desta tela ficam na fila até a conexão voltar.'
                : 'Os valores podem estar desatualizados.'}
            </span>
            <button data-offline-allowed="true" type="button" className="btn btn-secondary" onClick={vault.lock}>Bloquear dados offline</button>
          </div>
        )}
        {offlineUnlocked && !offlineRouteSupported ? <OfflineUnavailable /> : (
          <Suspense fallback={<LoadingCards count={3} height={120} />}>
            <Outlet />
          </Suspense>
        )}
      </main>

      <nav className="tabbar" aria-label="Navegação rápida">
        {TAB_ITEMS.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} className="tabbar-item">
            <Icon size={22} strokeWidth={1.8} aria-hidden="true" />
            <span>{label}</span>
          </NavLink>
        ))}
        <button
          ref={moreButton}
          type="button"
          className="tabbar-item"
          data-current={moreIsCurrent ? 'true' : undefined}
          aria-haspopup="dialog"
          aria-expanded={sheet === 'open'}
          aria-controls={sheetShown ? 'nav-sheet' : undefined}
          onClick={openSheet}
        >
          <Ellipsis size={22} strokeWidth={1.8} aria-hidden="true" />
          <span>Mais</span>
        </button>
      </nav>

      {sheetShown && (
        <div className="nav-sheet-layer" data-state={sheet}>
          <div className="nav-sheet-overlay" onClick={closeSheet} aria-hidden="true" />
          <div
            id="nav-sheet"
            ref={sheetPanel}
            className="nav-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="nav-sheet-title"
          >
            <div className="nav-sheet-head">
              <h2 id="nav-sheet-title" className="nav-sheet-title">Navegação</h2>
              <button
                ref={sheetClose}
                type="button"
                className="nav-sheet-close"
                onClick={closeSheet}
                aria-label="Fechar navegação"
              >
                <X size={20} strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>
            <nav aria-label="Todas as seções">
              <NavGroups onNavigate={closeSheet} />
            </nav>
            <div className="nav-sheet-user">
              <UserPanel />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
