// A page that crashes on the data it received: the bad answer sits in the cache
// as a success, so drawing the page again is not enough to recover.
import { StrictMode, Suspense } from 'react'
import { QueryClientProvider, useQuery, type QueryClient } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH_ME_KEY, useCurrentUser } from '../features/auth/api'
import RequireAuth from '../features/auth/RequireAuth'
import { ApiError, NetworkError } from '../lib/api'
import { ConnectionProvider, createQueryClient, reportApiReachability } from '../offline/connection'
import { serializeAllowedQueries } from '../offline/queryPersistence'
import { PageErrorBoundary, ScreenErrorBoundary } from './ErrorBoundaries'
import { lazyPage } from './lazyPage'

vi.mock('../pwa/PwaProvider', () => ({ usePwa: () => ({ updateAvailable: false }) }))

type Goals = Array<{ name: string } | null>

/** What the server answers from now on; every request is counted. */
let answer: () => Promise<Goals>
const server = vi.fn(() => answer())
const BAD = async (): Promise<Goals> => [null]
const GOOD = async (): Promise<Goals> => [{ name: 'Viagem' }]
const SILENT = () => new Promise<Goals>(() => undefined)
const UNREACHABLE = async (): Promise<Goals> => {
  throw new NetworkError()
}

let client: QueryClient

function GoalsPage() {
  const goals = useQuery({ queryKey: ['goals'], queryFn: server })
  if (!goals.data) return <p>Carregando</p>
  return (
    <>
      <h1>Metas</h1>
      <ul>{goals.data.map((goal) => <li key={goal!.name}>{goal!.name}</li>)}</ul>
    </>
  )
}

/** The part of the shell that matters here: links, and the boundary around the page. */
function Layout() {
  return (
    <>
      <nav>
        <Link to="/transactions">Transações</Link>
        <Link to="/goals">Metas</Link>
      </nav>
      <PageErrorBoundary>
        <Outlet />
      </PageErrorBoundary>
    </>
  )
}

