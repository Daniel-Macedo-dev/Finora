import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import DashboardPage from './DashboardPage'
import type { DashboardData, InsightsData, UpcomingCommitment } from './types'
import { emptyTotals, type CurrencyTotals } from '../../lib/money'
import { moneyTexts } from '../../test/money'
import { screen, within } from '../../test/screen'

/**
 * "Próximos compromissos" shows what is to pay and what is to receive as two
 * figures from the API, never their sum.
 */

function brl(amount: number): CurrencyTotals {
  return {
    ...emptyTotals('BRL'),
    byCurrency: [{ amount, currency: 'BRL' }],
    nativeTotal: amount,
    baseTotal: amount,
  }
}

function item(
  commitmentId: number,
  description: string,
  amount: number,
  type: 'EXPENSE' | 'INCOME',
): UpcomingCommitment {
  return {
    commitmentId,
    description,
    amount,
    currency: 'BRL',
    category: { id: commitmentId, name: description, type },
    dueDate: '2026-12-10',
    paymentMethod: null,
    scheduledDate: '2026-12-10',
  }
}

const RENT = item(1, 'Aluguel', 2100, 'EXPENSE')
const SALARY = item(2, 'Salário', 8200, 'INCOME')

function dashboard(upcomingCommitments: UpcomingCommitment[]): DashboardData {
  const empty = emptyTotals('BRL')
  return {
    month: '2026-12',
    baseCurrency: 'BRL',
    accountBalances: brl(1000),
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
    upcomingCommitments,
    goals: [],
    recentTransactions: [],
    cards: null,
    futureCash: null,
  }
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function renderSection(data: unknown): Promise<HTMLElement> {
  const insights: InsightsData = {
    month: '2026-12',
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

/** The total lines as a person reads them. */
function totalLines(section: HTMLElement): string[] {
  return Array.from(section.querySelectorAll('.stat-footnote')).map((line) =>
    (line.textContent ?? '').replace(/\s+/g, ' '),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('totais dos próximos compromissos', () => {
  it('mostra o que há a pagar e a receber, nunca a soma', async () => {
    const section = await renderSection({
      ...dashboard([RENT, SALARY]),
      upcomingExpenseTotals: brl(2100),
      upcomingIncomeTotals: brl(8200),
    })

    expect(totalLines(section)).toEqual(['A pagar: R$ 2.100,00', 'A receber: R$ 8.200,00'])
    expect(moneyTexts(section).join(' ')).not.toContain('10.300,00')
    expect(section).not.toHaveTextContent('Total projetado')
  })

  it('não mostra "A receber" sem receitas', async () => {
    const section = await renderSection({
      ...dashboard([RENT]),
      upcomingExpenseTotals: brl(2100),
      upcomingIncomeTotals: emptyTotals('BRL'),
    })

    expect(totalLines(section)).toEqual(['A pagar: R$ 2.100,00'])
  })

  it('não mostra "A pagar" sem despesas', async () => {
    const section = await renderSection({
      ...dashboard([SALARY]),
      upcomingExpenseTotals: emptyTotals('BRL'),
      upcomingIncomeTotals: brl(8200),
    })

    expect(totalLines(section)).toEqual(['A receber: R$ 8.200,00'])
  })

  it('abre uma visão geral guardada pela versão anterior, sem os totais novos', async () => {
    const section = await renderSection({
      ...dashboard([RENT, SALARY]),
      upcomingCommitmentsTotal: brl(10300),
    })

    expect(within(section).getByText('Aluguel')).toBeInTheDocument()
    expect(totalLines(section)).toEqual([])
    expect(moneyTexts(section).join(' ')).not.toContain('10.300,00')
  })

  it('distingue receita de conta pelo sinal', async () => {
    const section = await renderSection(dashboard([RENT, SALARY]))
    const line = (name: string) =>
      moneyTexts(within(section).getByText(name).closest('li') as HTMLElement)

    expect(line('Aluguel')).toEqual(['-R$ 2.100,00'])
    expect(line('Salário')).toEqual(['+R$ 8.200,00'])
  })
})
