import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import DashboardPage from './DashboardPage'
import type { DashboardData, InsightsData } from './types'
import { emptyTotals } from '../../lib/money'
import { screen, within } from '../../test/screen'

/** States of the month summary: empty, loading and failure. */

const EMPTY = emptyTotals('BRL')

function dashboard(overrides: Partial<DashboardData> = {}): DashboardData {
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
    goals: [],
    recentTransactions: [],
    cards: null,
    futureCash: null,
    ...overrides,
  }
}

const NO_INSIGHTS: InsightsData = {
  month: '2026-08',
  baseCurrency: 'BRL',
  insights: [],
  aggregateCoverage: { complete: true, missingCurrencies: [], unavailableRules: [] },
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status === 200 ? 'application/json' : 'application/problem+json' },
  })
}

function renderDashboard(data: DashboardData | 'error' | 'pending') {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/dashboard')) {
      if (data === 'pending') return new Promise<Response>(() => {})
      if (data === 'error') return json({ title: 'Erro interno', status: 500 }, 500)
      return json(data)
    }
    if (url.includes('/insights')) return json(NO_INSIGHTS)
    return json([])
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('estados', () => {
  it('sem nada registrado: uma frase que convida e a ação', async () => {
    renderDashboard(dashboard())

    expect(
      await screen.findByText('Registre sua primeira transação para ver o resumo do mês'),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Registrar primeira transação' })).toHaveAttribute(
      'href',
      '/transactions',
    )
  })

  it('erro: diz o que houve, como corrigir e oferece tentar de novo', async () => {
    const fetchMock = renderDashboard('error')

    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('Não foi possível carregar os dados')).toBeInTheDocument()
    expect(within(alert).getByText('Tente novamente. Seus dados continuam guardados.')).toBeInTheDocument()

    const before = fetchMock.mock.calls.filter(([input]) => String(input).includes('/dashboard')).length
    await userEvent.click(within(alert).getByRole('button', { name: 'Tentar novamente' }))
    await vi.waitFor(() => {
      const after = fetchMock.mock.calls.filter(([input]) => String(input).includes('/dashboard')).length
      expect(after).toBeGreaterThan(before)
    })
  })

  it('carregando: anuncia "Carregando…" e ainda não mostra números', () => {
    renderDashboard('pending')

    expect(screen.getByRole('status')).toHaveTextContent('Carregando…')
    expect(screen.queryByRole('region', { name: 'Resultado do mês' })).not.toBeInTheDocument()
  })

  it('o seletor de mês continua montado carregando e com erro, para sair de um mês com falha', async () => {
    renderDashboard('pending')
    expect(screen.getByRole('group', { name: 'Selecionar mês' })).toBeInTheDocument()
  })

  it('erro: o usuário troca de mês sem recarregar a página', async () => {
    const fetchMock = renderDashboard('error')

    await screen.findByRole('alert')
    expect(screen.getByRole('heading', { level: 1, name: 'Resumo do mês' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Mês anterior' }))

    await vi.waitFor(() => {
      const months = new Set(
        fetchMock.mock.calls
          .map(([input]) => String(input))
          .filter((url) => url.includes('/dashboard'))
          .map((url) => new URL(url, 'http://localhost').searchParams.get('month')),
      )
      expect(months.size).toBeGreaterThan(1)
    })
    expect(screen.getByRole('group', { name: 'Selecionar mês' })).toBeInTheDocument()
  })
})
