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
    for (const group of ['Movimento', 'Crédito', 'Planejamento', 'Conta']) {
      expect(within(sidebar).getByRole('list', { name: group })).toBeInTheDocument()
    }
    expect(within(sidebar).getAllByRole('link')).toHaveLength(14) // 13 destinations + profile
    expect(within(sidebar).getByRole('link', { name: 'Contas' })).toHaveAttribute('href', '/accounts')
    expect(within(sidebar).getByRole('link', { name: 'Orçamentos' })).toHaveAttribute('aria-current', 'page')
    expect(within(sidebar).getByRole('link', { name: 'Metas' })).not.toHaveAttribute('aria-current')
  })

  it('keeps the shell tools in the page row on desktop, not in a top bar', () => {
    matchMedia(true)
    renderShell()
    const bell = screen.getByRole('button', { name: /Notificações/ })
    expect(bell.closest('main')).not.toBeNull()
  })

  it('puts the tools in the top bar below 900px', () => {
    matchMedia(false)
    renderShell()
    const bell = screen.getByRole('button', { name: /Notificações/ })
    expect(bell.closest('header')).toHaveClass('mobile-topbar')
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
    expect(more).toHaveFocus()
    expect(document.body.style.overflow).toBe('')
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
