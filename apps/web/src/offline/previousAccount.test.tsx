import 'fake-indexeddb/auto'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Suspense, useEffect, useState, type ReactNode } from 'react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import { AUTH_ME_KEY } from '../features/auth/api'
import type { AuthUser } from '../features/auth/types'
import { useOccurrenceLink } from '../features/commitments/api'
import { useExchangeRates } from '../features/exchange-rates/api'
import { useConversionInventory } from '../features/legacy-conversions/api'
import OfflineSettings from '../features/settings/OfflineSettings'
import { api, ApiError } from '../lib/api'
import { PwaProvider } from '../pwa/PwaProvider'
import { ConnectionProvider, createQueryClient } from './connection'
import { resetCoordination } from './outbox/coordination'
import { queueMutation } from './outbox/queue'
import { setOfflineUnlocked } from './session'
import { createVault, emptyPayload, unlockVault, type OfflineQuery } from './vaultCrypto'
import { useVault, VaultProvider } from './VaultProvider'
import { deleteVault, loadVault, saveVault } from './vaultStorage'

/**
 * One window: whoever signs in sees nothing of the account signed in before,
 * neither on screen nor inside the offline copy.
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
const password = 'senha-local-segura'
const SLOW = { timeout: 10_000 }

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
const settingsOf = ({ id }: AuthUser) => ({
  baseCurrency: 'BRL',
  baseCurrencyChangeable: true,
  minimumCashBuffer: id === ana.id ? 1111 : 2222,
  maxInstallmentCommitmentRatio: 0.3,
  monthlyOpportunityRate: 0.01,
  budgetWarningThreshold: 0.8,
})
const preferencesOf = ({ id }: AuthUser) => ({
  enabled: true,
  recurringDueEnabled: true,
  invoiceDueEnabled: true,
  executionFailureEnabled: true,
  cashRiskEnabled: true,
  browserEnabled: false,
  browserShowAmounts: false,
  upcomingLeadDays: id === ana.id ? 3 : 9,
  browserMinimumSeverity: 'WARNING',
})
const pageOf = (content: unknown[]) => ({
  content,
  unreadCount: 0,
  count: 0,
  totalElements: content.length * 2,
  totalPages: 2,
  page: 0,
  size: 20,
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const server = {
  /** The account of the browser's cookie; null once nobody is signed in. */
  account: ana as AuthUser | null,
  down: false,
  /** `METHOD /path` whose next request waits to be released. */
  held: new Map<string, Promise<void>>(),
  /** `METHOD /path` answering this status from now on. */
  failing: new Map<string, number>(),
  claims: [] as unknown[],
}

async function answer(input: unknown, init?: RequestInit): Promise<Response> {
  if (server.down) throw new TypeError('Failed to fetch')
  const path = String(input).replace(/^\/api/, '')
  const method = (init?.method ?? 'GET').toUpperCase()
  const request = `${method} ${path}`
  // Read as the request arrives: the cookie it carried.
  const who = server.account
  const wait = server.held.get(request)
  server.held.delete(request)
  await wait
  if (path === '/auth/login') {
    server.account = String(init?.body).includes('"bia"') ? bia : ana
    return json(server.account)
  }
  if (path === '/auth/logout') {
    server.account = null
    return new Response(null, { status: 204 })
  }
  if (!who || (!server.account && path === '/auth/me')) {
    return json({ code: 'AUTH_UNAUTHENTICATED', detail: 'Sessão encerrada.' }, 401)
  }
  const failure = server.failing.get(request)
  if (failure) return json({ detail: 'Falhou.' }, failure)
  if (path === '/auth/me') return json(who)
  if (path === '/goals') return json([goalOf(who)])
  if (path === '/settings') {
    return json(method === 'PUT' ? { ...settingsOf(who), ...JSON.parse(String(init?.body)) } : settingsOf(who))
  }
  if (path === '/notification-preferences') {
    return json(method === 'PUT' ? JSON.parse(String(init?.body)) : preferencesOf(who))
  }
  if (path === '/notifications/browser-claims') return json(server.claims)
  if (path === '/notifications/unread-count') return json({ count: 0 })
  if (path.startsWith('/notifications')) return json(pageOf([]))
  // The home, where signing in lands.
  if (path.startsWith('/dashboard')) {
    return json({ baseCurrency: 'BRL', accountBalances: { byCurrency: [], converted: null } })
  }
  if (path.startsWith('/forecast')) {
    return json({ to: '2000-01-01', baseCurrency: 'BRL', events: [], byCurrency: [] })
  }
  if (path.startsWith('/transactions')) return json(pageOf([]))
  return json([])
}

