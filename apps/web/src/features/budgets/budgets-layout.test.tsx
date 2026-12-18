import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import BudgetsPage from './BudgetsPage'
import type { Budget, BudgetStatus, BudgetSummary } from './types'
import { currentMonth } from '../../lib/month'
import type { CurrencyTotals } from '../../lib/money'

/**
 * How the budgets page lays out what the API sent: the order of the rows, the
 * single create action of an empty month and the bars with their 100% mark. The
 * statuses, percentages and totals are fixture values; the page only draws them.
 */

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

let nextId = 1

function budget(name: string, status: BudgetStatus, overrides: Partial<Budget> = {}): Budget {
  const id = nextId++
  const exceeded = status === 'EXCEEDED'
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
    status,
    version: 1,
    ...overrides,
  }
}

function summary(budgets: Budget[], overrides: Partial<BudgetSummary> = {}): BudgetSummary {
  return {
    month: currentMonth(),
    baseCurrency: 'BRL',
    totalLimit: 1000,
    totalConsumed: 500,
    consumedTotals: totals,
    totalRemaining: 500,
    percentUsed: 50,
    exceededCount: 0,
    warningCount: 0,
    incompleteCount: 0,
    staleCount: 0,
    budgets,
    ...overrides,
  }
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderPage(data: BudgetSummary) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/categories')) return json([])
      if (url.includes('/budgets')) return json(data)
      return json([])
    }),
  )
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
  nextId = 1
})

describe('ordem das categorias', () => {
  it('põe estourados e perto do limite primeiro, mantendo a ordem da API dentro de cada grupo', async () => {
    renderPage(
      summary([
        budget('Mercado', 'HEALTHY'),
        budget('Lazer', 'WARNING'),
        budget('Moradia', 'EXCEEDED'),
        budget('Saúde', 'HEALTHY'),
        budget('Transporte', 'WARNING'),
        budget('Viagens', 'EXCEEDED'),
      ]),
    )

    await screen.findByText('Moradia')
    const names = screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)
    expect(names).toEqual(['Moradia', 'Viagens', 'Lazer', 'Transporte', 'Mercado', 'Saúde'])
  })
})

