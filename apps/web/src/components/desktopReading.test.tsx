import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import BudgetsPage from '../features/budgets/BudgetsPage'
import TransactionsPage from '../features/transactions/TransactionsPage'
import WishlistItemPage from '../features/wishlist/WishlistItemPage'
import WishlistPage from '../features/wishlist/WishlistPage'
import { todayIso } from '../lib/month'
import AppShell from './AppShell'

/**
 * With the copy unlocked offline the Windows app is read-only, and reading is
 * whole: what only changes what is shown stays enabled, what writes does not.
 * Each case lists every enabled button of the page, so a write button left
 * enabled fails it as much as a reading one left disabled.
 */

const vault = {
  state: 'UNLOCKED_OFFLINE',
  owner: null,
  counts: { total: 0, pending: 0, blocked: 0, syncing: 0, conflicts: 0, retryable: 0, permanent: 0 },
  destructiveRisk: 'KNOWN_SAFE',
  updatedAt: null,
  size: null,
  error: null,
  entries: [],
  mappings: [],
  autoSync: true,
  lock: vi.fn(),
}

vi.mock('../offline/VaultProvider', () => ({
  useVault: () => vault,
  useOptionalVault: () => vault,
}))
vi.mock('../features/auth/api', () => ({
  useCurrentUser: () => ({
    data: { id: 1, displayName: 'Dona', username: 'dona.sintetica', hasRecoveryCode: true },
  }),
  useLogout: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('../offline/connection', () => ({
  useConnection: () => ({ state: 'OFFLINE', retry: vi.fn() }),
  reportApiReachability: () => undefined,
}))
vi.mock('../pwa/PwaProvider', () => ({ usePwa: () => ({ updateAvailable: false }) }))
vi.mock('../offline/useVaultRemoval', () => ({
  useVaultRemoval: () => ({ risk: 'NO_LOCAL_COPY', settling: false, confirming: false }),
}))
vi.mock('../offline/VaultDeletionDialog', () => ({ default: () => null }))
vi.mock('../features/offline-sync/useReplayTriggers', () => ({ useReplayTriggers: () => undefined }))
vi.mock('../features/offline-sync/SyncIndicator', () => ({ default: () => null }))
vi.mock('../features/notifications/NotificationBell', () => ({ default: () => null }))
vi.mock('recharts', () => ({
  CartesianGrid: () => null,
  Line: () => null,
  ReferenceLine: () => null,
  LineChart: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: () => null,
}))

const browserAgent = navigator.userAgent

function setUserAgent(value: string) {
  Object.defineProperty(navigator, 'userAgent', { value, configurable: true })
}

beforeEach(() => setUserAgent('Mozilla/5.0 Chrome/140.0 Electron/38.0.0 Safari/537.36'))

afterEach(() => {
  setUserAgent(browserAgent)
  vi.unstubAllGlobals()
})

/** Answers by the first path fragment the URL contains; anything else is an empty list. */
function answer(routes: [string, (url: string) => unknown][]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      const found = routes.find(([fragment]) => url.includes(fragment))
      const body = found ? found[1](url) : []
      if (body instanceof Response) return body
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
}

function open(path: string, route: string, page: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path={route} element={page} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function main(): HTMLElement {
  return document.getElementById('main-content')!
}

/**
 * The accessible names (or the text) of the page's enabled buttons, in page order.
 * The shell's own "Bloquear dados offline" is not one of the page's.
 */
function enabled(): string[] {
  return [...main().querySelectorAll<HTMLButtonElement>('button:not([data-offline-allowed])')]
    .filter((button) => !button.disabled)
    .map((button) => (button.getAttribute('aria-label') ?? button.textContent ?? '').trim())
}

/** Lets the shell's sweep, which runs a frame after the page changes, catch up. */
async function swept() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)))
}

/** Asked twice: a button just drawn is enabled until the sweep reaches it. */
async function expectEnabled(names: string[]) {
  await waitFor(() => expect(enabled()).toEqual(names))
  await swept()
  expect(enabled()).toEqual(names)
}

const noTotals = { byCurrency: [], converted: null }
const month = ['Mês anterior', 'Próximo mês']

