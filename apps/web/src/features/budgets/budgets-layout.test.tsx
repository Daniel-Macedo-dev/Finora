import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import BudgetsPage from './BudgetsPage'
import type { Budget, BudgetStatus, BudgetSummary } from './types'
import { currentMonth } from '../../lib/month'
import type { CurrencyTotals } from '../../lib/money'

/**
 * How the budgets page lays out what the API sent: the lanes by status and the
 * order inside them, the single create action of an empty month, the month band
 * and the bars. The statuses, percentages and totals are fixture values; the
 * page only draws them.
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

/** How far along the bar the mark reaches, in percent of the bar. */
const markLength = (row: HTMLElement) =>
  Number.parseFloat(row.querySelector<HTMLElement>('.budget-mark')!.style.width)

/** Where the limit line falls on the bar, in percent; null when there is none. */
function limitAt(row: HTMLElement): number | null {
  const bar = row.querySelector<HTMLElement>('.budget-ruler')!
  return bar.querySelector('.budget-limit-line')
    ? Number.parseFloat(bar.style.getPropertyValue('--limit-at'))
    : null
}

/** The lanes drawn, in document order, each with the names of its tiles. */
const lanes = () =>
  screen
    .getAllByRole('heading', { level: 2 })
    .map((heading) => [
      heading.textContent,
      within(heading.closest('section')!)
        .getAllByRole('heading', { level: 3 })
        .map((name) => name.textContent),
    ])

afterEach(() => {
  vi.unstubAllGlobals()
  nextId = 1
})

