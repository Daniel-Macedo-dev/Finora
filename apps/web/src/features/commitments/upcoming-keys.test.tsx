import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import UpcomingList from './UpcomingList'
import DashboardPage from '../dashboard/DashboardPage'
import type { DashboardData, InsightsData } from '../dashboard/types'
import type { UpcomingCommitments } from './types'
import { emptyTotals } from '../../lib/money'
import { screen, within } from '../../test/screen'

/**
 * One occurrence moved onto another leaves two lines of one bill on the same
 * date. Only the scheduled date tells them apart, so it is what keys a line.
 */

type Item = UpcomingCommitments['items'][number]

const RENT: Item = {
  commitmentId: 1,
  description: 'Aluguel',
  amount: 900,
  currency: 'BRL',
  category: { id: 1, name: 'Moradia', type: 'EXPENSE' },
  dueDate: '2026-09-10',
  paymentMethod: null,
}

const SAME_DATE: Item[] = [
  { ...RENT, scheduledDate: '2026-08-10' },
  { ...RENT, scheduledDate: '2026-09-10' },
]

/** An offline copy saved before `scheduledDate` existed. */
const OLD_COPY: Item[] = [RENT, { ...RENT, dueDate: '2026-09-17' }]

function duplicateKeys(consoleError: { mock: { calls: unknown[][] } }): unknown[][] {
  return consoleError.mock.calls.filter((call) => String(call[0]).includes('same key'))
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function renderDashboardList(items: Item[]): Promise<HTMLElement> {
  const empty = emptyTotals('BRL')
  const data: DashboardData = {
    month: '2026-09',
    baseCurrency: 'BRL',
    accountBalances: { ...empty, byCurrency: [{ amount: 1000, currency: 'BRL' }] },
    income: empty,
    expense: empty,
    monthResult: empty,
    savingsRate: null,
    previousMonthExpense: empty,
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
    upcomingCommitments: items,
    upcomingExpenseTotals: empty,
    upcomingIncomeTotals: empty,
    goals: [],
    recentTransactions: [],
    cards: null,
    futureCash: null,
  }
  const insights: InsightsData = {
    month: '2026-09',
    baseCurrency: 'BRL',
    insights: [],
    aggregateCoverage: { complete: true, missingCurrencies: [], unavailableRules: [] },
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      json(String(input).includes('/insights') ? insights : data),
    ),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return screen.findByRole('region', { name: 'Próximos compromissos' })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe.each([
  ['duas ocorrências na mesma data', SAME_DATE],
  ['cópia offline sem data agendada', OLD_COPY],
])('chaves das listas de próximos: %s', (_case, items) => {
  it('a lista de recorrentes dá uma chave a cada linha', () => {
    const consoleError = vi.spyOn(console, 'error')

    render(<UpcomingList items={items} />)

    expect(document.querySelectorAll('.upcoming-date-line')).toHaveLength(2)
    expect(duplicateKeys(consoleError)).toEqual([])
  })

  it('a lista da visão geral dá uma chave a cada linha', async () => {
    const consoleError = vi.spyOn(console, 'error')

    const section = await renderDashboardList(items)

    expect(within(section).getAllByText('Aluguel')).toHaveLength(2)
    expect(duplicateKeys(consoleError)).toEqual([])
  })
})
