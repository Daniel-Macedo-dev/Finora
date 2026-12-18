import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { currentMonth } from '../../lib/month'
import type { CurrencyTotals } from '../../lib/money'
import { colourOf, colourRules } from '../../test/cascade'
import BudgetsPage from './BudgetsPage'
import type { Budget, BudgetSummary } from './types'

/**
 * A month over the plan keeps the danger colour on its figures: the hero figure
 * and the "Excedeu em" amount of an exceeded budget. The colour is carried by a
 * class on a wrapper, so the amount's sign and integer have to follow it.
 */

const rules = colourRules('index.css', 'features/budgets/budgets.css')

const totals: CurrencyTotals = {
  baseCurrency: 'BRL',
  byCurrency: [{ amount: 0, currency: 'BRL' }],
  homogeneous: true,
  homogeneousCurrency: 'BRL',
  nativeTotal: 0,
  baseComplete: true,
  baseTotal: 0,
  unconvertedCurrencies: [],
}

function budget(id: number, name: string, exceeded: boolean): Budget {
  return {
    id,
    month: currentMonth(),
    category: { id, name, type: 'EXPENSE' },
    limitAmount: 1000,
    currency: 'BRL',
    consumedAmount: exceeded ? 1500 : 500,
    consumedTotals: totals,
    remainingAmount: exceeded ? -500 : 500,
    percentUsed: exceeded ? 150 : 50,
    status: exceeded ? 'EXCEEDED' : 'HEALTHY',
    version: 1,
  }
}

function summary(over: boolean): BudgetSummary {
  return {
    month: currentMonth(),
    baseCurrency: 'BRL',
    totalLimit: 1000,
    totalConsumed: over ? 1500 : 500,
    consumedTotals: totals,
    totalRemaining: over ? -500 : 500,
    percentUsed: over ? 150 : 50,
    exceededCount: over ? 1 : 0,
    warningCount: 0,
    incompleteCount: 0,
    staleCount: 0,
    budgets: [budget(1, 'Moradia', over), budget(2, 'Mercado', false)],
  }
}

function renderPage(data: BudgetSummary) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      const body = url.includes('/categories') ? [] : url.includes('/budgets') ? data : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <BudgetsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('budget colours', () => {
  it('colours the hero figure and the "Excedeu em" amount of an exceeded month', async () => {
    const { container } = renderPage(summary(true))

    const exceeded = (await screen.findByText('Moradia')).closest('li')!
    const over = exceeded.querySelector('.budget-over .money-int')!
    expect(over).toHaveTextContent('500')
    expect(colourOf(over, rules)).toBe('var(--negative)')

    const hero = container.querySelector('.budget-hero-figure .money-int')!
    expect(colourOf(hero, rules)).toBe('var(--negative)')
  })

  it('leaves the figures neutral while the month is inside the plan', async () => {
    const { container } = renderPage(summary(false))

    const healthy = (await screen.findByText('Mercado')).closest('li')!
    expect(colourOf(healthy.querySelector('.budget-remaining .money-int')!, rules)).not.toBe(
      'var(--negative)',
    )
    expect(colourOf(container.querySelector('.budget-hero-figure .money-int')!, rules)).toBe(
      'var(--ink-primary)',
    )
  })
})
