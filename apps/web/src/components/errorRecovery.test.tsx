// A page that crashes on the data it received: the bad answer sits in the cache
// as a success, so drawing the page again is not enough to recover.
import { StrictMode, Suspense, useEffect } from 'react'
import { QueryClientProvider, useQuery, type QueryClient } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH_ME_KEY, useCurrentUser } from '../features/auth/api'
import RequireAuth from '../features/auth/RequireAuth'
import { api, ApiError, NetworkError } from '../lib/api'
import { ConnectionProvider, createQueryClient, reportApiReachability } from '../offline/connection'
import { serializeAllowedQueries } from '../offline/queryPersistence'
import { cssRules, declaredValue } from './cascadeForTests'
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
      <main>
        <PageErrorBoundary>
          <Outlet />
        </PageErrorBoundary>
      </main>
    </>
  )
}

function app(path: string, page = <GoalsPage />, other = <h1>Transações</h1>, beside?: React.ReactNode) {
  return (
    <QueryClientProvider client={client}>
      {beside}
      <ConnectionProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<Layout />}>
              <Route path="/goals" element={page} />
              <Route path="/transactions" element={other} />
            </Route>
          </Routes>
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>
  )
}

const retryButton = () => screen.getByRole('button', { name: 'Tentar novamente' })
/** Not `disabled`, which would drop the focus: the button only says it is busy. */
const BUSY = ['aria-disabled', 'true'] as const
const opened = () => screen.findByRole('heading', { name: 'Metas' })
const broken = () => screen.findByRole('heading', { name: 'Não foi possível abrir esta página' })
function disabledButton() {
  const button = document.createElement('button')
  button.className = 'btn btn-secondary'
  button.disabled = true
  return button
}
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
    expect(retryButton()).not.toHaveAttribute(...BUSY)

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
    expect(waiting).toHaveAttribute(...BUSY)
    expect(waiting).toHaveFocus()
    await user.click(waiting)
    await user.keyboard('{Enter}')
    expect(server.mock.calls.length).toBe(asked + 1)
    expect(waiting).toHaveFocus()

    await act(async () => arrive([{ name: 'Viagem' }]))
    expect(await opened()).toHaveFocus()
  })

  it('looks busy without being disabled', async () => {
    const user = userEvent.setup()
    await openBroken()
    answer = SILENT

    await user.click(retryButton())

    const rules = [...cssRules('index.css'), ...cssRules('components/states.css')]
    const waiting = screen.getByRole('button', { name: 'Tentando…' })
    expect(declaredValue(waiting, 'opacity', rules)).toBe(declaredValue(disabledButton(), 'opacity', rules))
    expect(declaredValue(waiting, 'cursor', rules)).toBe('not-allowed')
  })

  it('moves the focus to the page heading when it recovers by itself', async () => {
    const user = userEvent.setup()
    await openBroken()

    await user.click(screen.getByRole('link', { name: 'Transações' }))
    await settle()
    answer = GOOD
    await user.click(screen.getByRole('link', { name: 'Metas' }))

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Metas' })).toHaveFocus())
  })

  it('moves the focus to the main region when the page has no heading', async () => {
    const user = userEvent.setup()
    function Untitled() {
      const goals = useQuery({ queryKey: ['goals'], queryFn: server })
      return <ul>{goals.data?.map((goal) => <li key={goal!.name}>{goal!.name}</li>)}</ul>
    }
    render(app('/goals', <Untitled />))
    await broken()
    await settle()

    answer = GOOD
    await user.click(retryButton())

    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus())
  })

  it('leaves the focus where the person moved it while waiting', async () => {
    const user = userEvent.setup()
    await openBroken()
    let arrive: (goals: Goals) => void = () => undefined
    answer = () => new Promise<Goals>((resolve) => (arrive = resolve))

    await user.click(retryButton())
    const link = screen.getByRole('link', { name: 'Transações' })
    act(() => link.focus())
    await act(async () => arrive([{ name: 'Viagem' }]))

    await opened()
    expect(link).toHaveFocus()
  })

  it('does not write over a newer value stored while it was asking', async () => {
    const user = userEvent.setup()
    await openBroken()
    let arrive: (goals: Goals) => void = () => undefined
    answer = () => new Promise<Goals>((resolve) => (arrive = resolve))

    await user.click(retryButton())
    act(() => void client.setQueryData(['goals'], [{ name: 'Mais nova' }]))
    await act(async () => arrive([{ name: 'Antiga' }]))

    expect(await screen.findByText('Mais nova')).toBeInTheDocument()
    expect(client.getQueryData(['goals'])).toEqual([{ name: 'Mais nova' }])
  })

  it('drops an answer for an entry that was cleared, as when another account signs in', async () => {
    const user = userEvent.setup()
    await openBroken()
    let arrive: (goals: Goals) => void = () => undefined
    answer = () => new Promise<Goals>((resolve) => (arrive = resolve))

    await user.click(retryButton())
    act(() => client.clear())
    await act(async () => arrive([{ name: 'Da conta anterior' }]))
    await settle()

    expect(client.getQueryData(['goals'])).toBeUndefined()
  })

  it('stops waiting for a request that never answers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTimeAsync })
    await openBroken()
    answer = SILENT

    await user.click(retryButton())
    expect(screen.getByRole('button', { name: 'Tentando…' })).toHaveAttribute(...BUSY)
    await act(() => vi.advanceTimersByTimeAsync(10_000))

    expect(retryButton()).not.toHaveAttribute(...BUSY)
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
    expect(screen.getByRole('button', { name: 'Tentando…' })).toHaveAttribute(...BUSY)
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

describe('answers that arrive out of date', () => {
  /** A server that keeps each request waiting until the test answers it, in any order. */
  function holding<T>() {
    const waiting: Array<{ resolve: (value: T) => void; reject: (error: Error) => void }> = []
    const ask = () => new Promise<T>((resolve, reject) => waiting.push({ resolve, reject }))
    return { waiting, ask }
  }

  function TotalReader() {
    const total = useQuery({ queryKey: ['total'], queryFn: () => totalAnswer() })
    return <p>Total: {total.data}</p>
  }
  let totalAnswer: () => Promise<number>

  async function openBroken(other?: React.JSX.Element, beside?: React.ReactNode) {
    render(app('/goals', <GoalsPage />, other, beside))
    await broken()
    await settle()
  }

  it('asks again for an entry invalidated while recovery was asking for it', async () => {
    const user = userEvent.setup()
    let amount = 1000
    const total = vi.fn(async () => amount)
    totalAnswer = total
    await client.fetchQuery({ queryKey: ['total'], queryFn: () => totalAnswer() })
    await openBroken(<TotalReader />)

    const held = holding<number>()
    totalAnswer = held.ask
    await user.click(retryButton())
    // Saved elsewhere while the older answer is still on its way.
    await act(() => client.invalidateQueries({ queryKey: ['total'] }))
    totalAnswer = total
    amount = 2000
    await act(async () => held.waiting[0].resolve(1000))
    await settle()
    total.mockClear()

    await user.click(screen.getByRole('link', { name: 'Transações' }))

    expect(await screen.findByText('Total: 2000')).toBeInTheDocument()
    expect(total).toHaveBeenCalledTimes(1)
  })

  /** A retry still unanswered, the person leaves and comes back: two questions, A and B. */
  async function askTwice(user: ReturnType<typeof userEvent.setup>) {
    await openBroken()
    const held = holding<Goals>()
    answer = held.ask
    await user.click(retryButton())
    await user.click(screen.getByRole('link', { name: 'Transações' }))
    await user.click(screen.getByRole('link', { name: 'Metas' }))
    await broken()
    expect(held.waiting).toHaveLength(2)
    const [a, b] = held.waiting
    return { a, b }
  }

  it.each(['A, then B', 'B, then A'])('keeps the answer to the newest question: %s arrive', async (order) => {
    const user = userEvent.setup()
    const { a, b } = await askTwice(user)
    const answers = [() => a.resolve([null]), () => b.resolve([{ name: 'Viagem' }])]
    if (order === 'B, then A') answers.reverse()

    for (const arrive of answers) await act(async () => arrive())

    expect(await opened()).toBeInTheDocument()
    expect(client.getQueryData(['goals'])).toEqual([{ name: 'Viagem' }])
  })

  it.each(['before', 'after'])('keeps the older answer dropped when the newest fails, the older arriving %s', async (when) => {
    const user = userEvent.setup()
    const { a, b } = await askTwice(user)
    const answers = [() => a.resolve([{ name: 'Antiga' }]), () => b.reject(new NetworkError())]
    if (when === 'after') answers.reverse()

    for (const arrive of answers) await act(async () => arrive())
    await settle()

    expect(client.getQueryState(['goals'])).toMatchObject({ status: 'success', data: [null] })
    expect(await broken()).toBeInTheDocument()

    answer = GOOD
    await user.click(retryButton())
    expect(await opened()).toBeInTheDocument()
  })

  it.each(['recovery first', 'reader first'])('keeps what an active reader fetched after an invalidation: %s', async (order) => {
    const user = userEvent.setup()
    totalAnswer = async () => 1000
    await openBroken(undefined, <TotalReader />)

    const held = holding<number>()
    totalAnswer = held.ask
    await user.click(retryButton())
    act(() => void client.invalidateQueries({ queryKey: ['total'] }))
    expect(held.waiting).toHaveLength(2)
    const [recovery, reader] = held.waiting
    const answers = [() => recovery.resolve(1000), () => reader.resolve(2000)]
    if (order === 'reader first') answers.reverse()

    for (const arrive of answers) await act(async () => arrive())
    await settle()

    expect(screen.getByText('Total: 2000')).toBeInTheDocument()
    expect(client.getQueryState(['total'])).toMatchObject({ data: 2000, isInvalidated: false })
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
    const sessionEntry = client.getQueryState(['auth', 'me'])

    accounts.mockRejectedValue(new NetworkError())
    session.mockRejectedValue(new NetworkError())
    answer = UNREACHABLE
    act(() => reportApiReachability(false))
    await user.click(retryButton())
    await settle()

    expect(await broken()).toBeInTheDocument()
    expect(retryButton()).not.toHaveAttribute(...BUSY)
    expect(accounts).toHaveBeenCalled()
    expect(client.getQueryState(['accounts'])).toMatchObject({ status: 'success', data: ['Carteira'] })
    expect(client.getQueryData(['goals'])).toEqual([null])
    // Asked, and the entry not touched: a failed check in it would replace the whole shell.
    expect(session).toHaveBeenCalled()
    expect(client.getQueryState(['auth', 'me'])).toBe(sessionEntry)
  })

  it('leaves every readable copy untouched while it is asking', async () => {
    const user = userEvent.setup()
    const accounts = vi.fn(async (): Promise<string[]> => ['Carteira'])
    await client.fetchQuery({ queryKey: ['accounts'], queryFn: accounts })
    render(app('/goals'))
    await broken()
    await settle()
    const before = [client.getQueryState(['accounts']), client.getQueryState(['goals'])]

    accounts.mockImplementation(() => new Promise<string[]>(() => undefined))
    answer = SILENT
    await user.click(retryButton())

    expect(client.getQueryState(['accounts'])).toBe(before[0])
    expect(client.getQueryState(['goals'])).toBe(before[1])
  })

  it('counts a stored session answer as a successful check', async () => {
    const user = userEvent.setup()
    const session = vi.fn(async () => ({ id: 1 }))
    session.mockRejectedValueOnce(new ApiError(500, 'Erro interno', 'Falha no servidor.'))
    await client.fetchQuery({ queryKey: AUTH_ME_KEY, queryFn: session }).catch(() => undefined)
    render(app('/goals'))
    await broken()
    await settle()
    expect(client.getQueryState(AUTH_ME_KEY)).toMatchObject({ status: 'success', data: { id: 1 } })

    // The session was good when the network drops, so it stays readable.
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))))
    session.mockRejectedValue(new NetworkError())
    await user.click(screen.getByRole('link', { name: 'Transações' }))
    act(() => void window.dispatchEvent(new Event('offline')))
    await act(() => client.refetchQueries({ queryKey: AUTH_ME_KEY }))

    expect(client.getQueryState(AUTH_ME_KEY)).toMatchObject({ status: 'success', data: { id: 1 } })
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

describe('a recovery that fails, with the session gate around the shell', () => {
  const USER = { id: 1, displayName: 'Dona Ana', createdAt: null as string | null }
  type Server = 'up' | 'HTTP 500' | 'unreachable' | 'silent'
  let mode: Server
  let goals: Goals
  let me: typeof USER
  /** True: the server stops answering well right after the next list of goals. */
  let failsAfterGoals: boolean
  let held: Array<(now: Server) => void>
  let mounts: number

  const respond = (path: string, now: Server): Response => {
    if (now === 'unreachable') throw new TypeError('Failed to fetch')
    if (now === 'HTTP 500') return Response.json({ title: 'Erro interno', detail: 'Falha.' }, { status: 500 })
    return Response.json(path.endsWith('/auth/me') ? me : goals)
  }

  beforeEach(() => {
    mode = 'up'
    goals = [null]
    me = USER
    failsAfterGoals = false
    held = []
    mounts = 0
    answer = () => api.get<Goals>('/goals')
    vi.stubGlobal('fetch', vi.fn(async (path: string) => {
      if (mode === 'silent') {
        return new Promise<Response>((resolve, reject) => held.push((now) => {
          try {
            resolve(respond(path, now))
          } catch (error) {
            reject(error)
          }
        }))
      }
      const response = respond(path, mode)
      if (failsAfterGoals && path.endsWith('/goals')) mode = 'HTTP 500'
      return response
    }))
    // As main.tsx.
    client = createQueryClient({
      queries: { staleTime: 30_000, retry: false },
      onQueryError: (error) => {
        if (error instanceof ApiError && error.isUnauthenticated) client.setQueryData(AUTH_ME_KEY, null)
      },
    })
  })

  /** Counts how many times the shell was put on screen. */
  function Shell() {
    useEffect(() => {
      mounts += 1
    }, [])
    return <Layout />
  }

  function renderGated(page = <GoalsPage />) {
    render(
      <QueryClientProvider client={client}>
        <ConnectionProvider>
          <MemoryRouter initialEntries={['/goals']}>
            <Routes>
              <Route path="/login" element={<h1>Entrar</h1>} />
              <Route element={<RequireAuth><Shell /></RequireAuth>}>
                <Route path="/goals" element={page} />
                <Route path="/transactions" element={<h1>Transações</h1>} />
              </Route>
            </Routes>
          </MemoryRouter>
        </ConnectionProvider>
      </QueryClientProvider>,
    )
  }

  async function openGated(page?: React.ReactElement) {
    renderGated(page)
    await broken()
    await settle()
  }

  const shellNeverLeft = () => {
    expect(screen.getByRole('navigation')).toBeInTheDocument()
    expect(mounts).toBe(1)
    expect(client.getQueryState(AUTH_ME_KEY)).toMatchObject({ status: 'success', data: USER })
  }

  it.each(['HTTP 500', 'unreachable'] as const)('keeps the shell when retry finds the server %s', async (failure) => {
    const user = userEvent.setup()
    await openGated()

    mode = failure
    await user.click(retryButton())
    await settle()

    shellNeverLeft()
    expect(await broken()).toBeInTheDocument()
  })

  it('keeps the shell when the question the screen asks by itself fails', async () => {
    failsAfterGoals = true
    await openGated()

    expect(mode).toBe('HTTP 500')
    shellNeverLeft()
    expect(await broken()).toBeInTheDocument()
  })

  it.each(['HTTP 500', 'unreachable'] as const)(
    'keeps the shell when the person has left before the answer arrives: %s',
    async (failure) => {
      const user = userEvent.setup()
      await openGated()
      const session = client.getQueryState(AUTH_ME_KEY)

      mode = 'silent'
      await user.click(retryButton())
      expect(client.getQueryState(AUTH_ME_KEY)).toBe(session)

      await user.click(screen.getByRole('link', { name: 'Transações' }))
      await act(async () => held.forEach((release) => release(failure)))
      await settle()

      shellNeverLeft()
      expect(screen.getByRole('heading', { name: 'Transações' })).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    },
  )

  it.each(['HTTP 500', 'unreachable'] as const)('opens at the second press, the first having found the server %s', async (failure) => {
    const user = userEvent.setup()
    await openGated()
    mode = failure
    await user.click(retryButton())
    await settle()

    mode = 'up'
    goals = [{ name: 'Viagem' }]
    await user.click(retryButton())

    expect(await opened()).toHaveFocus()
    shellNeverLeft()
  })

  /** What the connection banner's "Tentar novamente" sends, besides asking whether the API answers. */
  const pressBanner = () => act(() => void window.dispatchEvent(new Event('finora:retry-connection')))

  it('opens with one press of the connection banner once the server is back', async () => {
    const user = userEvent.setup()
    await openGated()
    mode = 'unreachable'
    await user.click(retryButton())
    await settle()

    mode = 'up'
    goals = [{ name: 'Viagem' }]
    pressBanner()

    expect(await opened()).toBeInTheDocument()
    shellNeverLeft()
  })

  it('does not draw again, or take the focus, when the banner brings nothing new', async () => {
    render(app('/goals', <GoalsPage />))
    await broken()
    await settle()
    const heading = await broken()
    const link = screen.getByRole('link', { name: 'Transações' })
    act(() => link.focus())
    const asked = vi.mocked(fetch).mock.calls.length

    pressBanner()
    await settle()

    expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(asked)
    expect(screen.getByRole('heading', { name: 'Não foi possível abrir esta página' })).toBe(heading)
    expect(link).toHaveFocus()
  })

  it.each(['HTTP 500', 'unreachable'] as const)(
    'opens a page that reads the session at the second press: first %s',
    async (failure) => {
      const user = userEvent.setup()
      function ProfilePage() {
        const current = useCurrentUser()
        return <h1>Desde {current.data!.createdAt!.slice(0, 4)}</h1>
      }
      await openGated(<ProfilePage />)
      mode = failure
      await user.click(retryButton())
      await settle()

      mode = 'up'
      me = { ...USER, createdAt: '2025-03-14T12:00:00Z' }
      await user.click(retryButton())

      expect(await screen.findByRole('heading', { name: 'Desde 2025' })).toBeInTheDocument()
      expect(mounts).toBe(1)
    },
  )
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
    return (
      <main>
        <h1>Olá, {me.data.displayName.trim()}</h1>
      </main>
    )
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

    const heading = await screen.findByRole('heading', { name: 'Olá, Dona Ana' })
    await waitFor(() => expect(heading).toHaveFocus())
  })

  it('opens when the address changes, without a full reload', async () => {
    const user = userEvent.setup()
    await openBrokenShell()

    displayName = 'Dona Ana'
    await user.click(screen.getByRole('link', { name: 'Ir para metas' }))

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Olá, Dona Ana' })).toBeInTheDocument())
  })
})
