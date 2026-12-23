import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import DashboardPage from './DashboardPage'
import type { DashboardData, InsightsData } from './types'
import { emptyTotals } from '../../lib/money'

/** pt-BR wording of the dashboard: no English leftovers in labels the user reads. */

const TOTALS = emptyTotals('BRL')

const DASHBOARD: DashboardData = {
  month: '2026-08',
  baseCurrency: 'BRL',
  accountBalances: TOTALS,
  income: TOTALS,
  expense: TOTALS,
  monthResult: TOTALS,
  savingsRate: null,
  previousMonthExpense: TOTALS,
  expenseVariationPercent: 12.5,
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
  upcomingExpenseTotals: TOTALS,
  upcomingIncomeTotals: TOTALS,
  goals: [],
  // Without any record the page shows its empty state instead of the panels.
  recentTransactions: [
    {
      id: 1,
      type: 'EXPENSE',
      amount: 80,
      currency: 'BRL',
      description: 'Mercado sintético',
      date: '2026-08-10',
      category: { id: 1, name: 'Alimentação', type: 'EXPENSE' },
      account: null,
      paymentMethod: null,
      legacyCredit: false,
      financiallyActive: true,
      legacyConversionStatus: null,
      generatedCardPurchaseId: null,
      wishlistItemId: null,
      notes: null,
      version: 1,
    },
  ],
  cards: null,
  futureCash: null,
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

function renderDashboard(insightsFail = false) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/dashboard')) return json(DASHBOARD)
      if (url.includes('/insights')) {
        return insightsFail
          ? new Response(JSON.stringify({ title: 'Erro', status: 500 }), {
              status: 500,
              headers: { 'Content-Type': 'application/problem+json' },
            })
          : json(NO_INSIGHTS)
      }
      return json([])
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/** The observations live in a panel behind their button. */
async function openObservations() {
  fireEvent.click(await screen.findByRole('button', { name: /Observações/ }))
}

describe('textos do painel em português', () => {
  it('compara a despesa "em relação ao mês anterior", sem "vs"', async () => {
    renderDashboard()

    expect(await screen.findByText(/em relação ao mês anterior/)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('vs mês anterior')
  })

  it('chama o painel de observações de "Observações", não de "Insights"', async () => {
    renderDashboard()
    await openObservations()

    expect(await screen.findByRole('region', { name: 'Observações' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Observações' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Insights' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Insights' })).not.toBeInTheDocument()
  })

  it('diz "observações" na mensagem de erro do painel, sem "insights"', async () => {
    renderDashboard(true)
    await openObservations()

    expect(
      await screen.findByText('Não foi possível gerar as observações agora.'),
    ).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('insights')
  })

  it('diz "observações" no estado vazio do painel, sem "insights"', async () => {
    renderDashboard()
    await openObservations()

    expect(
      await screen.findByText(/Nada digno de nota por enquanto\. As observações aparecem/),
    ).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('insights')
  })
})
