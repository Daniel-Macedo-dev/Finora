import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import BudgetsPage from './BudgetsPage'
import type { BudgetSummary } from './types'
import { currentMonth } from '../../lib/month'
import { emptyTotals } from '../../lib/money'

/**
 * A refused budget delete is explained inside the confirmation, the dialog stays
 * open and the budget stays on screen.
 */

const DETAIL = 'Este orçamento não pode ser excluído porque o mês já foi fechado.'

const SUMMARY: BudgetSummary = {
  month: currentMonth(),
  baseCurrency: 'BRL',
  totalLimit: 500,
  totalConsumed: 100,
  consumedTotals: emptyTotals('BRL'),
  totalRemaining: 400,
  percentUsed: 20,
  exceededCount: 0,
  warningCount: 0,
  incompleteCount: 0,
  budgets: [
    {
      id: 3,
      month: currentMonth(),
      category: { id: 1, name: 'Alimentação', type: 'EXPENSE' },
      limitAmount: 500,
      currency: 'BRL',
      consumedAmount: 100,
      consumedTotals: emptyTotals('BRL'),
      remainingAmount: 400,
      percentUsed: 20,
      status: 'HEALTHY',
      version: 1,
    },
  ],
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

function mockApi(refusalStatus: number) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'DELETE') {
      return json(
        { type: 'about:blank', title: 'Conflito', status: refusalStatus, detail: DETAIL },
        refusalStatus,
      )
    }
    if (String(input).includes('/budgets')) return json(SUMMARY)
    return json([])
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BudgetsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe.each([409, 422])('excluir orçamento recusado pela API (%i)', (status) => {
  it('mostra o motivo no diálogo, mantém o diálogo aberto e o orçamento na tela', async () => {
    const fetchMock = mockApi(status)
    renderPage()
    await userEvent.click(
      await screen.findByRole('button', { name: 'Excluir orçamento de Alimentação' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Excluir orçamento' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(DETAIL)
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE'),
    ).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: 'Excluir orçamento' })).toBeInTheDocument()
    expect(screen.getByText('Alimentação')).toBeInTheDocument()
  })
})