function hold(request: string) {
  let release = () => {}
  server.held.set(request, new Promise<void>((resolve) => (release = resolve)))
  return {
    asked: () => waitFor(() => expect(server.held.has(request)).toBe(false), SLOW),
    release: () =>
      act(async () => {
        release()
        await new Promise((resolve) => setTimeout(resolve, 40))
      }),
  }
}

const settle = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 60))
})

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  setOfflineUnlocked(false)
  Object.assign(server, {
    account: ana,
    down: false,
    held: new Map(),
    failing: new Map(),
    claims: [],
  })
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('fetch', vi.fn(answer))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** As main.tsx does. */
function appClient() {
  const client: QueryClient = createQueryClient({
    queries: { staleTime: 30_000, retry: false },
    onQueryError: (error) => {
      if (error instanceof ApiError && error.isUnauthenticated) client.setQueryData(AUTH_ME_KEY, null)
    },
  })
  return client
}

type Vault = ReturnType<typeof useVault>

/** The whole app, as main.tsx mounts it. */
async function openApp(path: string, extra?: ReactNode) {
  const client = appClient()
  const ref = {} as { vault: Vault }
  const visited: string[] = []
  function Probe() {
    ref.vault = useVault()
    const location = useLocation()
    useEffect(() => {
      visited.push(location.pathname)
    }, [location])
    return null
  }
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider>
          <PwaProvider>
            <MemoryRouter initialEntries={[path]}>
              <Probe />
              {extra}
              <Suspense fallback="...">
                <App />
              </Suspense>
            </MemoryRouter>
          </PwaProvider>
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  await expectSignedInAs(ana)
  return { client, ref, visited }
}

/** The other destinations, the profile and the sign-out live in "Ir para…". */
async function openGoTo() {
  await userEvent.click(await screen.findByRole('button', { name: 'Ir para…' }, SLOW))
  return screen.getByRole('dialog', { name: 'Ir para' })
}

async function expectSignedInAs({ displayName }: AuthUser) {
  const dialog = await openGoTo()
  await within(dialog).findByLabelText(`Perfil de ${displayName}`, undefined, SLOW)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))
}

async function signOut() {
  const dialog = await openGoTo()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Sair da conta' }))
  await screen.findByRole('button', { name: 'Entrar' }, SLOW)
}

async function signIn(who: AuthUser) {
  await userEvent.type(screen.getByLabelText('Usuário'), who.username)
  await userEvent.type(screen.getByLabelText('Senha', { selector: 'input' }), 'senha-da-conta')
  await userEvent.click(screen.getByRole('button', { name: 'Entrar' }))
  await expectSignedInAs(who)
}

async function goTo(name: string) {
  const dialog = await openGoTo()
  await userEvent.click(within(dialog).getByRole('link', { name }))
}

describe('signing out with a page open, then another account signing in', () => {
  it.each([
    { read: 'answers', failing: false },
    { read: 'fails', failing: true },
  ])('draws no row or open form of Ana when the first read of Bia $read', async ({ failing }) => {
    await openApp('/goals')
    await screen.findAllByText(/Meta de Ana/, undefined, SLOW)
    await userEvent.click(screen.getAllByRole('button', { name: 'Nova meta' })[0])
    await screen.findByRole('dialog', { name: 'Nova meta' })

    await signOut()
    if (failing) server.failing.set('GET /goals', 500)
    await signIn(bia)
    await goTo('Metas')
    if (failing) await screen.findByRole('alert', undefined, SLOW)
    else await screen.findAllByText(/Meta de Bia/, undefined, SLOW)

    expect(screen.queryAllByText(/Meta de Ana/)).toEqual([])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  }, 40_000)

  it('drops a read of Ana answered after Bia signed in', async () => {
    const held = hold('GET /goals')
    const { client } = await openApp('/goals')
    await held.asked()

    await signOut()
    await signIn(bia)
    await goTo('Metas')
    await screen.findAllByText(/Meta de Bia/, undefined, SLOW)
    await held.release()

    expect(screen.queryAllByText(/Meta de Ana/)).toEqual([])
    expect(JSON.stringify(client.getQueryData(['goals']))).not.toContain('Ana')
  }, 40_000)
})

