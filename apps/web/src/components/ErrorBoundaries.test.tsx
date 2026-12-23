import { Suspense, useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render as renderBare, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let vaultState = 'ABSENT'
let connectionState = 'ONLINE'
let updateAvailable = false
let pageBroken = false
let shellBroken = false
const applyUpdate = vi.fn(async () => undefined)
const retryConnection = vi.fn()
const reloadApp = vi.fn()
const lock = vi.fn()

/** Stands for anything an error message could carry: none of it may reach the screen or a log. */
const SECRET = 'Saldo R$ 9.876,54 de ana@finora.test'

vi.mock('./reloadApp', () => ({ reloadApp: () => reloadApp() }))
vi.mock('../offline/VaultProvider', () => {
  const vault = () => ({
    state: vaultState,
    owner: { id: 1, displayName: 'Dona Ana', username: 'ana' },
    counts: { total: 0 },
    updatedAt: null,
    lock,
  })
  return { useVault: vault, useOptionalVault: vault }
})
vi.mock('../features/auth/api', () => ({
  AUTH_ME_KEY: ['auth', 'me'],
  useCurrentUser: () => ({ data: { id: 1, displayName: 'Dona Ana', username: 'ana', hasRecoveryCode: true } }),
  useLogout: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('../offline/connection', () => ({
  useConnection: () => ({ state: connectionState, retry: retryConnection }),
}))
vi.mock('../pwa/PwaProvider', () => ({ usePwa: () => ({ updateAvailable, applyUpdate }) }))
vi.mock('../offline/useVaultRemoval', () => ({
  useVaultRemoval: () => ({
    risk: 'NO_LOCAL_COPY', settling: false, removing: false, confirming: false,
    failure: null, ask: vi.fn(), dismiss: vi.fn(), remove: vi.fn(),
  }),
}))
vi.mock('../offline/VaultDeletionDialog', () => ({ default: () => null }))
vi.mock('../features/offline-sync/useReplayTriggers', () => ({ useReplayTriggers: () => undefined }))
vi.mock('../features/offline-sync/SyncIndicator', () => ({
  default: () => <span>Indicador de sincronização</span>,
}))
vi.mock('../features/notifications/NotificationBell', () => ({
  default: () => {
    if (shellBroken) throw new Error(SECRET)
    return <button type="button">Notificações</button>
  },
}))
vi.mock('../features/auth/LoginPage', () => {
  throw new Error('the page file did not arrive')
})

const { default: AppShell } = await import('./AppShell')
const { default: App } = await import('../App')
const { AppErrorBoundary, PageErrorBoundary, ScreenErrorBoundary } = await import('./ErrorBoundaries')
const { lazyPage } = await import('./lazyPage')
const { rootErrorOptions } = await import('./rootErrorOptions')

function BrokenPage() {
  if (pageBroken) throw new Error(SECRET)
  return <h1>Página recuperada</h1>
}

const unreachablePage = () => lazyPage(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module')))

/** The error screens stand below the query client, as in main.tsx. */
function Queries({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient())
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}
const render = (ui: ReactNode) => renderBare(ui, { wrapper: Queries })

/** The same nesting as main.tsx, below the providers. */
function renderShell(path: string, extra?: ReactNode) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ScreenErrorBoundary>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/dashboard" element={<BrokenPage />} />
            <Route path="/accounts" element={<h1>Contas abertas</h1>} />
            {extra}
          </Route>
        </Routes>
      </ScreenErrorBoundary>
    </MemoryRouter>,
  )
}

const sidebar = () => within(screen.getByRole('navigation', { name: 'Navegação principal' }))

beforeEach(() => {
  vaultState = 'ABSENT'
  connectionState = 'ONLINE'
  updateAvailable = false
  pageBroken = false
  shellBroken = false
  vi.clearAllMocks()
  // The default root of Testing Library prints every caught error.
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => vi.restoreAllMocks())

describe('a page that throws while rendering', () => {
  it('says so in place of the page, with the shell still working, and no error data', () => {
    pageBroken = true
    renderShell('/dashboard')

    const alert = screen.getByRole('alert')
    expect(within(alert).getByRole('heading', { level: 1, name: 'Não foi possível abrir esta tela' })).toBeVisible()
    expect(screen.getByRole('main')).toContainElement(alert)
    expect(screen.getByRole('navigation', { name: 'Navegação principal' })).toBeInTheDocument()
    expect(screen.getByText('Indicador de sincronização')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('9.876')
  })

  it('moves the focus to the heading of the error screen', async () => {
    pageBroken = true
    renderShell('/dashboard')

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Não foi possível abrir esta tela' })).toHaveFocus(),
    )
  })

  it('recovers when the person goes to another page, and comes back working', async () => {
    const user = userEvent.setup()
    pageBroken = true
    renderShell('/dashboard')

    await user.click(sidebar().getByRole('link', { name: 'Contas' }))
    expect(await screen.findByRole('heading', { name: 'Contas abertas' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    pageBroken = false
    await user.click(sidebar().getByRole('link', { name: 'Extrato' }))
    expect(await screen.findByRole('heading', { name: 'Página recuperada' })).toBeInTheDocument()
  })

  it('opens the page again on retry once the cause is gone', async () => {
    const user = userEvent.setup()
    pageBroken = true
    renderShell('/dashboard')

    pageBroken = false
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))

    expect(await screen.findByRole('heading', { name: 'Página recuperada' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps retry usable when the copy is unlocked offline, without touching the vault', async () => {
    vaultState = 'UNLOCKED_OFFLINE'
    pageBroken = true
    renderShell('/dashboard')

    await waitFor(() => expect(screen.getByRole('button', { name: 'Tentar novamente' })).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Tentar novamente' })).toBeEnabled()
    expect(lock).not.toHaveBeenCalled()
  })
})

describe('a page whose file cannot be loaded', () => {
  async function openUnreachable() {
    const Page = unreachablePage()
    const view = renderShell('/reports', <Route path="/reports" element={<Page />} />)
    await screen.findByRole('alert')
    return view
  }

  it('offers to reload, and reloads only when the person asks', async () => {
    const user = userEvent.setup()
    await openUnreachable()

    expect(screen.getByRole('heading', { name: 'Não foi possível abrir esta tela' })).toHaveFocus()
    expect(screen.getByRole('alert')).toHaveTextContent('O arquivo desta tela não foi carregado.')
    expect(screen.getByRole('alert')).toHaveTextContent('Recarregue o aplicativo.')
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).not.toBeInTheDocument()
    expect(reloadApp).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Recarregar o aplicativo' }))
    expect(reloadApp).toHaveBeenCalledTimes(1)
  })

  it('leaves the other pages reachable', async () => {
    const user = userEvent.setup()
    await openUnreachable()

    await user.click(sidebar().getByRole('link', { name: 'Contas' }))

    expect(await screen.findByRole('heading', { name: 'Contas abertas' })).toBeInTheDocument()
    expect(reloadApp).not.toHaveBeenCalled()
  })

  it('applies the waiting update instead of a plain reload', async () => {
    const user = userEvent.setup()
    updateAvailable = true
    await openUnreachable()
    const alert = within(screen.getByRole('alert'))

    expect(alert.queryByRole('button', { name: 'Recarregar o aplicativo' })).not.toBeInTheDocument()
    await user.click(alert.getByRole('button', { name: 'Atualizar agora' }))

    expect(applyUpdate).toHaveBeenCalledTimes(1)
    expect(reloadApp).not.toHaveBeenCalled()
  })

  it.each(['OFFLINE', 'RECONNECTING'])('says it is the connection and offers no useless reload (%s)', async (state) => {
    connectionState = state
    await openUnreachable()

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('O Finora não respondeu.')
    expect(alert).toHaveTextContent('Abra outra tela pelo menu ou espere o Finora responder.')
    expect(within(alert).queryByRole('button')).not.toBeInTheDocument()
  })

  it('warns that reloading asks for the local password again when the copy is unlocked', async () => {
    vaultState = 'UNLOCKED_ONLINE'
    await openUnreachable()

    expect(screen.getByRole('alert')).toHaveTextContent('senha local')
    expect(lock).not.toHaveBeenCalled()
  })

  it('is what App gets for a page outside the shell', async () => {
    render(
      <MemoryRouter initialEntries={['/login']}>
        <ScreenErrorBoundary>
          <Suspense fallback={<p>Carregando</p>}>
            <App />
          </Suspense>
        </ScreenErrorBoundary>
      </MemoryRouter>,
    )

    expect(await screen.findByRole('button', { name: 'Recarregar o aplicativo' })).toBeInTheDocument()
  })

  it('lets a page outside the shell ask for the connection again', async () => {
    const user = userEvent.setup()
    connectionState = 'OFFLINE'
    const Page = unreachablePage()
    render(
      <MemoryRouter>
        <ScreenErrorBoundary>
          <Suspense fallback={null}>
            <Page />
          </Suspense>
        </ScreenErrorBoundary>
      </MemoryRouter>,
    )

    await user.click(await screen.findByRole('button', { name: 'Tentar novamente' }))
    expect(retryConnection).toHaveBeenCalledTimes(1)
  })
})

describe('the shell throwing', () => {
  /** Stands where the providers do: a shell failure must not remount it. */
  function Above({ children }: { children: ReactNode }) {
    useEffect(() => {
      mounts += 1
    }, [])
    return <>{children}</>
  }
  let mounts = 0

  it('leaves a last screen below the providers, which retry brings back', async () => {
    const user = userEvent.setup()
    mounts = 0
    shellBroken = true
    render(
      <Above>
        <MemoryRouter>
          <ScreenErrorBoundary>
            <AppShell />
          </ScreenErrorBoundary>
        </MemoryRouter>
      </Above>,
    )

    const heading = screen.getByRole('heading', { level: 1, name: 'Não foi possível abrir o Finora' })
    expect(screen.getByRole('alert')).toContainElement(heading)
    expect(screen.getByRole('main')).toContainElement(heading)
    await waitFor(() => expect(heading).toHaveFocus())
    expect(document.body.textContent).not.toContain('9.876')

    shellBroken = false
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByRole('navigation', { name: 'Navegação principal' })).toBeInTheDocument()
    expect(mounts).toBe(1)
    expect(lock).not.toHaveBeenCalled()
  })

  it('recovers when the address changes', async () => {
    const user = userEvent.setup()
    function Back() {
      const navigate = useNavigate()
      return <button type="button" onClick={() => navigate('/goals')}>Voltar</button>
    }
    shellBroken = true
    render(
      <MemoryRouter initialEntries={['/dashboard']}>
        <Back />
        <ScreenErrorBoundary>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="*" element={<h1>Página</h1>} />
            </Route>
          </Routes>
        </ScreenErrorBoundary>
      </MemoryRouter>,
    )

    shellBroken = false
    await user.click(screen.getByRole('button', { name: 'Voltar' }))

    expect(await screen.findByRole('heading', { name: 'Página' })).toBeInTheDocument()
  })

  it('offers the waiting update, since the banner went away with the shell', async () => {
    const user = userEvent.setup()
    updateAvailable = true
    shellBroken = true
    render(
      <MemoryRouter>
        <ScreenErrorBoundary>
          <AppShell />
        </ScreenErrorBoundary>
      </MemoryRouter>,
    )

    await user.click(screen.getByRole('button', { name: 'Atualizar agora' }))
    expect(applyUpdate).toHaveBeenCalledTimes(1)
  })

  it('has an outermost screen that needs no provider and only reloads on request', async () => {
    const user = userEvent.setup()
    pageBroken = true
    render(
      <AppErrorBoundary>
        <BrokenPage />
      </AppErrorBoundary>,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('Não foi possível abrir o Finora')
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus())
    expect(reloadApp).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Recarregar o aplicativo' }))
    expect(reloadApp).toHaveBeenCalledTimes(1)
  })
})

describe('what a caught error leaves in the console', () => {
  it('never prints the error or its message', async () => {
    const printed: unknown[][] = []
    for (const level of ['error', 'warn', 'log', 'info', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void printed.push(args))
    }
    const container = document.body.appendChild(document.createElement('div'))
    const root = createRoot(container, rootErrorOptions)
    pageBroken = true

    await act(async () => {
      root.render(
        <Queries>
          <MemoryRouter>
            <PageErrorBoundary>
              <BrokenPage />
            </PageErrorBoundary>
          </MemoryRouter>
        </Queries>,
      )
    })

    expect(container).toHaveTextContent('Não foi possível abrir esta tela')
    const text = printed.flat().map((value) => (value instanceof Error ? value.message : String(value))).join('\n')
    expect(text).not.toContain('9.876')
    expect(text).not.toContain('ana@finora.test')
    expect(text).toContain('BrokenPage')
    act(() => root.unmount())
    container.remove()
  })
})
