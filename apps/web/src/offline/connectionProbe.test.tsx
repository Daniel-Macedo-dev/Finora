import 'fake-indexeddb/auto'
import { onlineManager, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { useEffect, useState } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RequireAuth from '../features/auth/RequireAuth'
import { useReplayTriggers } from '../features/offline-sync/useReplayTriggers'
import { api } from '../lib/api'
import { ConnectionProvider, createQueryClient, reportApiReachability, useConnection } from './connection'
import { resetCoordination } from './outbox/coordination'
import { setOfflineUnlocked } from './session'
import { useVault, VaultProvider } from './VaultProvider'
import { deleteVault } from './vaultStorage'

/** While the API is not answering, the app asks on its own whether it is back. */

const owner = { id: 7, displayName: 'Dona', username: 'owner', hasRecoveryCode: true, createdAt: '2026-07-01T00:00:00Z' }
const password = 'senha-local-segura'
const FAKED: Array<'setTimeout' | 'clearTimeout' | 'setInterval' | 'clearInterval' | 'Date'> =
  ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']

const server = {
  up: true,
  sessionStatus: 200,
  /** How long a probe takes to be answered or to fail. */
  probeTakes: 0,
  probeHangs: false,
  probing: 0,
  mostProbing: 0,
  calls: [] as string[],
  count: (call: string) => server.calls.filter((made) => made === call).length,
  probes: () => server.count('GET /auth/csrf'),
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

async function probeAnswer(): Promise<Response> {
  server.probing += 1
  server.mostProbing = Math.max(server.mostProbing, server.probing)
  if (server.probeHangs) await new Promise(() => {})
  if (server.probeTakes) await new Promise((resolve) => setTimeout(resolve, server.probeTakes))
  server.probing -= 1
  if (!server.up) throw new TypeError('Failed to fetch')
  return json({})
}

function applied(init?: RequestInit) {
  const { mutations } = JSON.parse(String(init?.body)) as {
    mutations: { clientMutationId: string; resourceType: string; operation: string }[]
  }
  return {
    results: mutations.map((mutation) => ({
      ...mutation,
      status: 'APPLIED',
      clientResourceId: 'goal-1',
      resourceId: 41,
      version: 0,
      result: null,
      conflict: null,
      error: null,
    })),
  }
}

const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = String(input).replace(/^\/api/, '')
  server.calls.push(`${init?.method ?? 'GET'} ${path}`)
  if (path === '/auth/csrf') return probeAnswer()
  if (!server.up) throw new TypeError('Failed to fetch')
  if (path === '/auth/me') return json(owner, server.sessionStatus)
  if (path === '/offline-sync/mutations') return json(applied(init))
  return json(['Mercado'])
})

/** How many times the event of the banner's "Tentar novamente" was sent. */
const retried = vi.fn()

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  setOfflineUnlocked(false)
  Object.assign(server, {
    up: true, sessionStatus: 200, probeTakes: 0, probeHangs: false, probing: 0, mostProbing: 0, calls: [],
  })
  retried.mockClear()
  window.addEventListener('finora:retry-connection', retried)
  vi.stubGlobal('fetch', fetchStub)
  document.cookie = 'XSRF-TOKEN=token'
})

