import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import DashboardPage from './DashboardPage'
import type { DashboardData, InsightsData } from './types'
import { ConnectionProvider, reportApiReachability } from '../../offline/connection'
import { emptyTotals, type CurrencyTotals } from '../../lib/money'
import { screen } from '../../test/screen'

const vault = vi.hoisted(() => ({ current: null as null | { state: string } }))

vi.mock('../../offline/VaultProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
  useOptionalVault: () => vault.current,
}))

const TEXT =
  'Sua conta ainda não tem um código de recuperação. Se você esquecer a senha, perderá o acesso a ela.'

const EMPTY = emptyTotals('BRL')
const BALANCE: CurrencyTotals = {
  ...EMPTY,
  byCurrency: [{ amount: 1000, currency: 'BRL' }],
  homogeneousCurrency: 'BRL',
  nativeTotal: 1000,
  baseTotal: 1000,
}

function dashboard(populated: boolean): DashboardData {
  return {
    month: '2026-08',
    baseCurrency: 'BRL',
    accountBalances: populated ? BALANCE : EMPTY,
    income: EMPTY,
    expense: EMPTY,
    monthResult: EMPTY,
    savingsRate: null,
    previousMonthExpense: EMPTY,
    expenseVariationPercent: null,
    budgets: {
      totalLimit: 0,
      totalConsumed: 0,
      percentUsed: null,
      budgetCount: 0,
      warningCount: 0,
      exceededCount: 0,
      incompleteCount: 0,
      staleCount: 0,
    },
    topCategories: [],
    trend: [],
    upcomingCommitments: [],
    upcomingExpenseTotals: EMPTY,
    upcomingIncomeTotals: EMPTY,
    goals: [],
    recentTransactions: [],
    cards: null,
    futureCash: null,
  }
}

const NO_INSIGHTS: InsightsData = {
  month: '2026-08',
  baseCurrency: 'BRL',
  insights: [],
  aggregateCoverage: { complete: true, missingCurrencies: [], unavailableRules: [] },
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Every test uses its own account id: a dismissal is remembered until the page reloads. */
function account(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    displayName: 'Ana Exemplo',
    username: 'ana.exemplo',
    hasRecoveryCode: false,
    createdAt: '2026-07-01T00:00:00Z',
    ...overrides,
  }
}

interface Options {
  me?: () => Response | Promise<Response>
  populated?: boolean
  connection?: boolean
}

function renderDashboard({ me, populated = true, connection = false }: Options) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/auth/me')) return me ? me() : json(account(1))
      if (url.includes('/dashboard')) return json(dashboard(populated))
      if (url.includes('/insights')) return json(NO_INSIGHTS)
      return json([])
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const page = (
    <MemoryRouter>
      <DashboardPage />
    </MemoryRouter>
  )
  const view = render(
    <QueryClientProvider client={client}>
      {connection ? <ConnectionProvider>{page}</ConnectionProvider> : page}
    </QueryClientProvider>,
  )
  return { client, ...view }
}

/** The page is drawn and the session question has been answered. */
async function settled(client: QueryClient, populated = true) {
  if (populated) await screen.findByRole('region', { name: 'Resultado do mês' })
  else await screen.findByText('Registre sua primeira transação para ver o resumo do mês', { selector: 'h2' })
  await waitFor(() => expect(client.isFetching()).toBe(0))
}

function storageStub(overrides: Partial<Storage> = {}) {
  const items = new Map<string, string>()
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    ...overrides,
  }
}

let storage: ReturnType<typeof storageStub>

