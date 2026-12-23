import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import DashboardPage from '../dashboard/DashboardPage'
import type { BudgetOverview, DashboardData, InsightsData } from '../dashboard/types'
import { emptyTotals } from '../../lib/money'
import type { Transaction } from '../transactions/types'

/**
 * The "Tudo sob controle" seal of the dashboard (RF-18): a budget converted with
 * a rate older than 30 days (RATE_STALE) is neither healthy nor complete, so the
 * seal must not show while any exists — and an unknown count (a dashboard cached
 * before exchange rates) must fail closed, not read as zero.
 */

const EMPTY = emptyTotals('BRL')

const BUDGETS: BudgetOverview = {
  totalLimit: 1000,
  totalConsumed: 500,
  percentUsed: 50,
  budgetCount: 1,
  warningCount: 0,
  exceededCount: 0,
  incompleteCount: 0,
  staleCount: 0,
}

function dashboard(budgets: Partial<BudgetOverview>): DashboardData {
  return {
    month: '2026-08',
    baseCurrency: 'BRL',
    accountBalances: EMPTY,
    income: EMPTY,
    expense: EMPTY,
    monthResult: EMPTY,
    savingsRate: null,
    previousMonthExpense: EMPTY,
    expenseVariationPercent: null,
    budgets: { ...BUDGETS, ...budgets } as BudgetOverview,
    topCategories: [],
    trend: [],
    upcomingCommitments: [],
    upcomingExpenseTotals: EMPTY,
    upcomingIncomeTotals: EMPTY,
    goals: [],
    // A month with no activity at all shows the page's empty state, not the sections.
    recentTransactions: [
      {
        id: 1,
        type: 'EXPENSE',
        amount: 42.8,
        currency: 'BRL',
        description: 'Padaria Boa Massa',
        date: '2026-08-10',
        category: { id: 1, name: 'Mercado', type: 'EXPENSE' },
        account: { id: 1, name: 'Conta corrente' },
        paymentMethod: null,
        version: 1,
      } as Transaction,
    ],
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

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function renderBudgetsSection(data: DashboardData) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/dashboard')) return json(data)
      if (url.includes('/insights')) return json(NO_INSIGHTS)
      return json([])
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return within(await screen.findByRole('region', { name: 'Orçamentos' }))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('selo "Tudo sob controle" do painel', () => {
  it('com as quatro contagens em zero, mostra o selo e não mostra "Cotação antiga"', async () => {
    const budgets = await renderBudgetsSection(dashboard({}))

    expect(budgets.getByText('Tudo sob controle')).toBeInTheDocument()
    expect(budgets.queryByText('Cotação antiga')).not.toBeInTheDocument()
  })

  it('com 1 orçamento RATE_STALE, não mostra o selo verde e mostra "Cotação antiga"', async () => {
    const budgets = await renderBudgetsSection(
      dashboard({ staleCount: 1, percentUsed: null }),
    )

    expect(budgets.queryByText('Tudo sob controle')).not.toBeInTheDocument()
    expect(budgets.getByText('Cotação antiga')).toBeInTheDocument()
  })

  it('staleCount ausente (cache V3 anterior ao câmbio): sem selo verde e sem erro (falha fechada)', async () => {
    // JSON drops an undefined key, so the page receives a payload without it.
    const budgets = await renderBudgetsSection(dashboard({ staleCount: undefined }))

    expect(budgets.getByRole('progressbar')).toBeInTheDocument()
    expect(budgets.queryByText('Tudo sob controle')).not.toBeInTheDocument()
    expect(budgets.queryByText('Cotação antiga')).not.toBeInTheDocument()
  })

  it('um orçamento estourado continua sem selo', async () => {
    const budgets = await renderBudgetsSection(dashboard({ exceededCount: 1, percentUsed: 120 }))

    expect(budgets.queryByText('Tudo sob controle')).not.toBeInTheDocument()
  })
})