describe('mês sem orçamentos', () => {
  it('oferece uma única ação de criar, no corpo da página', async () => {
    renderPage(summary([]))

    expect(await screen.findByText('Nenhum orçamento para este mês')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Novo orçamento' })).toHaveLength(1)
  })

  it('mantém a ação do cabeçalho quando há orçamentos', async () => {
    renderPage(summary([budget('Mercado', 'HEALTHY')]))

    await screen.findByText('Mercado')
    expect(screen.getAllByRole('button', { name: 'Novo orçamento' })).toHaveLength(1)
  })
})

describe('barras com marca de 100%', () => {
  it('desenha o excedente só no orçamento que a API marcou como estourado', async () => {
    renderPage(summary([budget('Moradia', 'EXCEEDED'), budget('Mercado', 'HEALTHY')]))

    const exceeded = (await screen.findByText('Moradia')).closest('li')!
    const healthy = screen.getByText('Mercado').closest('li')!
    expect(exceeded.querySelector('.budget-overrun')).not.toBeNull()
    expect(exceeded.querySelector('.budget-mark')).not.toBeNull()
    expect(healthy.querySelector('.budget-overrun')).toBeNull()
    expect(healthy.querySelector('.budget-mark')).toBeNull()
    // The name of the bar still says what the API said.
    expect(within(exceeded).getByRole('img', { name: 'Moradia: 150% do limite consumido' })).toBeInTheDocument()
  })

  it('mostra uma barra do total do mês com a marca de 100% do limite', async () => {
    renderPage(
      summary([budget('Mercado', 'HEALTHY')], { totalConsumed: 946, totalLimit: 1000, percentUsed: 94.6 }),
    )

    const total = await screen.findByRole('img', { name: 'Total do mês: 94,6% do limite consumido' })
    expect(total).toBeInTheDocument()
    expect(screen.getByText('100% do limite')).toBeInTheDocument()
  })

  it('estende a barra do total e desenha o excedente quando o consumo passa do limite', async () => {
    const { container } = renderPage(
      summary([budget('Moradia', 'EXCEEDED')], {
        totalConsumed: 1500,
        totalLimit: 1000,
        percentUsed: 150,
        totalRemaining: -500,
        exceededCount: 1,
      }),
    )

    await screen.findByRole('img', { name: 'Total do mês: 150% do limite consumido' })
    expect(container.querySelector('.budget-gauge-total .budget-overrun')).not.toBeNull()
  })

  it('diz que o percentual do total está indisponível quando a API não o envia', async () => {
    renderPage(
      summary([budget('Mercado', 'HEALTHY')], { percentUsed: null, totalRemaining: null }),
    )

    expect(
      await screen.findByRole('img', { name: 'Total do mês: percentual indisponível' }),
    ).toBeInTheDocument()
  })
})

describe('sem percentual da API, sem veredito desenhado', () => {
  it('o total do mês vira a trilha tracejada: sem barra preenchida e sem tom de saudável', async () => {
    const { container } = renderPage(
      summary([budget('Mercado', 'HEALTHY')], {
        percentUsed: null,
        totalRemaining: null,
        incompleteCount: 1,
      }),
    )

    await screen.findByRole('img', { name: 'Total do mês: percentual indisponível' })
    const total = container.querySelector('.budget-gauge-total')!
    expect(total.querySelector('.budget-track-unknown')).not.toBeNull()
    expect(total.querySelector('.budget-fill')).toBeNull()
    expect(total.querySelector('[class*="budget-fill-"]')).toBeNull()
    expect(screen.getByText('100% do limite')).toBeInTheDocument()
  })

  it('o total sem percentual não desenha o excedente nem com o consumo acima do limite', async () => {
    const { container } = renderPage(
      summary([budget('Mercado', 'HEALTHY')], {
        totalConsumed: 1500,
        totalLimit: 1000,
        percentUsed: null,
        totalRemaining: null,
        incompleteCount: 1,
      }),
    )

    await screen.findByRole('img', { name: 'Total do mês: percentual indisponível' })
    const total = container.querySelector('.budget-gauge-total')!
    expect(total.querySelector('.budget-overrun')).toBeNull()
    expect(total.querySelector('.budget-fill')).toBeNull()
  })

  it('a linha com percentual nulo mostra a trilha tracejada, sem preenchimento', async () => {
    renderPage(
      summary([budget('Lazer', 'INCOMPLETE', { percentUsed: null, remainingAmount: null })], {
        percentUsed: null,
        totalRemaining: null,
        incompleteCount: 1,
      }),
    )

    const row = (await screen.findByText('Lazer')).closest('li')!
    expect(row.querySelector('.budget-track-unknown')).not.toBeNull()
    expect(row.querySelector('.budget-fill')).toBeNull()
    expect(within(row).getByText('Percentual indisponível')).toBeInTheDocument()
  })
})

describe('texto do resumo do mês', () => {
  const unavailable = { percentUsed: null, totalRemaining: null }

  it('concorda no singular e no plural: "1 orçamento tem", "2 orçamentos têm"', async () => {
    const one = renderPage(summary([budget('Mercado', 'INCOMPLETE')], { ...unavailable, incompleteCount: 1 }))
    expect(
      await screen.findByText('Indisponível: 1 orçamento tem gastos em outra moeda.'),
    ).toBeInTheDocument()
    one.unmount()

    renderPage(
      summary([budget('Mercado', 'INCOMPLETE'), budget('Lazer', 'INCOMPLETE')], {
        ...unavailable,
        incompleteCount: 2,
      }),
    )
    expect(
      await screen.findByText('Indisponível: 2 orçamentos têm gastos em outra moeda.'),
    ).toBeInTheDocument()
  })

  it('concorda no singular e no plural: "1 orçamento usa", "2 orçamentos usam" cotação antiga', async () => {
    const one = renderPage(summary([budget('Mercado', 'RATE_STALE')], { ...unavailable, staleCount: 1 }))
    expect(
      await screen.findByText('Indisponível: 1 orçamento usa cotação antiga.'),
    ).toBeInTheDocument()
    one.unmount()

    renderPage(
      summary([budget('Mercado', 'RATE_STALE'), budget('Lazer', 'RATE_STALE')], {
        ...unavailable,
        staleCount: 2,
      }),
    )
    expect(
      await screen.findByText('Indisponível: 2 orçamentos usam cotação antiga.'),
    ).toBeInTheDocument()
  })

  it('a nota de câmbio fala "deste orçamento" / "destes orçamentos", nunca "de este"', async () => {
    const one = renderPage(summary([budget('Mercado', 'RATE_STALE')], { ...unavailable, staleCount: 1 }))
    expect(
      await screen.findByText(
        'Atualize o câmbio para voltar a ver o restante e o status deste orçamento.',
      ),
    ).toBeInTheDocument()
    one.unmount()

    renderPage(
      summary([budget('Mercado', 'RATE_STALE'), budget('Lazer', 'RATE_STALE')], {
        ...unavailable,
        staleCount: 2,
      }),
    )
    expect(
      await screen.findByText(
        'Atualize o câmbio para voltar a ver o restante e o status destes orçamentos.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/de este/)).not.toBeInTheDocument()
  })
})
