import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ONLINE_USER = {
  id: 1,
  displayName: 'Dona Ana',
  username: 'dona.ana',
  hasRecoveryCode: true,
  createdAt: '2025-03-14T12:00:00Z',
}

let vaultState = 'ABSENT'
let vaultOwner: { id: number; displayName: string; username?: string; email?: string }
/** Undefined is the offline shell: no session answer, only the local copy. */
let sessionUser: typeof ONLINE_USER | undefined

vi.mock('../offline/VaultProvider', () => ({
  useVault: () => ({
    state: vaultState,
    owner: vaultOwner,
    counts: { total: 0 },
    updatedAt: null,
    lock: vi.fn(),
  }),
  useOptionalVault: () => null,
}))
vi.mock('../features/auth/api', () => {
  const idle = () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null })
  return {
    useCurrentUser: () => ({ data: sessionUser }),
    useLogout: idle,
    useUpdateProfile: idle,
    useChangePassword: idle,
    useGenerateRecoveryCode: idle,
  }
})
vi.mock('../offline/connection', () => ({
  useConnection: () => ({ state: 'ONLINE', retry: vi.fn() }),
}))
vi.mock('../pwa/PwaProvider', () => ({ usePwa: () => ({ updateAvailable: false }) }))
vi.mock('../offline/useVaultRemoval', () => ({
  useVaultRemoval: () => ({
    risk: 'NO_LOCAL_COPY', settling: false, removing: false, confirming: false,
    failure: null, ask: vi.fn(), dismiss: vi.fn(), remove: vi.fn(),
  }),
}))
vi.mock('../offline/VaultDeletionDialog', () => ({ default: () => null }))
vi.mock('../features/offline-sync/useReplayTriggers', () => ({ useReplayTriggers: () => undefined }))
vi.mock('../features/offline-sync/SyncIndicator', () => ({ default: () => null }))
vi.mock('../features/notifications/NotificationBell', () => ({
  default: () => <button type="button">Notificações: nenhuma não lida</button>,
}))

const { default: AppShell } = await import('./AppShell')
const { default: ProfilePage } = await import('../features/profile/ProfilePage')

