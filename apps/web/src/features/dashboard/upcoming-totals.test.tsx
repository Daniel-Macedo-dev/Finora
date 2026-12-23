import { render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyTotals } from '../../lib/money'
import { screen } from '../../test/screen'
import DashboardPage from './DashboardPage'

/**
 * Upcoming commitments and their totals are shown by Recorrentes and the home;
 * the month summary looks back and leaves them out.
 */

const empty = emptyTotals('BRL')
const one = { ...empty, byCurrency: [{ amount: 2100, currency: 'BRL' as const }], baseTotal: 2100 }

afterEach(() => vi.unstubAllGlobals())

describe('month summary and upcoming commitments', () => {
  it('shows neither the upcoming list nor what is to pay', async () => {
    const dashboard = {
      month: '2026-12',
      baseCurrency: 'BRL',
      accountBalances: one,
      income: empty,
      expense: empty,
      monthResult: empty,
      savingsRate: null,
      previousMonthExpense: empty,
      expenseVariationPercent: null,
      upcomingCommitments: [
        { commitmentId: 1, description: 'Aluguel', amount: 2100, currency: 'BRL', dueDate: '2026-12-10' },
      ],
      upcomingExpenseTotals: one,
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
    expect(screen.queryByRole('region', { name: 'Próximos compromissos' })).not.toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/Aluguel|A vencer|A pagar/)
  })
})