const bufferField = () => screen.findByLabelText(/Reserva mínima de caixa/, undefined, SLOW)

describe('a save of Ana answered after Bia signed in', () => {
  async function leaveForBia(held: ReturnType<typeof hold>) {
    await held.asked()
    await signOut()
    await signIn(bia)
    await goTo('Configurações')
    expect(await bufferField()).toHaveValue('2222,00')
    await held.release()
  }

  it('the settings save enters neither the cache nor the screen', async () => {
    const { client } = await openApp('/settings')
    const field = await bufferField()
    await userEvent.clear(field)
    await userEvent.type(field, '3333')
    const held = hold('PUT /settings')
    await userEvent.click(screen.getByRole('button', { name: 'Salvar premissas' }))

    await leaveForBia(held)

    expect(client.getQueryData(['settings'])).toEqual(settingsOf(bia))
    expect(await bufferField()).toHaveValue('2222,00')
    expect(screen.queryByText('Configurações salvas.')).not.toBeInTheDocument()
  }, 40_000)

  it('the base currency save enters neither the cache nor the screen', async () => {
    const { client } = await openApp('/settings')
    await bufferField()
    await userEvent.selectOptions(screen.getByLabelText('Moeda base', { selector: 'select' }), 'EUR')
    const held = hold('PUT /settings')
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar troca' }))

    await leaveForBia(held)

    expect(client.getQueryData(['settings'])).toEqual(settingsOf(bia))
    expect(screen.getByLabelText('Moeda base', { selector: 'select' })).toHaveValue('BRL')
    expect(screen.queryByText(/Moeda base alterada/)).not.toBeInTheDocument()
  }, 40_000)

  it('the notification preferences save enters neither the cache nor the screen', async () => {
    const { client } = await openApp('/settings')
    const save = await screen.findByRole('button', { name: 'Salvar notificações' }, SLOW)
    const held = hold('PUT /notification-preferences')
    await userEvent.click(save)

    await leaveForBia(held)

    expect(client.getQueryData(['notification-preferences'])).toEqual(preferencesOf(bia))
    expect(screen.getByLabelText('Dias de antecedência')).toHaveValue(9)
    expect(screen.queryByText('Preferências de notificação salvas.')).not.toBeInTheDocument()
  }, 40_000)
})

/** A list that stays mounted while the account changes, showing the rows it has. */
const lists = [
  {
    name: 'exchange rates',
    path: (page: number) => `GET /exchange-rates?page=${page}&size=20`,
    useList: (page: number) => useExchangeRates({ page }),
    body: (row: string) => pageOf([{ row }]),
  },
  {
    name: 'legacy conversions',
    path: (page: number) => `GET /legacy-conversions?page=${page}&size=20`,
    useList: (page: number) => useConversionInventory({ page }),
    body: (row: string) => ({ items: [], page: pageOf([{ row }]) }),
  },
]

describe.each(lists)('the previous page of $name kept on screen', ({ path, useList, body }) => {
  function mountList() {
    const client = appClient()
    client.setQueryData(AUTH_ME_KEY, ana)
    const view = {} as { turn(page: number): void }
    function List() {
      const [page, setPage] = useState(0)
      view.turn = setPage
      const list = useList(page)
      return <output>{JSON.stringify(list.data ?? 'carregando')}</output>
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const request = `GET ${String(input).replace(/^\/api/, '')}`
        const who = server.account!
        const wait = server.held.get(request)
        server.held.delete(request)
        await wait
        return json(body(`linha de ${who.displayName}`))
      }),
    )
    render(
      <QueryClientProvider client={client}>
        <List />
      </QueryClientProvider>,
    )
    return { client, view, shown: () => screen.getByRole('status').textContent }
  }

  it('is kept while the next page of the same account loads', async () => {
    const list = mountList()
    await waitFor(() => expect(list.shown()).toContain('linha de Ana'), SLOW)
    const next = hold(path(1))

    act(() => list.view.turn(1))
    await next.asked()

    expect(list.shown()).toContain('linha de Ana')
    await next.release()
  })

  it.each([
    { change: 'signs out and Bia signs in', signsOut: true },
    { change: 'is replaced by Bia', signsOut: false },
  ])('is gone once Ana $change, while Bia still loads', async ({ signsOut }) => {
    const list = mountList()
    await waitFor(() => expect(list.shown()).toContain('linha de Ana'), SLOW)
    const asA = hold(path(1))
    act(() => list.view.turn(1))
    await asA.asked()

    server.account = bia
    const asB = hold(path(1))
    await act(async () => {
      if (signsOut) list.client.setQueryData(AUTH_ME_KEY, null)
      list.client.setQueryData(AUTH_ME_KEY, bia)
    })
    await settle()

    expect(list.shown()).not.toContain('linha de Ana')
    await asA.release()
    expect(list.shown()).not.toContain('linha de Ana')
    await asB.release()
    await waitFor(() => expect(list.shown()).toContain('linha de Bia'), SLOW)
  })
})