describe('uma raia por situação', () => {
  it('põe estourados, perto do limite e saudáveis nas suas raias, na ordem da API', async () => {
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
    expect(lanes()).toEqual([
      ['Estourado', ['Moradia', 'Viagens']],
      ['Perto do limite', ['Lazer', 'Transporte']],
      ['Saudável', ['Mercado', 'Saúde']],
    ])
    // One list item per category, with its status word inside it.
    const row = await rowOf('Moradia')
    expect(within(row).getByText('Estourado')).toHaveClass('visually-hidden')
    expect(
      screen.getAllByRole('listitem').filter((item) => item.textContent?.includes('Moradia')),
    ).toHaveLength(1)
  })

  it('não desenha raia vazia', async () => {
    renderPage(summary([budget('Mercado', 'HEALTHY')]))

    await screen.findByText('Mercado')
    expect(lanes()).toEqual([['Saudável', ['Mercado']]])
  })

  it('sem veredito (incompleto ou cotação antiga) vai para "Sem status", com a palavra à vista', async () => {
    renderPage(
      summary([
        budget('Lazer', 'INCOMPLETE', { percentUsed: null, remainingAmount: null }),
        budget('Saúde', 'RATE_STALE'),
        budget('Mercado', 'HEALTHY'),
      ]),
    )

    await screen.findByText('Mercado')
    expect(lanes()).toEqual([
      ['Saudável', ['Mercado']],
      ['Sem status', ['Lazer', 'Saúde']],
    ])
    expect(within(await rowOf('Lazer')).getByText('Consumo incompleto')).not.toHaveClass(
      'visually-hidden',
    )
    expect(within(await rowOf('Saúde')).getByText('Cotação antiga')).not.toHaveClass(
      'visually-hidden',
    )
  })

  const atLimit = (name: string) =>
    budget(name, 'EXCEEDED', { percentUsed: 100, remainingAmount: 0 })
  const flags = async () =>
    within(await total()).getByRole('list', { name: 'Situação dos orçamentos' })

  it('exatamente 100% diz "Limite atingido" no bloco, na raia e na contagem, nunca "estourado"', async () => {
    const view = renderPage(summary([atLimit('Assinaturas')], { exceededCount: 1 }))

    const row = await rowOf('Assinaturas')
    expect(lanes()).toEqual([['Limite atingido', ['Assinaturas']]])
    expect(screen.getByRole('region', { name: 'Limite atingido' })).toHaveAttribute('data-size', 'large')
    expect(plain(row)).toContain('Limite atingido Restam R$ 0,00')
    expect(await flags()).toHaveTextContent('1 no limite')
    expect(view.container).not.toHaveTextContent(/estourado/i)
  })

  it('só acima do limite continua "Estourado"', async () => {
    renderPage(summary([budget('Moradia', 'EXCEEDED')], { exceededCount: 1 }))

    await screen.findByText('Moradia')
    expect(screen.getByRole('region', { name: 'Estourado' })).toBeInTheDocument()
    expect(await flags()).toHaveTextContent('1 estourado')
    expect(await flags()).not.toHaveTextContent('no limite')
  })

  it('um no limite e um acima na mesma raia: "Estourado ou no limite", com a contagem da API', async () => {
    renderPage(
      summary([atLimit('Assinaturas'), budget('Moradia', 'EXCEEDED')], { exceededCount: 2 }),
    )

    await screen.findByText('Moradia')
    expect(lanes()).toEqual([['Estourado ou no limite', ['Assinaturas', 'Moradia']]])
    expect(await flags()).toHaveTextContent('2 estourados ou no limite')
    expect(within(await rowOf('Moradia')).getByText('Estourado')).toHaveClass('visually-hidden')
    expect(within(await rowOf('Assinaturas')).queryByText('Estourado')).not.toBeInTheDocument()
  })

  it('com três ou mais estourados a raia deles passa para cima, sem encolher os blocos', async () => {
    const over = () => screen.getByRole('region', { name: 'Estourado' })
    const two = renderPage(summary([budget('Moradia', 'EXCEEDED'), budget('Lazer', 'EXCEEDED')]))
    await screen.findByText('Moradia')
    expect(over().parentElement).not.toHaveAttribute('data-stacked')
    expect(over()).toHaveAttribute('data-size', 'large')
    two.unmount()

    renderPage(
      summary([
        budget('Moradia', 'EXCEEDED'),
        budget('Lazer', 'EXCEEDED'),
        budget('Compras', 'EXCEEDED'),
      ]),
    )
    await screen.findByText('Moradia')
    expect(over().parentElement).toHaveAttribute('data-stacked')
    expect(over()).toHaveAttribute('data-size', 'large')
  })

  it('uma raia de perto do limite com três ou mais desenha blocos pequenos', async () => {
    const sizeOf = () =>
      screen.getByRole('region', { name: 'Perto do limite' }).getAttribute('data-size')
    const two = renderPage(summary([budget('Moradia', 'WARNING'), budget('Lazer', 'WARNING')]))
    await screen.findByText('Moradia')
    expect(sizeOf()).toBe('medium')
    two.unmount()

    renderPage(
      summary([
        budget('Moradia', 'WARNING'),
        budget('Lazer', 'WARNING'),
        budget('Compras', 'WARNING'),
      ]),
    )
    await screen.findByText('Moradia')
    expect(sizeOf()).toBe('small')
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

describe('o total do mês é uma faixa acima das raias', () => {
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
    const list = screen.getByRole('group', { name: 'Por categoria' })
    expect(month.compareDocumentPosition(list)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(plain(month)).toContain('R$ 946,00 de R$ 1.000,00')
    expect(plain(month)).toContain('Restam R$ 54,00')
    expect(
      within(month).getByRole('img', { name: 'Total do mês: 94,6% do limite consumido' }),
    ).toBeInTheDocument()
    expect(markLength(month)).toBeCloseTo(94.6)
    expect(within(month).getByText('94,6%')).toBeInTheDocument()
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

describe('o comprimento da barra vem do percentUsed', () => {
  it.each([0, 92, 100])(
    'percentUsed %s: a largura toda é o limite, sem linha nem "»"',
    async (percentUsed) => {
      // The amounts say 50%: the bar must not be worked out from them.
      renderPage(summary([budget('Mercado', 'HEALTHY', { percentUsed })]))

      const row = await rowOf('Mercado')
      expect(markLength(row)).toBe(percentUsed)
      expect(limitAt(row)).toBeNull()
      expect(within(row).queryByText('limite')).not.toBeInTheDocument()
      expect(within(row).getByText(`${percentUsed}%`)).toBeInTheDocument()
      expect(
        within(row).getByRole('img', { name: `Mercado: ${percentUsed}% do limite consumido` }),
      ).toBeInTheDocument()
    },
  )

  it.each([
    [160, 62.5],
    [230, 100 / 2.3],
  ])(
    'percentUsed %s: a largura toda é o gasto e a linha do limite cai em %s%%',
    async (percentUsed, at) => {
      renderPage(
        summary([budget('Moradia', 'EXCEEDED', { percentUsed, remainingAmount: -1300 })]),
      )

      const row = await rowOf('Moradia')
      expect(markLength(row)).toBe(100)
      expect(limitAt(row)).toBeCloseTo(at)
      expect(within(row).getByText('limite')).toBeInTheDocument()
      expect(within(row).queryByText('»')).not.toBeInTheDocument()
      expect(within(row).getByText(`${percentUsed}%`)).toBeInTheDocument()
      expect(plain(row)).toContain('Excedeu em R$ 1.300,00')
      expect(
        within(row).getByRole('img', { name: `Moradia: ${percentUsed}% do limite consumido` }),
      ).toBeInTheDocument()
    },
  )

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

describe('o que a folha de estilo dá a cada estado do quadro', () => {
  const sheet = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), 'budgets.css'),
    'utf8',
  ).replace(/\/\*[\s\S]*?\*\//g, '')

  /** Whether a rule that declares `declaration` selects the element. */
  const gets = (element: Element, declaration: string) =>
    [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].some(
      ([, selector, body]) => body.includes(declaration) && element.matches(selector.trim()),
    )

  const many = (count: number, status: BudgetStatus) =>
    Array.from({ length: count }, (_, index) => budget(`${status} ${index + 1}`, status))

  /** Renders the month and waits for its board. */
  async function board(budgets: Budget[], overrides: Partial<BudgetSummary> = {}) {
    const view = renderPage(summary(budgets, overrides))
    await total()
    return view.container
  }

  it.each([
    [3, 0, true],
    [3, 2, true],
    [3, 3, false],
    [2, 1, false],
  ])(
    '%s perto e %s saudáveis: piso baixo dos blocos de perto = %s',
    async (near, healthy, low) => {
      const page = await board([...many(near, 'WARNING'), ...many(healthy, 'HEALTHY')])

      expect(
        gets(page.querySelector('.budget-lanes')!, '--floor: calc(var(--space-xxl) * 3)'),
      ).toBe(low)
    },
  )

  it.each([
    [{}, false],
    [{ percentUsed: null, totalRemaining: null, incompleteCount: 1 }, true],
  ])('faixa do mês %o: cede altura pelas notas = %s', async (overrides, gives) => {
    const page = await board(many(1, 'HEALTHY'), overrides)

    expect(gets(page.querySelector('.budget-board')!, '100dvh - 22rem - var(--space-md)')).toBe(
      gives,
    )
  })

  it.each([
    [4, false],
    [5, true],
  ])('%s estourados: colunas estreitas = %s', async (over, narrow) => {
    const page = await board(many(over, 'EXCEEDED'))

    expect(
      gets(
        page.querySelector('.budget-lane-exceeded .budget-tiles')!,
        '--tile-min: calc(var(--space-xxl) * 3 + var(--space-xl))',
      ),
    ).toBe(narrow)
  })

  it.each<[BudgetStatus, number, boolean]>([
    ['EXCEEDED', 100, true],
    ['EXCEEDED', 150, true],
    ['WARNING', 92, false],
    ['HEALTHY', 50, false],
  ])('%s a %s%%: até o limite no tom mais claro = %s', async (status, percentUsed, lighter) => {
    await board([budget('Moradia', status, { percentUsed })])

    const mark = (await rowOf('Moradia')).querySelector('.budget-mark')!
    expect(gets(mark, 'color-mix(in oklab, currentcolor 60%')).toBe(lighter)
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