function transactionsApi() {
  const money = (amount: number) => ({ byCurrency: [{ currency: 'BRL', amount }] })
  answer([
    ['/dashboard', () => ({
      baseCurrency: 'BRL', income: money(100), expense: money(10), monthResult: money(90),
    })],
    ['/transactions', (url) => {
      const page = Number(new URL(url, 'http://localhost').searchParams.get('page') ?? 0)
      const none = url.includes('search=')
      return {
        content: none ? [] : [{
          id: page + 1, type: 'EXPENSE', amount: 10, currency: 'BRL',
          description: `Mercado ${page + 1}`, date: todayIso(), category: { id: 1, name: 'Casa', type: 'EXPENSE' },
          account: null, paymentMethod: null, legacyCredit: false, financiallyActive: true,
          legacyConversionStatus: null, generatedCardPurchaseId: null, wishlistItemId: null,
          notes: null, version: 1,
        }],
        page, size: 1, totalElements: none ? 0 : 2, totalPages: none ? 0 : 2,
      }
    }],
  ])
}

describe('reading the offline copy in the Windows app', () => {
  it('keeps the month, the filters, the summary and the pages of /transactions', async () => {
    transactionsApi()
    open('/transactions', '/transactions', <TransactionsPage />)
    const user = userEvent.setup()

    await screen.findByText('Mercado 1')
    const toggle = await screen.findByRole('button', { name: /^Saldo em BRL/ })
    await expectEnabled([...month, 'Filtros', toggle.textContent!.trim(), 'Próxima'])
    expect(screen.getByRole('button', { name: 'Nova transação' })).toBeDisabled()

    // The pager's own limits still hold: "Anterior" opens up on the second page.
    await user.click(screen.getByRole('button', { name: 'Próxima' }))
    await screen.findByText('Mercado 2')
    await swept()
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Próxima' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Nova transação' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Ações de Mercado 2' })).toBeDisabled()

    // Drawn after the first sweep, inside the month picker.
    await user.click(screen.getByRole('button', { name: 'Mês anterior' }))
    await screen.findByText('Mercado 1')
    await swept()
    expect(screen.getByRole('button', { name: 'Mês atual' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Nova transação' })).toBeDisabled()
  })

  it('lets a filter that matched nothing be cleared', async () => {
    transactionsApi()
    open('/transactions', '/transactions', <TransactionsPage />)
    const user = userEvent.setup()
    await screen.findByText('Mercado 1')

    await user.type(screen.getByLabelText('Buscar por descrição'), 'nada')
    await screen.findByText('Nada por aqui com esses filtros')
    await expectEnabled([...month, 'Filtros', 'Limpar filtros'])
    expect(screen.getByRole('button', { name: 'Nova transação' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(await screen.findByText('Mercado 1')).toBeInTheDocument()
  })

  it('keeps the month of /budgets', async () => {
    answer([['/budgets', () => ({
      month: todayIso().slice(0, 7), baseCurrency: 'BRL', totalLimit: 100, totalConsumed: 10,
      consumedTotals: noTotals, totalRemaining: 90, percentUsed: 10, exceededCount: 0,
      warningCount: 0, incompleteCount: 0, staleCount: 0,
      budgets: [{
        id: 1, month: todayIso().slice(0, 7), category: { id: 1, name: 'Casa', type: 'EXPENSE' },
        limitAmount: 100, currency: 'BRL', consumedAmount: 10, consumedTotals: noTotals,
        remainingAmount: 90, percentUsed: 10, status: 'HEALTHY', version: 1,
      }],
    })]])
    open('/budgets', '/budgets', <BudgetsPage />)

    await screen.findByRole('button', { name: 'Editar orçamento de Casa' })
    await expectEnabled(month)
    expect(screen.getByRole('button', { name: 'Novo orçamento' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Excluir orçamento de Casa' })).toBeDisabled()
  })

  it('keeps the status filters of /wishlist', async () => {
    const wish = (id: number, status: string) => ({
      id, name: `Item ${id}`, notes: null, category: null, currency: 'BRL', referencePrice: null,
      targetPrice: null, priority: 'LOW', desiredDate: null, status, optionCount: 0,
      bestNominalCost: null, priceObservationCount: 0, latestObservedPrice: null,
      latestObservedOn: null, historicalMinimum: null, targetReached: null, version: 1,
    })
    answer([['/wishlist', () => [wish(1, 'PLANNING'), wish(2, 'MONITORING')]]])
    open('/wishlist', '/wishlist', <WishlistPage />)
    const user = userEvent.setup()

    await screen.findByRole('link', { name: 'Item 1' })
    await swept()
    expect(screen.getByRole('button', { name: 'Novo item' })).toBeDisabled()
    const chips = within(screen.getByRole('group', { name: 'Filtrar por status' })).getAllByRole('button')
    expect(chips).toHaveLength(3)
    for (const chip of chips) expect(chip).toBeEnabled()
    expect(enabled()).toHaveLength(3)

    await user.click(chips[1])
    expect(screen.queryByRole('link', { name: 'Item 2' })).not.toBeInTheDocument()
  })

  it('shows all 12 prices of an item and offers no write on it', async () => {
    wishlistItemApi()
    open('/wishlist/7', '/wishlist/:id', <WishlistItemPage />)
    const user = userEvent.setup()

    await screen.findByRole('button', { name: 'Ver todas (12)' })
    await expectEnabled(['Ver todas (12)', 'Próxima'])
    for (const name of [
      'Editar item', 'Excluir', 'Nova opção', 'Registrar preço atual', 'Comprar',
      'Editar opção de Loja opção', 'Excluir opção de Loja opção', 'Registrar preço',
    ]) {
      expect(screen.getByRole('button', { name })).toBeDisabled()
    }
    const table = screen.getByRole('table')
    expect(within(table).getAllByRole('row')).toHaveLength(1 + 5)

    await user.click(screen.getByRole('button', { name: 'Ver todas (12)' }))
    expect(within(table).getAllByRole('row')).toHaveLength(1 + 12)
    // The rows just drawn bring their own write menus.
    await expectEnabled(['Mostrar menos', 'Próxima'])
    expect(screen.getByRole('button', { name: 'Ações da observação de Loja 12' })).toBeDisabled()
  })

  it('does not look at the mark outside those routes', async () => {
    open('/dashboard', '/dashboard', <button type="button" data-reads-only>Ler</button>)

    await waitFor(() => expect(screen.getByRole('button', { name: 'Ler' })).toBeDisabled())
  })
})

describe('the web app is unchanged by the mark', () => {
  beforeEach(() => setUserAgent(browserAgent))

  it('still writes on an item offline, except what is online-only', async () => {
    wishlistItemApi()
    open('/wishlist/7', '/wishlist/:id', <WishlistItemPage />)

    await screen.findByRole('button', { name: 'Ver todas (12)' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Comprar' })).toBeDisabled())
    expect(screen.getByRole('button', { name: 'Registrar preço atual' })).toBeDisabled()
    for (const name of ['Editar item', 'Nova opção', 'Registrar preço', 'Ver todas (12)']) {
      expect(screen.getByRole('button', { name })).toBeEnabled()
    }
  })

  it('still blocks a marked button on a route it cannot queue', async () => {
    open('/dashboard', '/dashboard', <button type="button" data-reads-only>Ler</button>)

    await waitFor(() => expect(screen.getByRole('button', { name: 'Ler' })).toBeDisabled())
  })
})

/** An item with one option and 12 observed prices, on the first of two pages. */
function wishlistItemApi() {
  const option = {
    id: 11, merchant: 'Loja opção', kind: 'CASH', basePrice: 1000, shipping: 0, fees: 0,
    nominalCost: 1000, installmentCount: null, installmentAmount: null, creditCardId: null,
    creditCardName: null, notes: null, version: 1,
  }
  const prices = Array.from({ length: 12 }, (_, index) => ({
    id: index + 1, purchaseOptionId: null, linkedOptionAvailable: false,
    seriesKey: `MANUAL:loja ${index + 1}:CASH`, merchant: `Loja ${index + 1}`, paymentKind: 'CASH',
    basePrice: 1000, shipping: 0, fees: 0, nominalCost: 1000, installmentCount: null,
    installmentAmount: null, observedOn: todayIso(), offerUrl: null, notes: null, version: 1,
  }))
  const unavailable = () => new Response('{}', { status: 503 })
  answer([
    ['/price-history-summary', () => ({
      observationCount: 12, percentageChange: null, targetReached: null,
      latestObservedBestCost: 1000, historicalMinimum: 1000, historicalAverage: 1000,
      bestCurrentOptionCost: 1000, targetPrice: null, distanceToTarget: null,
    })],
    ['/price-history-series', () => ({ from: todayIso(), to: todayIso(), points: [] })],
    ['/price-snapshots', () => ({
      content: prices, page: 0, size: 20, totalElements: 24, totalPages: 2,
    })],
    ['/analysis', unavailable],
    ['/wishlist/7', () => ({
      id: 7, name: 'Câmera sintética', notes: null, category: null, currency: 'BRL',
      referencePrice: null, targetPrice: null, priority: 'LOW', desiredDate: null,
      status: 'PLANNING', options: [option], version: 1,
    })],
  ])
}
