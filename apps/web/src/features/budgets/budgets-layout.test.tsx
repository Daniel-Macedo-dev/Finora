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
 * single create action of an empty month, the month total as the first row of
 * the table and the marks on the shared axis. The statuses, percentages and
 * totals are fixture values; the page only draws them.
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

const rowOf = async (name: string) => (await screen.findByRole('heading', { name })).closest('li')!

const total = () => screen.findByRole('region', { name: 'Resumo do mês' })

/** Intl puts no-break spaces in money; read them as plain spaces. */
const plain = (element: HTMLElement) => (element.textContent ?? '').replace(/\s/g, ' ')

/** How far along the axis a mark reaches, in percent of the axis. */
const markLength = (row: HTMLElement) =>
  Number.parseFloat(row.querySelector<HTMLElement>('.budget-mark')!.style.width)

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

describe('o total do mês é a primeira linha da tabela', () => {
  it('vem antes das categorias, com os valores e o percentual que a API enviou', async () => {
    renderPage(
      summary([budget('Mercado', 'HEALTHY')], {
        totalConsumed: 946,
        totalLimit: 1000,
        totalRemaining: 54,
        percentUsed: 94.6,
      }),
    )

    const month = await total()
    const list = screen.getByRole('list', { name: 'Por categoria' })
    expect(month.compareDocumentPosition(list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(plain(month)).toContain('R$ 946,00 de R$ 1.000,00')
    expect(plain(month)).toContain('Restam R$ 54,00')
    expect(
      within(month).getByRole('img', { name: 'Total do mês: 94,6% do limite consumido' }),
    ).toBeInTheDocument()
    expect(markLength(month)).toBeCloseTo((94.6 / 150) * 100)
    expect(within(month).getByText('Todos dentro do planejado')).toBeInTheDocument()
  })

  it('acima do planejado diz "Excedeu em" e as contagens da API', async () => {
    renderPage(
      summary([budget('Moradia', 'EXCEEDED')], {
        totalConsumed: 1500,
        totalLimit: 1000,
        percentUsed: 150,
        totalRemaining: -500,
        exceededCount: 1,
        warningCount: 2,
      }),
    )

    const month = await total()
    expect(plain(month)).toContain('Excedeu em R$ 500,00')
    const counts = within(month).getByRole('list', { name: 'Situação dos orçamentos' })
    expect(counts).toHaveTextContent('1 estourado')
    expect(counts).toHaveTextContent('2 perto do limite')
    expect(within(month).queryByText('Todos dentro do planejado')).not.toBeInTheDocument()
  })

  it('sem percentual da API: sem marca, sem veredito e o consumo dito como piso', async () => {
    renderPage(
      summary([budget('Mercado', 'HEALTHY')], {
        totalConsumed: 1500,
        totalLimit: 1000,
        percentUsed: null,
        totalRemaining: null,
        incompleteCount: 1,
      }),
    )

    const month = await total()
    expect(month.querySelector('.budget-mark')).toBeNull()
    expect(within(month).queryByRole('img')).not.toBeInTheDocument()
    expect(within(month).getByText('Percentual indisponível')).toBeInTheDocument()
    expect(within(month).getByText('Restante indisponível')).toBeInTheDocument()
    expect(plain(month)).toContain('pelo menos R$ 1.500,00 de R$ 1.000,00')
  })
})

describe('o comprimento da marca vem do percentUsed, num eixo que termina em 150%', () => {
  it.each([
    [0, 0],
    [100, 200 / 3],
    [150, 100],
  ])('percentUsed %s ocupa %s%% do eixo, sem "»"', async (percentUsed, length) => {
    // The amounts say 50%: the mark must not be worked out from them.
    renderPage(summary([budget('Mercado', 'HEALTHY', { percentUsed })]))

    const row = await rowOf('Mercado')
    expect(markLength(row)).toBeCloseTo(length)
    expect(within(row).queryByText('»')).not.toBeInTheDocument()
    expect(within(row).queryByText(`${percentUsed}%`)).not.toBeInTheDocument()
  })

  it('acima de 150% a marca para no fim do eixo e termina em "»"', async () => {
    renderPage(
      summary([budget('Moradia', 'EXCEEDED', { percentUsed: 230, remainingAmount: -1300 })]),
    )

    const row = await rowOf('Moradia')
    expect(markLength(row)).toBe(100)
    expect(within(row).getByText('»')).toBeInTheDocument()
    // The percentage the capped mark can no longer show is printed beside it.
    expect(within(row).getByText('230%')).toBeInTheDocument()
    // And the words carry the amount.
    expect(plain(row)).toContain('Excedeu em R$ 1.300,00')
    expect(
      within(row).getByRole('img', { name: 'Moradia: 230% do limite consumido' }),
    ).toBeInTheDocument()
  })

  it('percentUsed nulo: nenhuma marca e "Percentual indisponível"', async () => {
    renderPage(
      summary([budget('Lazer', 'INCOMPLETE', { percentUsed: null, remainingAmount: null })], {
        percentUsed: null,
        totalRemaining: null,
        incompleteCount: 1,
      }),
    )

    const row = await rowOf('Lazer')
    expect(row.querySelector('.budget-mark')).toBeNull()
    expect(within(row).queryByRole('img')).not.toBeInTheDocument()
    expect(within(row).getByText('Percentual indisponível')).toBeInTheDocument()
  })
})

describe('segunda linha só quando há o que dizer', () => {
  it('uma linha saudável em reais não a tem', async () => {
    renderPage(summary([budget('Mercado', 'HEALTHY')]))

    expect((await rowOf('Mercado')).querySelector('.budget-more')).toBeNull()
    expect((await total()).querySelector('.budget-more')).toBeNull()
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
