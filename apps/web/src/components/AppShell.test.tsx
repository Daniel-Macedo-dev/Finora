import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let vaultState = 'ABSENT'

vi.mock('../offline/VaultProvider', () => ({
  useVault: () => ({
    state: vaultState,
    owner: { id: 1, displayName: 'Dona Ana', email: 'ana@finora.test' },
    counts: { total: 0 },
    updatedAt: null,
    lock: vi.fn(),
  }),
  useOptionalVault: () => null,
}))
vi.mock('../features/auth/api', () => ({
  useCurrentUser: () => ({ data: { id: 1, displayName: 'Dona Ana', email: 'ana@finora.test' } }),
  useLogout: () => ({ mutate: vi.fn(), isPending: false }),
}))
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
          <Route path="*" element={<h1>Página</h1>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vaultState = 'ABSENT'
})
afterEach(() => vi.unstubAllGlobals())

describe('AppShell navigation', () => {
  it('lists every destination in five groups, the active one with aria-current', () => {
    matchMedia(true)
    renderShell('/budgets')
    const sidebar = screen.getByRole('navigation', { name: 'Navegação principal' })
    // Five groups: the unlabelled overview and four headed ones, as plain lists.
    expect(within(sidebar).getAllByRole('list')).toHaveLength(5)
    for (const group of ['Movimento', 'Crédito', 'Planejamento', 'Conta']) {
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
    const forbidden = ['Conta', 'Cartões', 'Transações', 'Movimento', 'Crédito', 'Planejamento']
    for (const role of ['list', 'navigation', 'region', 'group'] as const) {
      for (const name of forbidden) {
        expect(screen.queryAllByRole(role, { name, hidden: true })).toHaveLength(0)
      }
    }
    // The group headings stay visible as text.
    for (const heading of ['Movimento', 'Crédito', 'Planejamento', 'Conta']) {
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
    expect(document.body.style.overflow).toBe('hidden')
    // Every destination, plus the identity block with sign-out.
    expect(within(sheet).getAllByRole('link').length).toBeGreaterThanOrEqual(12)
    expect(within(sheet).getByRole('button', { name: 'Sair da conta' })).toBeInTheDocument()

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // The scroll lock and focus return are released by passive-effect cleanup,
    // which can land after the dialog has left the DOM under load.
    await waitFor(() => expect(more).toHaveFocus())
    await waitFor(() => expect(document.body.style.overflow).toBe(''))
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
