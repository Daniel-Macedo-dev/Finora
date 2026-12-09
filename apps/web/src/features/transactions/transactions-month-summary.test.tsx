import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import TransactionsPage from './TransactionsPage'
import type { Transaction } from './types'
import { formatMoney, type CurrencyCode } from '../../lib/money'

/**
 * The list endpoint returns no totals, so the strip above the ledger shows the
 * month's totals as the dashboard endpoint states them: one line per currency,
 * straight from the API fields, never added up in the browser and never shown
 * next to a filter they do not follow.
 */

function totals(entries: Array<[number, CurrencyCode]>) {
  return {
    baseCurrency: 'BRL',
    byCurrency: entries.map(([amount, currency]) => ({ amount, currency })),
    homogeneous: entries.length === 1,
    homogeneousCurrency: entries.length === 1 ? entries[0][1] : null,
    nativeTotal: null,
    baseComplete: false,
    baseTotal: null,
    unconvertedCurrencies: [],
  }
}

const DASHBOARD = {
  month: '2026-12',
  baseCurrency: 'BRL',
  // Deliberately not the sum of the rows below: the page must show the API's
  // figures, not its own.
  income: totals([
    [3000, 'BRL'],
    [420, 'USD'],
  ]),
  expense: totals([[1250.5, 'BRL']]),
  monthResult: totals([
    [1749.5, 'BRL'],
    [420, 'USD'],
  ]),
}

const ROW: Transaction = {
  id: 1,
  type: 'EXPENSE',
  amount: 10,
  currency: 'BRL',
  description: 'Compra sintética',
  date: '2026-12-02',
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
}

function mockApi(dashboardStatus = 200) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/dashboard')) {
        return new Response(JSON.stringify(dashboardStatus === 200 ? DASHBOARD : { title: 'Erro' }), {
          status: dashboardStatus,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      const body = url.includes('/transactions')
        ? { content: [ROW], page: 0, size: 20, totalElements: 1, totalPages: 1 }
        : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TransactionsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('resumo do mês na lista de transações', () => {
  it('mostra receitas, despesas e resultado de cada moeda, como a API informa', async () => {
    mockApi()
    renderPage()

    const summary = await screen.findByRole('region', { name: 'Resumo do mês' })
    const text = summary.textContent ?? ''
    expect(text).toContain(formatMoney(3000, 'BRL'))
    expect(text).toContain(formatMoney(1250.5, 'BRL'))
    expect(text).toContain(formatMoney(1749.5, 'BRL'))
    // The USD line is its own line: income and result, no expense (zero).
    expect(text).toContain(formatMoney(420, 'USD'))
    expect(text).toContain(formatMoney(0, 'USD'))
    expect(within(summary).getAllByText('Receitas')).toHaveLength(2)
  })

  it('some quando um filtro estreita a lista, porque o resumo é do mês inteiro', async () => {
    mockApi()
    const user = userEvent.setup()
    renderPage()
    await screen.findByRole('region', { name: 'Resumo do mês' })

    await user.type(screen.getByRole('searchbox', { name: 'Buscar por descrição' }), 'x')

    expect(screen.queryByRole('region', { name: 'Resumo do mês' })).toBeNull()
  })

  it('não mostra número nenhum quando o painel falha, e a lista continua', async () => {
    mockApi(500)
    renderPage()

    expect(await screen.findByText('Compra sintética')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Resumo do mês' })).toBeNull()
    expect(screen.getByText('1 transação')).toBeTruthy()
  })
})