function matchMedia(desktop: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width: 900px') ? desktop : false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}

function renderShell(path = '/dashboard') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="*" element={<h1>Página</h1>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}

/** The four headings over the navigation lists, in order. */
const GROUP_HEADINGS = ['Dia a dia', 'Cartões e crédito', 'Planejamento', 'Conta']

// A browser's showModal() moves focus to the first focusable element inside the
// dialog; the shared jsdom shim only opens it, so this test adds that step.
const baseShowModal = HTMLDialogElement.prototype.showModal
function focusingShowModal(this: HTMLDialogElement) {
  baseShowModal.call(this)
  this.querySelector<HTMLElement>('a[href], button:not([disabled])')?.focus()
}

beforeEach(() => {
  vaultState = 'ABSENT'
  vaultOwner = { id: 1, displayName: 'Dona Ana', username: 'dona.ana' }
  sessionUser = ONLINE_USER
  HTMLDialogElement.prototype.showModal = focusingShowModal
})
afterEach(() => {
  HTMLDialogElement.prototype.showModal = baseShowModal
  vi.unstubAllGlobals()
})

describe('AppShell navigation', () => {
  it('lists every destination in four groups, the active one with aria-current', () => {
    matchMedia(true)
    renderShell('/budgets')
    const sidebar = screen.getByRole('navigation', { name: 'Navegação principal' })
    // Four groups, each a plain list under its own heading.
    expect(within(sidebar).getAllByRole('list')).toHaveLength(4)
    for (const group of GROUP_HEADINGS) {
      expect(within(sidebar).getByText(group)).toBeVisible()
    }
    expect(within(sidebar).getAllByRole('link')).toHaveLength(15) // 14 destinations + profile
    expect(within(sidebar).getByRole('link', { name: 'Relatório anual' })).toHaveAttribute('href', '/reports')
    expect(within(sidebar).getByRole('link', { name: 'Contas' })).toHaveAttribute('href', '/accounts')
    expect(within(sidebar).getByRole('link', { name: 'Orçamentos' })).toHaveAttribute('aria-current', 'page')
    expect(within(sidebar).getByRole('link', { name: 'Metas' })).not.toHaveAttribute('aria-current')
  })

  it.each([
    ['desktop', true],
    ['mobile', false],
  ])('renders the shell tools in a header before <main>, never inside it (%s)', (_name, desktop) => {
    matchMedia(desktop)
    renderShell()
    const bell = screen.getByRole('button', { name: /Notificações/ })
    const header = bell.closest('header')
    const main = document.getElementById('main-content')!
    expect(header).toHaveClass('shell-header')
    expect(main.contains(bell)).toBe(false)
    // DOM order: sidebar, then header, then main (focus order follows it).
    const sidebar = screen.getByRole('navigation', { name: 'Navegação principal' })
    expect(sidebar.compareDocumentPosition(header!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(header!.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('names no list or landmark like a page form label', async () => {
    matchMedia(false)
    const user = userEvent.setup()
    renderShell('/transactions')
    // Both copies of the groups are on screen: the sidebar's and the sheet's.
    await user.click(screen.getByRole('button', { name: 'Mais' }))
    const forbidden = ['Conta', 'Cartões', 'Transações', ...GROUP_HEADINGS]
    for (const role of ['list', 'navigation', 'region', 'group'] as const) {
      for (const name of forbidden) {
        expect(screen.queryAllByRole(role, { name, hidden: true })).toHaveLength(0)
      }
    }
    // The group headings stay visible as text.
    for (const heading of GROUP_HEADINGS) {
      expect(screen.getAllByText(heading).length).toBeGreaterThan(0)
    }
    // The three navigations keep the names the rest of the app relies on.
    expect(screen.getAllByRole('navigation', { hidden: true }).map((nav) => nav.getAttribute('aria-label')).sort())
      .toEqual(['Navegação principal', 'Navegação rápida', 'Todas as seções'])
  })

  it('names the tabs and opens the Mais sheet with focus inside, Escape returns it', async () => {
    matchMedia(false)
    const user = userEvent.setup()
    renderShell('/transactions')
    const tabs = screen.getByRole('navigation', { name: 'Navegação rápida' })
    expect(within(tabs).getByRole('link', { name: 'Transações' })).toHaveAttribute('aria-current', 'page')
    for (const name of ['Início', 'Cartões', 'Metas']) {
      expect(within(tabs).getByRole('link', { name })).toBeInTheDocument()
    }

    const more = within(tabs).getByRole('button', { name: 'Mais' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(more)
    const sheet = screen.getByRole('dialog', { name: 'Navegação' })
    expect(sheet).toContainElement(document.activeElement as HTMLElement)
    expect(more).toHaveAttribute('aria-expanded', 'true')
    // The sheet is the shared modal dialog: open, and named for the navigation.
    expect(sheet).toHaveAttribute('open')
    // Every destination, plus the identity block with sign-out.
    expect(within(sheet).getAllByRole('link').length).toBeGreaterThanOrEqual(12)
    expect(within(sheet).getByRole('button', { name: 'Sair da conta' })).toBeInTheDocument()

    // Escape raises a cancelable `cancel` on a native dialog; jsdom has no such key handling.
    fireEvent(sheet, new Event('cancel', { cancelable: true }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // Focus returns to the button by passive-effect cleanup, which can land
    // after the dialog has left the DOM under load.
    await waitFor(() => expect(more).toHaveFocus())
    expect(more).toHaveAttribute('aria-expanded', 'false')
  })

  it('closes the sheet when a link inside it is followed', async () => {
    matchMedia(false)
    const user = userEvent.setup()
    renderShell()
    await user.click(screen.getByRole('button', { name: 'Mais' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('link', { name: 'Previsão' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})

describe('AppShell on the profile page', () => {
  it('marks Mais as the current tab, and only for routes behind it', () => {
    matchMedia(false)
    const { unmount } = renderShell('/profile')
    const tabs = screen.getByRole('navigation', { name: 'Navegação rápida' })
    expect(within(tabs).getByRole('button', { name: 'Mais' })).toHaveAttribute('data-current', 'true')
    unmount()
    renderShell('/dashboard')
    expect(screen.getByRole('button', { name: 'Mais' })).not.toHaveAttribute('data-current')
  })

  it('has a Mais way back that opens the sheet and gets the focus back', async () => {
    matchMedia(false)
    const user = userEvent.setup()
    renderShell('/profile')
    const back = within(screen.getByRole('main')).getByRole('button', { name: 'Mais' })

    await user.click(back)
    const sheet = screen.getByRole('dialog', { name: 'Navegação' })
    expect(sheet).toContainElement(document.activeElement as HTMLElement)

    fireEvent(sheet, new Event('cancel', { cancelable: true }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(back).toHaveFocus())
  })

  it('has no way back where the sidebar is visible', () => {
    matchMedia(true)
    renderShell('/profile')
    expect(within(screen.getByRole('main')).queryByRole('button', { name: 'Mais' })).not.toBeInTheDocument()
  })
})

describe('AppShell account identity', () => {
  /** The identity block of the sidebar. */
  function identity(): HTMLElement {
    const sidebar = screen.getByRole('navigation', { name: 'Navegação principal' })
    return within(sidebar).getByRole('link', { name: /^Perfil de / })
  }

  it('shows the username under the name, described to assistive technology, and no e-mail wording', () => {
    matchMedia(true)
    renderShell()

    expect(within(identity()).getByText('dona.ana')).toBeVisible()
    expect(identity()).toHaveAccessibleDescription('dona.ana')
    expect(document.body).not.toHaveTextContent(/e-mail/i)
  })

  it('shows a migrated e-mail-looking username verbatim, whole in the tooltip', () => {
    matchMedia(true)
    sessionUser = { ...ONLINE_USER, username: 'ana+antiga@example.test' }
    renderShell()

    expect(within(identity()).getByText('ana+antiga@example.test')).toBeVisible()
    expect(identity()).toHaveAttribute('title', 'Dona Ana (ana+antiga@example.test): abrir perfil')
  })

  it.each([
    ['o e-mail gravado num dono antigo', { email: 'antiga@example.test' }, 'antiga@example.test'],
    ['o username de um dono novo', { username: 'dona.nova' }, 'dona.nova'],
    ['o username quando há os dois', { username: 'dona.nova', email: 'x@example.test' }, 'dona.nova'],
  ])('offline, shows %s as the username', (_case, names, expected) => {
    matchMedia(true)
    vaultState = 'UNLOCKED_OFFLINE'
    sessionUser = undefined
    vaultOwner = { id: 1, displayName: 'Dona Antiga', ...names }
    renderShell()

    expect(within(identity()).getByText('Dona')).toBeInTheDocument()
    expect(within(identity()).getByText(expected)).toBeInTheDocument()
  })

  it('closes the sheet when the profile link is chosen on the profile page', async () => {
    matchMedia(false)
    const user = userEvent.setup()
    renderShell('/profile')
    await user.click(screen.getByRole('button', { name: 'Mais', expanded: false }))
    const sheet = screen.getByRole('dialog', { name: 'Navegação' })

    await user.click(within(sheet).getByRole('link', { name: 'Perfil de Dona Ana' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})

describe('AppShell offline unlocked mode', () => {
  it('still renders the unavailable notice on routes that are online only', () => {
    matchMedia(true)
    vaultState = 'UNLOCKED_OFFLINE'
    renderShell('/accounts')
    expect(screen.getByText('Conteúdo indisponível offline')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Bloquear dados offline' })).toBeEnabled()
    expect(screen.queryByRole('heading', { name: 'Página' })).not.toBeInTheDocument()
  })

  it('renders the page on supported routes and keeps the bell usable', () => {
    matchMedia(true)
    vaultState = 'UNLOCKED_OFFLINE'
    renderShell('/dashboard')
    expect(screen.getByRole('heading', { name: 'Página' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Notificações/ })).toBeEnabled()
  })
})
