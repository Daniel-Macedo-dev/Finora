import { render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyTotals } from '../../lib/money'
import { screen } from '../../test/screen'
import DashboardPage from '../dashboard/DashboardPage'

/** Budget states and their stale-rate counts belong to Orçamentos, not to the month summary. */

const empty = emptyTotals('BRL')

afterEach(() => vi.unstubAllGlobals())

describe('month summary and budgets', () => {
  it('shows no budget block, seal or stale-rate badge', async () => {
    const dashboard = {
      month: '2026-12',
      baseCurrency: 'BRL',
      accountBalances: { ...empty, byCurrency: [{ amount: 1, currency: 'BRL' }] },
      income: empty,
      expense: empty,
      monthResult: empty,
      savingsRate: null,
      previousMonthExpense: empty,
      expenseVariationPercent: null,
      budgets: { budgetCount: 1, staleCount: 1, exceededCount: 0, warningCount: 0, incompleteCount: 0 },
      recentTransactions: [],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        new Response(
          JSON.stringify(
            String(input).includes('/dashboard')
              ? dashboard
              : String(input).includes('/insights')
                ? { insights: [], aggregateCoverage: { complete: true, missingCurrencies: [], unavailableRules: [] } }
                : {},
          ),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    )
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <DashboardPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    await screen.findByRole('region', { name: 'Resultado do mês' })
    expect(screen.queryByRole('region', { name: 'Orçamentos' })).not.toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/Tudo sob controle|Cotação antiga/)
  })
})
