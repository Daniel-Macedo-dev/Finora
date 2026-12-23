import 'fake-indexeddb/auto'
import { focusManager, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Suspense } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import { AUTH_ME_KEY } from '../features/auth/api'
import type { AuthUser } from '../features/auth/types'
import { api, ApiError } from '../lib/api'
import { PwaProvider } from '../pwa/PwaProvider'
import { ConnectionProvider, createQueryClient } from './connection'
import { resetCoordination } from './outbox/coordination'
import { setOfflineUnlocked } from './session'
import { createVault, emptyPayload } from './vaultCrypto'
import { useVault, VaultProvider } from './VaultProvider'
import { deleteVault, saveVault } from './vaultStorage'

/**
 * Another tab signed in as somebody else while this one stayed on a screen:
 * once it learns that, the screen shows the new account's data.
 */

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: () => ({
    needRefresh: [false, () => {}],
    offlineReady: [false, () => {}],
    updateServiceWorker: async () => {},
  }),
}))

const ana: AuthUser = {
  id: 7,
  displayName: 'Ana',
  username: 'ana',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00Z',
}
const bia: AuthUser = { ...ana, id: 8, displayName: 'Bia', username: 'bia' }
const goalOf = ({ id, displayName }: AuthUser) => ({
  id,
  name: `Meta de ${displayName}`,
  currency: 'BRL',
  targetAmount: 100,
  currentAmount: 10,
  remainingAmount: 90,
  percentAchieved: 10,
  targetDate: null,
  status: 'IN_PROGRESS',
  suggestedMonthlyContribution: null,
  version: 0,
})
const emptyPage = { content: [], unreadCount: 0, count: 0, totalElements: 0, totalPages: 0, page: 0, size: 20 }
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

const password = 'senha-local-segura'

/** The account of the browser's cookie. */
let account = ana
/** The API cannot be reached. */
let down = false
/** Paths whose next request is answered only when released. */
const held = new Map<string, Promise<void>>()

async function answer(input: unknown): Promise<Response> {
  if (down) throw new TypeError('Failed to fetch')
  const path = String(input).replace(/^\/api/, '')
  // Read as the request arrives: the cookie it carried.
  const who = account
  const wait = held.get(path)
  held.delete(path)
  await wait
  if (path === '/auth/me') return json(who)
  if (path === '/goals') return json([goalOf(who)])
  if (path === '/settings') return json({ baseCurrency: 'BRL' })
  if (path.startsWith('/notifications')) return json(emptyPage)
  return json([])
}

/** A wait that stays safe on a loaded host. */
const SLOW = { timeout: 10_000 }

function hold(path: string) {
  let release = () => {}
  held.set(path, new Promise<void>((resolve) => (release = resolve)))
  return {
    asked: () => waitFor(() => expect(held.has(path)).toBe(false), SLOW),
    release: () => act(async () => release()),
  }
}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  setOfflineUnlocked(false)
  account = ana
  down = false
  held.clear()
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('fetch', vi.fn(answer))
})

