import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import TransactionsPage from './TransactionsPage'
import type { Transaction } from './types'
import { formatMoney } from '../../lib/money'

/**
 * The rows that broke the narrow layout: a long payment label, a five-digit
 * amount, and the two legacy-credit states. Whatever the stylesheet does with
 * them, each one must reach the page whole, in its own cell, so no cell has to
 * be squeezed to hide a part of it.
 */

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 1,
    type: 'EXPENSE',
    amount: 10,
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

function mockApi(transactions: Transaction[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const body = String(input).includes('/transactions')
        ? {
            content: transactions,
            page: 0,
            size: 20,
            totalElements: transactions.length,
            totalPages: 1,
          }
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

async function cellsOf(description: string): Promise<HTMLElement[]> {
  const row = await screen.findByRole('row', { name: new RegExp(description) })
  return within(row).getAllByRole('cell')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('linhas de caso extremo na lista de transações', () => {
  it('mantém o rótulo longo de pagamento, a categoria longa e o valor de cinco dígitos inteiros', async () => {
    mockApi([
      transaction({
        id: 1,
        description: 'Despesas domésticas',
        amount: 12345.67,
        category: { id: 2, name: 'Alimentação e restaurantes', type: 'EXPENSE' },
        paymentMethod: 'BANK_TRANSFER',
      }),
    ])
    renderPage()

    const cells = await cellsOf('Despesas domésticas')
    expect(cells.map((cell) => cell.textContent)).toEqual(
      expect.arrayContaining(['Alimentação e restaurantes', 'Transferência']),
    )
    expect(cells.find((cell) => cell.classList.contains('tx-payment'))).toHaveAttribute(
      'data-label',
      'Pagamento',
    )
    expect(cells.some((cell) => cell.textContent === formatMoney(-12345.67, 'BRL'))).toBe(true)
  })

  it('mostra o selo de crédito legado como atalho e o de convertida sem ações de edição', async () => {
    mockApi([
      transaction({
        id: 1,
        description: 'Compra antiga no crédito',
        paymentMethod: 'CREDIT',
        legacyCredit: true,
      }),
      transaction({
        id: 2,
        description: 'Compra convertida',
        paymentMethod: 'CREDIT',
        legacyCredit: true,
        financiallyActive: false,
        legacyConversionStatus: 'ACTIVE',
      }),
    ])
    renderPage()

    const legacy = await cellsOf('Compra antiga no crédito')
    const link = within(legacy[3]).getByRole('link', { name: 'Crédito legado' })
    expect(link).toHaveAttribute('href', '/legacy-credit')

    const converted = await cellsOf('Compra convertida')
    expect(within(converted[3]).getByText('Convertida em compra')).toBeInTheDocument()
    expect(within(converted[5]).getByRole('link', { name: 'Ver conversão' })).toBeInTheDocument()
    expect(
      within(converted[5]).queryByRole('button', { name: /Editar|Excluir/ }),
    ).not.toBeInTheDocument()
  })
})