function app(path: string, page = <GoalsPage />) {
  return (
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/goals" element={page} />
              <Route path="/transactions" element={<h1>Transações</h1>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>
  )
}

const retryButton = () => screen.getByRole('button', { name: 'Tentar novamente' })
const opened = () => screen.findByRole('heading', { name: 'Metas' })
const broken = () => screen.findByRole('heading', { name: 'Não foi possível abrir esta página' })
/** Lets whatever is already on its way arrive. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)))

beforeEach(() => {
  client = createQueryClient({ queries: { staleTime: 30_000, retry: false } })
  answer = BAD
  server.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  client.clear()
})

describe('a page that crashes because of the data it received', () => {
  async function openBroken() {
    const view = render(app('/goals'))
    await broken()
    await settle()
    return view
  }

  it('opens on retry once the server answers well', async () => {
    const user = userEvent.setup()
    await openBroken()

    answer = GOOD
    await user.click(retryButton())

    expect(await opened()).toBeInTheDocument()
    expect(screen.getByText('Viagem')).toBeInTheDocument()
  })

  it('opens when the person comes back, the server having recovered after they left', async () => {
    const user = userEvent.setup()
    await openBroken()

    await user.click(screen.getByRole('link', { name: 'Transações' }))
    await settle()
    answer = GOOD
    await user.click(screen.getByRole('link', { name: 'Metas' }))

    expect(await opened()).toBeInTheDocument()
  })

  it('shows the error again while the answer is still bad, and retry keeps working', async () => {
    const user = userEvent.setup()
    await openBroken()

    const asked = server.mock.calls.length
    await user.click(retryButton())
    await settle()
    expect(server.mock.calls.length).toBe(asked + 1)
    expect(await broken()).toHaveFocus()
    expect(retryButton()).toBeEnabled()

    answer = GOOD
    await user.click(retryButton())
    expect(await opened()).toBeInTheDocument()
  })

  it('asks by itself at most once per visit, even if every answer is bad in a new way', async () => {
    const user = userEvent.setup()
    let count = 0
    answer = async () => [null, { name: `resposta ${count++}` }]
    await openBroken()
    await settle()
    // The page's own request, and one second chance.
    expect(server).toHaveBeenCalledTimes(2)

    await user.click(screen.getByRole('link', { name: 'Transações' }))
    await user.click(screen.getByRole('link', { name: 'Metas' }))
    await broken()
    await settle()
    await settle()
    expect(server).toHaveBeenCalledTimes(3)
  })

  it('shows that retry is waiting, and cannot be pressed twice', async () => {
    const user = userEvent.setup()
    await openBroken()
    let arrive: (goals: Goals) => void = () => undefined
    answer = () => new Promise<Goals>((resolve) => (arrive = resolve))
    const asked = server.mock.calls.length

    await user.click(retryButton())
    const waiting = screen.getByRole('button', { name: 'Tentando…' })
    expect(waiting).toBeDisabled()
    await user.click(waiting)
    expect(server.mock.calls.length).toBe(asked + 1)

    await act(async () => arrive([{ name: 'Viagem' }]))
    expect(await opened()).toBeInTheDocument()
  })

  it('stops waiting for a request that never answers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync })
    await openBroken()
    answer = SILENT

    await user.click(retryButton())
    expect(screen.getByRole('button', { name: 'Tentando…' })).toBeDisabled()
    await act(() => vi.advanceTimersByTimeAsync(10_000))

    expect(retryButton()).toBeEnabled()
    answer = GOOD
    await user.click(retryButton())
    expect(await opened()).toBeInTheDocument()
  })

  it('is not left waiting under StrictMode, as the application runs it', async () => {
    const user = userEvent.setup()
    render(<StrictMode>{app('/goals')}</StrictMode>)
    await broken()
    await settle()

    answer = GOOD
    await user.click(retryButton())

    expect(await opened()).toBeInTheDocument()
  })

  it('recovers a page that reads the session, such as the profile', async () => {
    const user = userEvent.setup()
    let createdAt: string | null = null
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: 1, displayName: 'Dona Ana', createdAt })))
    function ProfilePage() {
      const me = useCurrentUser()
      if (!me.data) return <p>Carregando</p>
      return <h1>Desde {me.data.createdAt.slice(0, 4)}</h1>
    }
    render(app('/goals', <ProfilePage />))
    await broken()
    await settle()

    createdAt = '2025-03-14T12:00:00Z'
    await user.click(retryButton())

    expect(await screen.findByRole('heading', { name: 'Desde 2025' })).toBeInTheDocument()
  })
})

describe('what changes while the screen is asking', () => {
  let arrive: (goals: Goals) => void
  const held = () => new Promise<Goals>((resolve) => (arrive = resolve))
  /** Different from the first bad answer, so it counts as a change, and still bad. */
  const LATE: Goals = [null, { name: 'atrasada' }]

  /** The error screen with its own second question still unanswered. */
  async function openWhileItAsks() {
    answer = async () => {
      answer = held
      return [null]
    }
    render(app('/goals'))
    await broken()
    await settle()
    expect(server).toHaveBeenCalledTimes(2)
  }

  async function leaveThenAnswer(user: ReturnType<typeof userEvent.setup>) {
    const asked = server.mock.calls.length
    await user.click(screen.getByRole('link', { name: 'Transações' }))
    await act(async () => arrive(LATE))
    await settle()

    expect(screen.getByRole('heading', { name: 'Transações' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(server).toHaveBeenCalledTimes(asked)
  }

  it('ignores the answer to its own question once the person has left', async () => {
    const user = userEvent.setup()
    await openWhileItAsks()

    await leaveThenAnswer(user)
  })

  it('ignores the answer to a retry once the person has left', async () => {
    const user = userEvent.setup()
    render(app('/goals'))
    await broken()
    await settle()
    answer = held
    await user.click(retryButton())

    await leaveThenAnswer(user)
  })

  it('joins the question already on its way when retry is pressed', async () => {
    const user = userEvent.setup()
    await openWhileItAsks()

    await user.click(retryButton())
    expect(screen.getByRole('button', { name: 'Tentando…' })).toBeDisabled()
    expect(server).toHaveBeenCalledTimes(2)

    await act(async () => arrive([{ name: 'Viagem' }]))
    expect(await opened()).toBeInTheDocument()
    expect(server).toHaveBeenCalledTimes(2)
  })

  it('goes to the login page when the session ended while the screen was open', async () => {
    const user = userEvent.setup()
    // As main.tsx: a 401 from any query means the session ended.
    client = createQueryClient({
      queries: { staleTime: 30_000, retry: false },
      onQueryError: (error) => {
        if (error instanceof ApiError && error.isUnauthenticated) client.setQueryData(AUTH_ME_KEY, null)
      },
    })
    let signedIn = true
    const session = vi.fn(async () =>
      signedIn
        ? Response.json({ id: 1, displayName: 'Dona Ana' })
        : Response.json({ title: 'Não autenticado', detail: 'Sessão encerrada.' }, { status: 401 }),
    )
    vi.stubGlobal('fetch', session)
    render(
      <QueryClientProvider client={client}>
        <ConnectionProvider>
          <MemoryRouter initialEntries={['/goals']}>
            <Routes>
              <Route path="/login" element={<h1>Entrar</h1>} />
              <Route element={<RequireAuth><Layout /></RequireAuth>}>
                <Route path="/goals" element={<GoalsPage />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </ConnectionProvider>
      </QueryClientProvider>,
    )
    await broken()
    await settle()
    const asked = { session: session.mock.calls.length, goals: server.mock.calls.length }

    signedIn = false
    answer = async () => {
      throw new ApiError(401, 'Não autenticado', 'Sessão encerrada.')
    }
    await user.click(retryButton())

    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument()
    await settle()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(session).toHaveBeenCalledTimes(asked.session + 1)
    expect(server).toHaveBeenCalledTimes(asked.goals + 1)
  })
})

describe('what retry leaves alone', () => {
  it('keeps every cached copy when the server cannot be reached', async () => {
    const user = userEvent.setup()
    const accounts = vi.fn(async (): Promise<string[]> => ['Carteira'])
    const session = vi.fn(async () => ({ id: 1 }))
    await client.fetchQuery({ queryKey: ['accounts'], queryFn: accounts })
    await client.fetchQuery({ queryKey: ['auth', 'me'], queryFn: session })
    render(app('/goals'))
    await broken()
    await settle()
    accounts.mockClear()
    session.mockClear()

    accounts.mockRejectedValue(new NetworkError())
    answer = UNREACHABLE
    act(() => reportApiReachability(false))
    await user.click(retryButton())
    await settle()

    expect(await broken()).toBeInTheDocument()
    expect(retryButton()).toBeEnabled()
    expect(accounts).toHaveBeenCalled()
    expect(client.getQueryState(['accounts'])).toMatchObject({ status: 'success', data: ['Carteira'] })
    expect(client.getQueryData(['goals'])).toEqual([null])
    // A session check that fails would replace the whole shell with a connection error.
    expect(session).not.toHaveBeenCalled()
  })

  it('keeps the copy the vault saves when the server answers with an error', async () => {
    const user = userEvent.setup()
    const accounts = vi.fn(async (): Promise<string[]> => ['Carteira'])
    await client.fetchQuery({ queryKey: ['accounts'], queryFn: accounts })
    render(app('/goals'))
    await broken()
    await settle()

    const failure = async (): Promise<never> => {
      throw new ApiError(500, 'Erro interno', 'Falha no servidor.')
    }
    accounts.mockImplementation(failure)
    answer = failure
    await user.click(retryButton())
    await settle()

    expect(await broken()).toBeInTheDocument()
    expect(serializeAllowedQueries(client)).toEqual(
      expect.arrayContaining([expect.objectContaining({ queryKey: ['accounts'], data: ['Carteira'] })]),
    )

    // Still marked as old: the page that reads it asks again.
    expect(client.getQueryState(['accounts'])?.isInvalidated).toBe(true)
  })

  it('does not break a copy restored from the vault that no page has read', async () => {
    const user = userEvent.setup()
    client.setQueryData(['budgets', '2026-01'], ['Mercado'])
    render(app('/goals'))
    await broken()
    await settle()

    answer = GOOD
    await user.click(retryButton())
    await opened()

    expect(client.getQueryState(['budgets', '2026-01'])).toMatchObject({ status: 'success', data: ['Mercado'] })
  })

  it('asks the server nothing when it is the page file that did not arrive', async () => {
    await client.fetchQuery({ queryKey: ['goals'], queryFn: server })
    server.mockClear()
    const Page = lazyPage(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module')))
    render(app('/goals', <Suspense fallback={null}><Page /></Suspense>))

    await broken()
    await settle()

    expect(server).not.toHaveBeenCalled()
  })
})

describe('a shell that crashes because of the data it received', () => {
  let displayName: string | null

  beforeEach(() => {
    displayName = null
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: 1, displayName })))
  })

  function Shell() {
    const me = useCurrentUser()
    if (!me.data) return <p>Carregando</p>
    return <h1>Olá, {me.data.displayName.trim()}</h1>
  }

  async function openBrokenShell() {
    render(
      <QueryClientProvider client={client}>
        <ConnectionProvider>
          <MemoryRouter initialEntries={['/dashboard']}>
            <Link to="/goals">Ir para metas</Link>
            <ScreenErrorBoundary>
              <Shell />
            </ScreenErrorBoundary>
          </MemoryRouter>
        </ConnectionProvider>
      </QueryClientProvider>,
    )
    await screen.findByRole('heading', { name: 'Não foi possível abrir o Finora' })
    await settle()
  }

  it('opens on retry once the server answers well', async () => {
    const user = userEvent.setup()
    await openBrokenShell()

    displayName = 'Dona Ana'
    await user.click(retryButton())

    expect(await screen.findByRole('heading', { name: 'Olá, Dona Ana' })).toBeInTheDocument()
  })

  it('opens when the address changes, without a full reload', async () => {
    const user = userEvent.setup()
    await openBrokenShell()

    displayName = 'Dona Ana'
    await user.click(screen.getByRole('link', { name: 'Ir para metas' }))

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Olá, Dona Ana' })).toBeInTheDocument())
  })
})