afterEach(() => {
  focusManager.setFocused(undefined)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const shellNames = ({ displayName }: AuthUser) =>
  screen.queryAllByLabelText(`Perfil de ${displayName}`).length > 0
const goalsShown = ({ displayName }: AuthUser) =>
  screen.queryAllByText(new RegExp(`Meta de ${displayName}`)).length

/** The whole app on /goals, as main.tsx mounts it, signed in as Ana. */
async function openGoals() {
  const client = createQueryClient({
    queries: { staleTime: 30_000, retry: false },
    onQueryError: (error) => {
      if (error instanceof ApiError && error.isUnauthenticated) client.setQueryData(AUTH_ME_KEY, null)
    },
  })
  const ref = { client } as { client: typeof client; vault: ReturnType<typeof useVault> }
  function Probe() {
    ref.vault = useVault()
    return null
  }
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider>
          <Probe />
          <PwaProvider>
            <MemoryRouter initialEntries={['/goals']}>
              <Suspense fallback="...">
                <App />
              </Suspense>
            </MemoryRouter>
          </PwaProvider>
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(goalsShown(ana)).toBeGreaterThan(0), SLOW)
  // Who is signed in is said at the foot of "Ir para…": left open to be read.
  fireEvent.click(screen.getByRole('button', { name: 'Ir para…' }))
  expect(shellNames(ana)).toBe(true)
  return ref
}

/** What the screen shows once only this answer is in. */
const arrival: Record<string, () => void> = {
  '/goals': () => expect(goalsShown(bia)).toBeGreaterThan(0),
  '/auth/me': () => expect(shellNames(bia)).toBe(true),
}

const orders = [
  { first: '/goals', second: '/auth/me' },
  { first: '/auth/me', second: '/goals' },
]

describe.each([
  { copy: 'with no offline copy', unlocked: false },
  { copy: "with Ana's offline copy unlocked", unlocked: true },
])('back on a tab whose cookie is now of another account, $copy', ({ unlocked }) => {
  it.each(orders)('shows that account when $first answers first', async ({ first, second }) => {
    const tab = await openGoals()
    if (unlocked) {
      await act(() => tab.vault.enable(ana, password))
      expect(tab.vault.state).toBe('UNLOCKED_ONLINE')
    }

    // Six minutes later the person comes back to this tab.
    account = bia
    const answers = [hold(first), hold(second)]
    const later = Date.now() + 6 * 60_000
    vi.spyOn(Date, 'now').mockImplementation(() => later)
    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })
    for (const request of answers) await request.asked()

    await answers[0].release()
    await waitFor(arrival[first], SLOW)
    await answers[1].release()

    await waitFor(() => {
      expect(shellNames(bia)).toBe(true)
      expect(goalsShown(ana)).toBe(0)
      expect(goalsShown(bia)).toBeGreaterThan(0)
    }, SLOW)
    if (unlocked) expect(tab.vault.state).toBe('LOCKED')
  }, 40_000)
})

describe('a read sent as Ana and answered once the tab knows the session is Bia', () => {
  it('leaves nothing of Ana on screen or in the query cache', async () => {
    const tab = await openGoals()
    const asAna = hold('/goals')
    act(() => void tab.client.refetchQueries({ queryKey: ['goals'] }))
    await asAna.asked()

    // Bia's own read is held too, so it cannot cover up Ana's late answer.
    account = bia
    const asBia = hold('/goals')
    await act(() => tab.client.refetchQueries({ queryKey: AUTH_ME_KEY }))
    await asBia.asked()
    await asAna.release()
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

    const cached = () =>
      JSON.stringify(tab.client.getQueryCache().getAll().map((query) => query.state.data))
    expect(goalsShown(ana)).toBe(0)
    expect(cached()).not.toContain('Ana')

    await asBia.release()
    await waitFor(() => expect(goalsShown(bia)).toBeGreaterThan(0), SLOW)
    expect(goalsShown(ana)).toBe(0)
    expect(cached()).not.toContain('Ana')
  }, 40_000)
})

// A copy opened with no connection, before this tab had any answer about the
// session: hearing of Bia is then no change of session, and only the closing of
// the copy drops what is on screen. The pages of the app may be drawn again when
// it closes, which would hide a query removed from under them; this one is not.
describe("a screen over Ana's copy opened offline, when the first account heard of is Bia", () => {
  function Goals() {
    const { data } = useQuery({ queryKey: ['goals'], queryFn: () => api.get<{ name: string }[]>('/goals') })
    return <p>{data?.map((goal) => goal.name).join()}</p>
  }

  it("shows Bia's data", async () => {
    const now = Date.now()
    const { encrypted } = await createVault(
      emptyPayload(ana, new Date(now).toISOString(), [
        { queryKey: ['goals'], data: [goalOf(ana)], dataUpdatedAt: now },
      ]),
      password,
    )
    await saveVault(encrypted)
    down = true
    const client = createQueryClient({ queries: { retry: false } })
    const ref = {} as { vault: ReturnType<typeof useVault> }
    function Probe() {
      ref.vault = useVault()
      return null
    }
    render(
      <QueryClientProvider client={client}>
        <VaultProvider>
          <Probe />
          <Goals />
        </VaultProvider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(ref.vault.state).toBe('LOCKED'), SLOW)
    await act(() => ref.vault.unlock(password, false))
    await screen.findByText('Meta de Ana', undefined, SLOW)

    down = false
    account = bia
    await act(() => client.fetchQuery({ queryKey: AUTH_ME_KEY, queryFn: () => api.get('/auth/me') }))

    await screen.findByText('Meta de Bia', undefined, SLOW)
    expect(screen.queryByText('Meta de Ana')).not.toBeInTheDocument()
    expect(ref.vault.state).toBe('LOCKED')
  }, 40_000)
})