/** Ana's copy open, with the app on a page. */
async function openWithCopy(extra?: ReactNode) {
  const app = await openApp('/goals', extra)
  await screen.findAllByText(/Meta de Ana/, undefined, SLOW)
  await act(() => app.ref.vault.enable(ana, password))
  expect(app.ref.vault.state).toBe('UNLOCKED_ONLINE')
  return app
}

async function expectSessionEnded({ ref, visited }: Awaited<ReturnType<typeof openApp>>) {
  await screen.findByRole('button', { name: 'Entrar' }, SLOW)
  await settle()
  expect(ref.vault.state).toBe('LOCKED')
  expect(visited.filter((path) => path === '/login')).toHaveLength(1)
}

/** The browser allows alerts, and keeps those the app raises. */
function allowAlerts() {
  const raised: { onclick?: () => void }[] = []
  class Alert {
    static permission = 'granted'
    onclick?: () => void
    constructor() {
      raised.push(this)
    }
    close() {}
  }
  vi.stubGlobal('Notification', Alert)
  return raised
}

// Only that request answers 401: no later read may be what ends the session.
describe('a session that ends on a request no screen reads', () => {
  it('claiming browser alerts', async () => {
    allowAlerts()
    const app = await openWithCopy()
    await settle()
    server.failing.set('POST /notifications/browser-claims', 401)

    act(() => void window.dispatchEvent(new Event('focus')))

    await expectSessionEnded(app)
  }, 40_000)

  it('marking an alert as read when it is clicked', async () => {
    const raised = allowAlerts()
    server.claims = [{ id: 5, revision: 1, title: 'Fatura', route: '/goals', amount: null, currency: null }]
    const app = await openWithCopy()
    await waitFor(() => expect(raised.length).toBeGreaterThan(0), SLOW)
    server.failing.set('POST /notifications/5/read', 401)

    act(() => raised[0].onclick!())

    await expectSessionEnded(app)
  }, 40_000)

  it('reconciling the inbox after a commitment link', async () => {
    const link = {} as { send(): void }
    function Link() {
      const mutation = useOccurrenceLink(1)
      link.send = () => mutation.mutate({ date: '2026-01-10', entry: null })
      return null
    }
    const app = await openWithCopy(<Link />)
    await settle()
    server.failing.set('POST /notifications/sync', 401)

    act(() => link.send())

    await expectSessionEnded(app)
  }, 40_000)
})

/** A copy as written before the views were read by the preparation itself. */
const oldViews = (now: number): OfflineQuery[] => [
  { queryKey: ['goals'], data: [goalOf(ana)], dataUpdatedAt: now },
  { queryKey: ['wishlist', 5], data: { name: 'Desejo de Bia' }, dataUpdatedAt: now },
  { queryKey: ['budgets', '2025-01'], data: [{ name: 'Orçamento de Bia' }], dataUpdatedAt: now },
]

async function storeOldCopy({ queued }: { queued: boolean }) {
  const now = Date.now()
  let payload = emptyPayload(ana, new Date(now).toISOString(), oldViews(now))
  if (queued) {
    payload = queueMutation(payload, {
      resourceType: 'GOAL',
      operation: 'CREATE',
      clientResourceId: 'goal-1',
      baseVersion: null,
      payload: { name: 'Reserva' },
      label: 'Reserva',
    }).payload
  }
  const { encrypted } = await createVault(payload, password)
  await saveVault(encrypted)
  return payload
}

const stored = async () => (await unlockVault((await loadVault())!, password)).payload

async function openSettingsOfCopy() {
  const client = appClient()
  client.setQueryData(AUTH_ME_KEY, ana)
  const ref = {} as { vault: Vault }
  function Probe() {
    ref.vault = useVault()
    return null
  }
  render(
    <QueryClientProvider client={client}>
      <VaultProvider>
        <PwaProvider>
          <Probe />
          <MemoryRouter>
            <OfflineSettings />
          </MemoryRouter>
        </PwaProvider>
      </VaultProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(ref.vault.state).toBe('LOCKED'), SLOW)
  await act(() => ref.vault.unlock(password, true))
  return { client, ref }
}

