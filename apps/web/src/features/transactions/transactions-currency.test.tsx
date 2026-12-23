import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import TransactionsPage from './TransactionsPage'
import DashboardPage from '../dashboard/DashboardPage'
import type { Transaction } from './types'
import type { DashboardData, InsightsData } from '../dashboard/types'
import { emptyTotals, formatMoney, type CurrencyCode } from '../../lib/money'

/**
 * Amount denomination of the transaction rows.
 *
 * <p>The API sends the authoritative currency of every transaction. Both lists
 * must render the amount in that currency: a dollar purchase shown as reais
 * would state a different sum, and a yen amount must not grow centavos.
 */

/* ---------- fixtures ---------- */

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 1,
    type: 'EXPENSE',
    amount: 1250.5,
    currency: 'BRL',
    description: 'Compra sintética',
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
    ...overrides,
  }
}

function dashboard(recentTransactions: Transaction[]): DashboardData {
  const totals = emptyTotals('BRL')
  return {
    month: '2026-08',
    baseCurrency: 'BRL',
    accountBalances: totals,
    income: totals,
    expense: totals,
    monthResult: totals,
    savingsRate: null,
    previousMonthExpense: totals,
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
    upcomingExpenseTotals: totals,
    upcomingIncomeTotals: totals,
    goals: [],
    recentTransactions,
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function mockApi(transactions: Transaction[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/dashboard')) {
        return jsonResponse(dashboard(transactions))
      }
      if (url.includes('/insights')) {
        return jsonResponse(NO_INSIGHTS)
      }
      if (url.includes('/transactions')) {
        return jsonResponse({
          content: transactions,
          page: 0,
          size: 20,
          totalElements: transactions.length,
          totalPages: 1,
        })
      }
      return jsonResponse([])
    }),
  )
}

function renderWithProviders(page: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{page}</MemoryRouter>
    </QueryClientProvider>,
  )
}

/**
 * The row that carries the description: a table row on the dashboard, a list
 * item in the ledger.
 */
async function rowOf(description: string): Promise<HTMLElement> {
  const row = (await screen.findByText(description)).closest('tr, li')
  expect(row).not.toBeNull()
  return row as HTMLElement
}

/** The rendered amount of the row that carries the description. */
async function amountOf(description: string): Promise<string> {
  const money = (await rowOf(description)).querySelector('.money')
  expect(money).not.toBeNull()
  return money?.textContent ?? ''
}

async function rowText(description: string): Promise<string> {
  return (await rowOf(description)).textContent ?? ''
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/* ---------- the two lists ---------- */

const LISTS: ReadonlyArray<{ name: string; page: () => React.ReactElement }> = [
  { name: 'lista de transações', page: () => <TransactionsPage /> },
  { name: 'transações recentes do painel', page: () => <DashboardPage /> },
]

describe.each(LISTS)('$name — denominação do valor', ({ page }) => {
  it('mostra uma despesa em dólares como dólares, com o sinal', async () => {
    mockApi([transaction({ description: 'Hospedagem USD', amount: 1250.5, currency: 'USD' })])
    renderWithProviders(page())

    expect(await amountOf('Hospedagem USD')).toBe(formatMoney(-1250.5, 'USD'))
    expect(await rowText('Hospedagem USD')).not.toContain('R$')
  })

  it('não inventa centavos em ienes', async () => {
    mockApi([transaction({ description: 'Passagem JPY', amount: 12000, currency: 'JPY' })])
    renderWithProviders(page())

    const amount = await amountOf('Passagem JPY')
    expect(amount).toBe(formatMoney(-12000, 'JPY'))
    expect(amount).not.toMatch(/,00/)
    expect(await rowText('Passagem JPY')).not.toContain('R$')
  })

  it('mantém reais para uma transação em reais', async () => {
    mockApi([
      transaction({ id: 2, description: 'Salário BRL', type: 'INCOME', amount: 3000, currency: 'BRL' }),
      transaction({ id: 3, description: 'Mercado BRL', amount: 80.9, currency: 'BRL' }),
    ])
    renderWithProviders(page())

    // An income carries an explicit plus, so it never rests on colour alone.
    expect(await amountOf('Salário BRL')).toBe(`+${formatMoney(3000, 'BRL')}`)
    expect(await amountOf('Mercado BRL')).toBe(formatMoney(-80.9, 'BRL'))
    expect(await amountOf('Mercado BRL')).toContain('R$')
  })

  it('mostra cada linha na sua própria moeda quando as moedas se misturam', async () => {
    const mixed: Array<[number, string, CurrencyCode, number]> = [
      [10, 'Linha USD', 'USD', 20.25],
      [11, 'Linha EUR', 'EUR', 30.5],
      [12, 'Linha BRL', 'BRL', 40],
    ]
    mockApi(
      mixed.map(([id, description, currency, amount]) =>
        transaction({ id, description, currency, amount }),
      ),
    )
    renderWithProviders(page())

    for (const [, description, currency, amount] of mixed) {
      expect(await amountOf(description)).toBe(formatMoney(-amount, currency))
    }
  })
})