afterEach(() => {
  window.removeEventListener('finora:retry-connection', retried)
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

const wait = (ms: number) => act(async () => {
  await vi.advanceTimersByTimeAsync(ms)
})

/** Some request of the app gets no answer, as the notifications poll would. */
async function goDown() {
  server.up = false
  await act(async () => {
    await api.get('/notifications').catch(() => undefined)
  })
}

const state = () => screen.getByRole('status', { name: 'Conexão' }).textContent

/** A page with a list, the banner's button and a dialog open over it. */
function Screen({ seen }: { seen: string[] }) {
  const connection = useConnection()
  const [typed, setTyped] = useState('')
  const list = useQuery({ queryKey: ['transactions'], queryFn: () => api.get<string[]>('/transactions') })
  useEffect(() => {
    seen.push(connection.state)
  })
  return (
    <>
      <output aria-label="Conexão">{connection.state}</output>
      <button type="button" onClick={connection.retry}>Tentar novamente</button>
      <p>{list.data?.join()}</p>
      <dialog open>
        <form>
          <label>
            Descrição
            <input value={typed} onChange={(event) => setTyped(event.target.value)} />
          </label>
        </form>
      </dialog>
    </>
  )
}

/** Opens the page on fake timers, with its list read. */
async function openScreen() {
  vi.useFakeTimers({ toFake: FAKED })
  const seen: string[] = []
  const view = render(
    <QueryClientProvider client={createQueryClient({ queries: { retry: false } })}>
      <ConnectionProvider>
        <Screen seen={seen} />
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  await wait(10)
  expect(screen.getByText('Mercado')).toBeInTheDocument()
  return { seen, unmount: view.unmount }
}

describe('the API comes back', () => {
  it('is noticed within seconds, with a dialog open and nothing clicked', async () => {
    await openScreen()
    await goDown()
    await wait(20_000)
    expect(state()).toBe('RECONNECTING')

    server.up = true
    await wait(3_000)

    expect(state()).toBe('ONLINE')
    expect(onlineManager.isOnline()).toBe(true)
    expect(retried).toHaveBeenCalledTimes(1)
  })

  it('drops an answer older than newer news, and asks again', async () => {
    await openScreen()
    await goDown()
    server.probeTakes = 1_000
    await wait(3_500)

    server.up = true
    act(() => reportApiReachability(false))
    await wait(600)
    expect(state()).toBe('RECONNECTING')
    expect(retried).not.toHaveBeenCalled()

    await wait(4_000)
    expect(state()).toBe('ONLINE')
    expect(retried).toHaveBeenCalledTimes(1)
  })

  it('does not drop the answer to the button because the timer asked meanwhile', async () => {
    await openScreen()
    await goDown()
    let answer: (response: Response) => void = () => {}
    fetchStub.mockImplementationOnce(
      () => new Promise<Response>((resolve) => {
        answer = resolve
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))

    await wait(7_000)
    expect(server.probes()).toBeGreaterThan(0)
    expect(state()).toBe('RECONNECTING')
    // Back up only now: the timer's questions all went unanswered.
    server.up = true
    answer(json({}))
    await wait(0)

    expect(state()).toBe('ONLINE')
  })
})

describe('the API stays down', () => {
  it('is asked one question at a time for ten minutes, and nothing on screen changes', async () => {
    const { seen } = await openScreen()
    fireEvent.change(screen.getByLabelText('Descrição'), { target: { value: 'Padaria' } })
    server.probeTakes = 5_000
    await goDown()
    const before = seen.length

    await wait(600_000)

    // 3 s of pause after each answer that took 5 s.
    expect(server.probes()).toBeGreaterThanOrEqual(70)
    expect(server.probes()).toBeLessThanOrEqual(75)
    expect(server.mostProbing).toBe(1)
    expect(new Set(seen.slice(before - 1))).toEqual(new Set(['RECONNECTING']))
    expect(retried).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Descrição')).toHaveValue('Padaria')
  })

  it('does not pile up questions behind one that never ends', async () => {
    await openScreen()
    server.probeHangs = true
    await goDown()

    await wait(600_000)

    expect(server.probes()).toBe(1)
    expect(state()).toBe('RECONNECTING')
  })

  it('does not start a second round of questions when the wording turns to offline', async () => {
    await openScreen()
    server.probeHangs = true
    await goDown()
    await wait(3_000)
    server.probeHangs = false

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await act(async () => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(state()).toBe('OFFLINE')
    await wait(60_000)

    // The timer's, still unanswered, and the one the lost network asked.
    expect(server.probes()).toBe(2)
  })
})

describe('when nothing is asked', () => {
  it('sends no probe while online', async () => {
    await openScreen()

    await wait(600_000)

    expect(server.probes()).toBe(0)
  })

  it('stops once the API answers', async () => {
    await openScreen()
    await goDown()
    server.up = true
    await wait(3_000)

    await wait(600_000)

    expect(server.probes()).toBe(1)
  })

  it.each([
    ['between two questions', 0],
    ['while a question is out', 1_000],
  ])('stops when the provider goes away %s', async (_name, probeTakes) => {
    const { unmount } = await openScreen()
    server.probeTakes = probeTakes
    await goDown()
    await wait(3_500)
    expect(server.probes()).toBe(1)

    unmount()
    await wait(600_000)

    expect(server.probes()).toBe(1)
  })
})

/** Holds the next request until the test says whether it was answered. */
function holdNext() {
  let resolve: (response: Response) => void = () => {}
  let reject: (error: Error) => void = () => {}
  fetchStub.mockImplementationOnce((input, init) => {
    server.calls.push(`${init?.method ?? 'GET'} ${String(input).replace(/^\/api/, '')}`)
    return new Promise<Response>((answered, failed) => {
      resolve = answered
      reject = failed
    })
  })
  return {
    answer: () => act(async () => resolve(json([]))),
    silence: () => act(async () => reject(new TypeError('Failed to fetch'))),
  }
}

/** Sends an ordinary request whose answer the test holds. */
function sendHeld() {
  const request = holdNext()
  void api.get('/notifications')
  return request
}

const loseNetwork = () => act(() => {
  window.dispatchEvent(new Event('offline'))
})

const pressRetry = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
}

describe('news arrives while a question is out', () => {
  it.each([
    ['the network is reported lost', loseNetwork, 'OFFLINE'],
    ['the button is pressed', pressRetry, 'RECONNECTING'],
  ])('notices the silence after an earlier request is answered, when %s', async (_name, askNow, expected) => {
    await openScreen()
    const earlier = sendHeld()
    const question = holdNext()
    askNow()
    server.up = false

    await earlier.answer()
    await question.silence()
    await wait(0)

    expect(state()).toBe(expected)
    expect(server.probes()).toBe(2)
  })

  it.each([
    ['sent before the question', true],
    ['sent after the question', false],
  ])('stays online without blinking when the next question is answered, after a request %s', async (_name, before) => {
    const { seen } = await openScreen()
    const earlier = before ? sendHeld() : null
    const question = holdNext()
    loseNetwork()
    const request = earlier ?? sendHeld()

    await request.answer()
    await question.silence()
    await wait(600_000)

    expect(state()).toBe('ONLINE')
    expect(new Set(seen)).toEqual(new Set(['ONLINE']))
    expect(server.probes()).toBe(2)
  })

  it('does not ask again for a question that a newer one replaced', async () => {
    await openScreen()
    const older = holdNext()
    loseNetwork()
    holdNext()
    pressRetry()

    await older.silence()
    await wait(600_000)

    expect(server.probes()).toBe(2)
    expect(state()).toBe('ONLINE')
  })

  it.each([
    ['with no news', false],
    ['after a late answer', true],
  ])('changes nothing once the provider is gone, %s', async (_name, late) => {
    const { seen, unmount } = await openScreen()
    const earlier = sendHeld()
    const question = holdNext()
    loseNetwork()
    if (late) await earlier.answer()
    const before = seen.length

    unmount()
    await question.silence()
    await wait(600_000)

    expect(server.probes()).toBe(1)
    expect(seen).toHaveLength(before)
    expect(onlineManager.isOnline()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})

/** Stands for the protected app, which replays the queue as AppShell does. */
function App() {
  const vault = useVault()
  useReplayTriggers()
  return (
    <>
      <p>Aplicativo aberto</p>
      <output aria-label="Na fila">{vault.entries.length}</output>
      <button
        type="button"
        onClick={() => void vault.queue({
          resourceType: 'GOAL',
          operation: 'CREATE',
          clientResourceId: 'goal-1',
          baseVersion: null,
          payload: { name: 'Reserva' },
          label: 'Reserva',
        })}
      >
        Anotar
      </button>
    </>
  )
}

function CopyControls() {
  const vault = useVault()
  return (
    <>
      <output aria-label="Cofre">{vault.state}</output>
      <button type="button" onClick={() => void vault.enable(owner, password)}>Criar cópia</button>
    </>
  )
}

function renderGated() {
  return render(
    <QueryClientProvider client={createQueryClient({ queries: { retry: false } })}>
      <ConnectionProvider>
        <VaultProvider>
          <MemoryRouter>
            <CopyControls />
            <Routes>
              <Route path="/" element={<RequireAuth><App /></RequireAuth>} />
              <Route path="/login" element={<p>Tela de entrada</p>} />
            </Routes>
          </MemoryRouter>
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
}

const vaultState = () => screen.getByRole('status', { name: 'Cofre' }).textContent

async function createCopy(user: UserEvent) {
  const first = renderGated()
  await waitFor(() => expect(vaultState()).toBe('ABSENT'))
  await user.click(screen.getByRole('button', { name: 'Criar cópia' }))
  await waitFor(() => expect(vaultState()).toBe('UNLOCKED_ONLINE'), { timeout: 5_000 })
  first.unmount()
}

describe('the API comes back to a copy unlocked offline', { timeout: 20_000 }, () => {
  it('reconnects as the button does and sends the waiting change once', async () => {
    // The vault's own waits are real, so this clock also runs by itself.
    vi.useFakeTimers({ toFake: FAKED, shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })
    await createCopy(user)
    server.up = false
    renderGated()
    await user.type(await screen.findByLabelText('Senha offline'), password)
    await user.click(screen.getByRole('button', { name: 'Desbloquear' }))
    await waitFor(() => expect(vaultState()).toBe('UNLOCKED_OFFLINE'), { timeout: 5_000 })
    await user.click(screen.getByRole('button', { name: 'Anotar' }))
    await waitFor(() => expect(screen.getByRole('status', { name: 'Na fila' })).toHaveTextContent('1'))
    retried.mockClear()

    server.up = true
    await wait(3_000)

    await waitFor(() => expect(vaultState()).toBe('UNLOCKED_ONLINE'))
    await waitFor(() => expect(screen.getByRole('status', { name: 'Na fila' })).toHaveTextContent('0'), { timeout: 5_000 })
    await wait(60_000)
    expect(server.count('POST /offline-sync/mutations')).toBe(1)
    expect(retried).toHaveBeenCalledTimes(1)
  })
})

describe('the API comes back with the session ended', () => {
  it.each([
    ['open when the API went away', true],
    ['opened while the API was away', false],
  ])('shows the login and asks no further, on a screen %s', async (_name, openedUp) => {
    vi.useFakeTimers({ toFake: FAKED, shouldAdvanceTime: true })
    server.up = openedUp
    renderGated()
    if (openedUp) {
      await screen.findByText('Aplicativo aberto')
      await goDown()
    } else {
      await screen.findByRole('button', { name: 'Tentar novamente' })
    }

    server.sessionStatus = 401
    server.up = true
    await wait(3_000)

    expect(await screen.findByText('Tela de entrada')).toBeInTheDocument()
    const asked = server.calls.length
    await wait(600_000)
    expect(server.calls.length).toBe(asked)
  })
})