async function refreshFromScreen() {
  await userEvent.type(screen.getByLabelText('Senha offline para atualizar'), password)
  await userEvent.click(screen.getByRole('button', { name: 'Atualizar dados offline' }))
}

const removedSentence = /o que não pôde ser lido de novo foi removido da cópia/

describe('a copy written the old way, holding answers of another account', () => {
  it.each([
    { queue: 'empty', queued: false },
    { queue: 'waiting', queued: true },
  ])('drops them at an online refresh and says so, its queue $queue', async ({ queued }) => {
    const before = await storeOldCopy({ queued })
    const { client } = await openSettingsOfCopy()

    await refreshFromScreen()

    const status = await screen.findByText(/Dados offline atualizados/, undefined, SLOW)
    expect(within(status).getByText(removedSentence, { exact: false })).toBe(status)
    const after = await stored()
    expect(JSON.stringify(after.queries)).not.toContain('Bia')
    expect(after.outbox).toEqual(before.outbox)
    expect(JSON.stringify(client.getQueryCache().getAll().map((query) => query.state.data)))
      .not.toContain('Bia')
  }, 40_000)

  it('keeps everything when the API cannot be reached', async () => {
    await storeOldCopy({ queued: true })
    await openSettingsOfCopy()
    const before = await loadVault()
    server.down = true

    await refreshFromScreen()

    await screen.findByText(/O Finora não respondeu\. Tente de novo/, undefined, SLOW)
    expect(await loadVault()).toStrictEqual(before)
  }, 40_000)

  it('is new after that refresh: the next one says nothing and waits for the queue', async () => {
    await storeOldCopy({ queued: true })
    const { ref } = await openSettingsOfCopy()
    await act(() => ref.vault.refresh(ana, password))

    await act(async () => {
      await expect(ref.vault.refresh(ana, password)).rejects.toThrow('pendentes')
    })
  }, 40_000)

  it('a copy written the new way keeps a view it cannot read again', async () => {
    const client = appClient()
    client.setQueryData(AUTH_ME_KEY, ana)
    const ref = {} as { vault: Vault }
    function Probe() {
      ref.vault = useVault()
      return null
    }
    render(
      <QueryClientProvider client={client}>
        <VaultProvider>
          <Probe />
        </VaultProvider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(ref.vault.state).toBe('ABSENT'), SLOW)
    await client.fetchQuery({ queryKey: ['wishlist', 5], queryFn: () => api.get('/wishlist/5') })
    await act(() => ref.vault.enable(ana, password))
    act(() => ref.vault.lock())
    client.setQueryData(AUTH_ME_KEY, ana)

    let removed: unknown
    await act(async () => {
      removed = await ref.vault.refresh(ana, password)
    })

    expect(removed).toBe(false)
    expect((await stored()).queries.map((query) => query.queryKey)).toContainEqual(['wishlist', 5])
  }, 40_000)
})

describe('a session read that fails', () => {
  it.each([
    { failure: 'a 500', fail: () => server.failing.set('GET /auth/me', 500) },
    { failure: 'the network', fail: () => (server.down = true) },
  ])('is no change of account: $failure', async ({ fail }) => {
    const { client, ref } = await openWithCopy()
    const before = await loadVault()
    fail()

    await act(async () => {
      await client.refetchQueries({ queryKey: AUTH_ME_KEY })
    })

    expect(ref.vault.state).toBe('UNLOCKED_ONLINE')
    expect(client.getQueryData(['goals'])).toEqual([goalOf(ana)])
    expect(await loadVault()).toStrictEqual(before)
  }, 40_000)

  it('and the same account signing in again keeps its copy', async () => {
    const { client, ref } = await openWithCopy()
    const before = await loadVault()
    server.account = null
    await act(async () => {
      await client.refetchQueries({ queryKey: AUTH_ME_KEY })
    })
    await screen.findByRole('button', { name: 'Entrar' }, SLOW)

    await signIn(ana)

    expect(await loadVault()).toStrictEqual(before)
    await act(() => ref.vault.unlock(password, true))
    expect(ref.vault.state).toBe('UNLOCKED_ONLINE')
  }, 40_000)
})