beforeEach(() => {
  vault.current = null
  storage = storageStub()
  vi.stubGlobal('localStorage', storage)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('aviso de conta sem código de recuperação', () => {
  it.each([
    ['com movimentações', true],
    ['sem nenhum dado', false],
  ])('aparece como nota acima do conteúdo %s', async (_case, populated) => {
    const { client } = renderDashboard({ me: () => json(account(11)), populated })
    await settled(client, populated)

    const note = await screen.findByRole('note')
    expect(note).toHaveTextContent(TEXT)
    expect(screen.getByRole('link', { name: 'Gerar código no perfil' })).toHaveAttribute(
      'href',
      '/profile',
    )
    expect(screen.getByRole('button', { name: 'Dispensar' })).toBeInTheDocument()
    const content = populated
      ? screen.getByRole('region', { name: 'Resultado do mês' })
      : screen.getByText('Registre sua primeira transação para ver o resumo do mês', { selector: 'h2' })
    expect(note.compareDocumentPosition(content) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it.each([
    ['a conta já tem código', () => json(account(12, { hasRecoveryCode: true }))],
    ['o campo não veio', () => json(account(13, { hasRecoveryCode: undefined }))],
    ['o id não é um número', () => json(account(14, { id: '14' }))],
    ['a resposta é um objeto vazio', () => json({})],
    ['a resposta é uma lista vazia', () => json([])],
    ['a resposta não tem corpo', () => new Response('', { status: 200 })],
    ['não há sessão', () => json({}, 401)],
  ])('não aparece quando %s', async (_case, me) => {
    const { client } = renderDashboard({ me })
    await settled(client)

    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })

  it('não aparece enquanto a sessão carrega', async () => {
    const { client } = renderDashboard({ me: () => new Promise<Response>(() => {}) })
    await screen.findByRole('region', { name: 'Resultado do mês' })

    expect(client.getQueryData(['auth', 'me'])).toBeUndefined()
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })

  it('some quando a conta passa a ter código, sem esperar nova leitura', async () => {
    const { client } = renderDashboard({ me: () => json(account(15)) })
    await screen.findByRole('note')

    client.setQueryData(['auth', 'me'], account(15, { hasRecoveryCode: true }))

    await waitFor(() => expect(screen.queryByRole('note')).not.toBeInTheDocument())
  })

  it('não aparece quando o aplicativo não está online', async () => {
    const { client } = renderDashboard({ me: () => json(account(16)), connection: true })
    await screen.findByRole('note')
    await settled(client)

    reportApiReachability(false)

    await waitFor(() => expect(screen.queryByRole('note')).not.toBeInTheDocument())
  })

  it('não aparece com a cópia offline aberta sem sessão', async () => {
    vault.current = { state: 'UNLOCKED_OFFLINE' }
    const { client } = renderDashboard({ me: () => json(account(17)) })
    await settled(client)

    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })

  it('Dispensar esconde o aviso só para aquela conta, guardando o id e nada mais', async () => {
    const user = userEvent.setup()
    const first = renderDashboard({ me: () => json(account(18)) })
    await user.click(await screen.findByRole('button', { name: 'Dispensar' }))

    expect(screen.queryByRole('note')).not.toBeInTheDocument()
    expect([...storage.items]).toEqual([['finora.recoveryNoticeDismissed.18', 'true']])
    first.unmount()

    const again = renderDashboard({ me: () => json(account(18)) })
    await settled(again.client)
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
    again.unmount()

    renderDashboard({ me: () => json(account(19)) })
    expect(await screen.findByRole('note')).toBeInTheDocument()
  })

  it.each([
    ['com o armazenamento funcionando', 30, false],
    ['com o armazenamento falhando', 40, true],
  ])(
    'a dispensa de uma conta não esconde o aviso da que assumiu a tela, %s',
    async (_case, first, blocked) => {
      const user = userEvent.setup()
      if (blocked) {
        const refuse = () => {
          throw new Error('SecurityError')
        }
        vi.stubGlobal('localStorage', storageStub({ getItem: refuse, setItem: refuse }))
      }
      const { client } = renderDashboard({ me: () => json(account(first)) })
      const becomes = (id: number) =>
        act(() => void client.setQueryData(['auth', 'me'], account(id)))
      await user.click(await screen.findByRole('button', { name: 'Dispensar' }))

      becomes(first + 1)
      expect(await screen.findByRole('note')).toHaveTextContent(TEXT)

      // Back and forth: each account keeps its own answer.
      becomes(first)
      await waitFor(() => expect(screen.queryByRole('note')).not.toBeInTheDocument())
      becomes(first + 1)
      await user.click(await screen.findByRole('button', { name: 'Dispensar' }))
      expect(screen.queryByRole('note')).not.toBeInTheDocument()
      becomes(first)
      await waitFor(() => expect(screen.queryByRole('note')).not.toBeInTheDocument())
      becomes(first + 2)
      expect(await screen.findByRole('note')).toBeInTheDocument()
    },
  )

  it('respeita a dispensa já guardada neste navegador', async () => {
    storage.setItem('finora.recoveryNoticeDismissed.20', 'true')
    const { client } = renderDashboard({ me: () => json(account(20)) })
    await settled(client)

    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })

  it('com o armazenamento falhando, Dispensar ainda esconde até recarregar', async () => {
    const user = userEvent.setup()
    const refuse = () => {
      throw new Error('SecurityError')
    }
    vi.stubGlobal('localStorage', storageStub({ getItem: refuse, setItem: refuse }))
    const first = renderDashboard({ me: () => json(account(21)) })

    await user.click(await screen.findByRole('button', { name: 'Dispensar' }))

    expect(screen.queryByRole('note')).not.toBeInTheDocument()
    first.unmount()
    const again = renderDashboard({ me: () => json(account(21)) })
    await settled(again.client)
    expect(screen.queryByRole('note')).not.toBeInTheDocument()
  })
})
