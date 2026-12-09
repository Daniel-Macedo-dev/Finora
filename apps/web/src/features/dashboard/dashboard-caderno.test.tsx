import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import DashboardPage from './DashboardPage'
import ProgressBar from './ProgressBar'
import { budgetTone } from './progress'
import type { DashboardData, InsightsData } from './types'
import { emptyTotals, type CurrencyTotals } from '../../lib/money'
import type { Transaction } from '../transactions/types'

/** Behaviour of the Caderno dashboard: hero, progress bars, states, small-screen table. */

function totals(entries: Array<{ amount: number; currency: 'BRL' | 'USD' | 'JPY' }>): CurrencyTotals {
  const currencies = [...new Set(entries.map((entry) => entry.currency))]
  const baseOnly = currencies.length === 1 && currencies[0] === 'BRL'
  const single = currencies.length === 1
  return {
    baseCurrency: 'BRL',
    byCurrency: entries,
    homogeneous: single,
    homogeneousCurrency: single ? currencies[0] : null,
    nativeTotal: single ? entries.reduce((sum, entry) => sum + entry.amount, 0) : null,
    baseComplete: baseOnly,
    baseTotal: baseOnly ? entries.reduce((sum, entry) => sum + entry.amount, 0) : null,
    unconvertedCurrencies: currencies.filter((currency) => currency !== 'BRL'),
  }
}

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 1,
    type: 'EXPENSE',
    amount: 42.8,
    currency: 'BRL',
    description: 'Padaria Boa Massa',
    date: '2026-08-10',
    category: { id: 1, name: 'Mercado', type: 'EXPENSE' },
    account: { id: 1, name: 'Conta corrente' },
    paymentMethod: null,
    legacyCredit: false,
    financiallyActive: true,
    legacyConversionStatus: null,
    generatedCardPurchaseId: null,
    wishlistItemId: null,
    notes: null,
    version: 1,
    ...overrides,
  } as Transaction
}

const EMPTY = emptyTotals('BRL')

function dashboard(overrides: Partial<DashboardData> = {}): DashboardData {
  return {
    month: '2026-08',
    baseCurrency: 'BRL',
    accountBalances: totals([{ amount: 1000, currency: 'BRL' }]),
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
    upcomingCommitmentsTotal: EMPTY,
    goals: [],
    recentTransactions: [transaction()],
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

describe('saldo em destaque', () => {
  it('mostra o saldo em reais no herói e as outras moedas em lista, uma por moeda', async () => {
    renderDashboard(
      dashboard({
        accountBalances: totals([
          { amount: 23620.35, currency: 'BRL' },
          { amount: 1280.4, currency: 'USD' },
        ]),
      }),
    )

    const hero = await screen.findByRole('region', { name: 'Saldo em reais' })
    expect(within(hero).getByText('R$ 23.620,35')).toBeInTheDocument()

    const others = within(hero).getByRole('heading', { name: 'Outras moedas' }).parentElement!
    expect(within(others).getByText('US$ 1.280,40')).toBeInTheDocument()
    expect(within(others).getByText(/USD — Dólar americano/)).toBeInTheDocument()
    expect(within(others).queryByText('R$ 23.620,35')).not.toBeInTheDocument()
  })

  it('nunca soma moedas diferentes em um único número', async () => {
    renderDashboard(
      dashboard({
        accountBalances: totals([
          { amount: 1000, currency: 'BRL' },
          { amount: 250.5, currency: 'USD' },
        ]),
      }),
    )

    const hero = await screen.findByRole('region', { name: 'Saldo em reais' })
    // Intl puts a no-break space after the symbol; read it as a plain space.
    const heroText = (hero.textContent ?? '').replace(/\s/g, ' ')
    expect(heroText).toContain('R$ 1.000,00')
    expect(heroText).toContain('US$ 250,50')
    expect(heroText).not.toContain('1.250,50')
    expect(heroText).toMatch(/não são somados entre moedas/)
  })

  it('sem outras moedas, não abre a coluna "Outras moedas"', async () => {
    renderDashboard(dashboard())

    await screen.findByRole('region', { name: 'Saldo em reais' })
    expect(screen.queryByRole('heading', { name: 'Outras moedas' })).not.toBeInTheDocument()
  })

  it('resume receitas, despesas e resultado do mês em uma linha de números', async () => {
    renderDashboard(
      dashboard({
        income: totals([{ amount: 9800, currency: 'BRL' }]),
        expense: totals([{ amount: 6472.18, currency: 'BRL' }]),
        monthResult: totals([{ amount: 3327.82, currency: 'BRL' }]),
      }),
    )

    const stats = await screen.findByRole('region', { name: 'Indicadores do mês' })
    expect(within(stats).getByText('Receitas do mês')).toBeInTheDocument()
    expect(within(stats).getByText('R$ 9.800,00')).toBeInTheDocument()
    expect(within(stats).getByText('R$ 6.472,18')).toBeInTheDocument()
    expect(within(stats).getByText('R$ 3.327,82')).toBeInTheDocument()
  })
})

describe('barras de progresso', () => {
  const BUDGETS = {
    totalLimit: 500,
    totalConsumed: 512.3,
    percentUsed: 102.4,
    budgetCount: 1,
    warningCount: 0,
    exceededCount: 1,
    incompleteCount: 0,
    staleCount: 0,
  }

  it('orçamento estourado: barra vermelha e o texto "Limite excedido", sem valor calculado', async () => {
    renderDashboard(dashboard({ budgets: BUDGETS }))

    const bar = await screen.findByRole('progressbar', { name: 'Consumo dos orçamentos do mês' })
    expect(bar).toHaveAttribute('aria-valuemin', '0')
    expect(bar).toHaveAttribute('aria-valuemax', '100')
    expect(bar).toHaveAttribute('aria-valuenow', '100')
    expect(bar).toHaveClass('dash-bar-over')
    expect(bar).toHaveAttribute('aria-valuetext', expect.stringMatching(/limite excedido/i))
    // The colour is never the only signal: the same fact is written out.
    const budgets = screen.getByRole('region', { name: 'Orçamentos' })
    expect(within(budgets).getByText('Limite excedido')).toBeInTheDocument()
    // The web does not subtract: no computed amount, no "Excedeu em".
    expect(within(budgets).queryByText(/Excedeu em/)).not.toBeInTheDocument()
    expect(bar.getAttribute('aria-valuetext')).not.toMatch(/12,30/)
  })

  it('100% com exceededCount 1: vermelho e "Limite excedido", nunca o âmbar "Perto do limite"', async () => {
    renderDashboard(
      dashboard({
        budgets: { ...BUDGETS, totalConsumed: 500, percentUsed: 100, exceededCount: 1, warningCount: 0 },
      }),
    )

    const budgets = await screen.findByRole('region', { name: 'Orçamentos' })
    expect(within(budgets).getByRole('progressbar')).toHaveClass('dash-bar-over')
    expect(within(budgets).getByText('Limite excedido')).toBeInTheDocument()
    expect(within(budgets).queryByText('Perto do limite')).not.toBeInTheDocument()
    expect(within(budgets).getByText('1 estourado(s)')).toBeInTheDocument()
  })

  it('85% sem aviso da API: o cliente não inventa limiar, fica "Dentro do limite" e "Tudo sob controle"', async () => {
    renderDashboard(
      dashboard({
        budgets: { ...BUDGETS, totalConsumed: 425, percentUsed: 85, warningCount: 0, exceededCount: 0 },
      }),
    )

    const budgets = await screen.findByRole('region', { name: 'Orçamentos' })
    expect(within(budgets).getByRole('progressbar')).toHaveClass('dash-bar-ok')
    expect(within(budgets).queryByText('Perto do limite')).not.toBeInTheDocument()
    expect(within(budgets).getByText('Dentro do limite')).toBeInTheDocument()
    expect(within(budgets).getByText('Tudo sob controle')).toBeInTheDocument()
  })

  it('75% com warningCount 1: âmbar, "Perto do limite" e a insígnia concordam', async () => {
    renderDashboard(
      dashboard({
        budgets: { ...BUDGETS, totalConsumed: 375, percentUsed: 75, warningCount: 1, exceededCount: 0 },
      }),
    )

    const budgets = await screen.findByRole('region', { name: 'Orçamentos' })
    const bar = within(budgets).getByRole('progressbar')
    expect(bar).toHaveClass('dash-bar-warn')
    expect(within(budgets).getByText('Perto do limite')).toBeInTheDocument()
    expect(within(budgets).getByText('1 perto do limite')).toBeInTheDocument()
    expect(bar).toHaveAttribute('aria-valuetext', expect.stringMatching(/perto do limite/i))
    expect(within(budgets).queryByText('Tudo sob controle')).not.toBeInTheDocument()
  })

  it('exceededCount vence warningCount quando os dois existem', async () => {
    renderDashboard(
      dashboard({
        budgets: { ...BUDGETS, percentUsed: 60, warningCount: 1, exceededCount: 1 },
      }),
    )

    const budgets = await screen.findByRole('region', { name: 'Orçamentos' })
    expect(within(budgets).getByRole('progressbar')).toHaveClass('dash-bar-over')
    expect(within(budgets).getByText('Limite excedido')).toBeInTheDocument()
  })

  it('percentual indisponível não vira zero: a barra não declara valor', async () => {
    renderDashboard(
      dashboard({ budgets: { ...BUDGETS, percentUsed: null, incompleteCount: 1, exceededCount: 0 } }),
    )

    const bar = await screen.findByRole('progressbar', { name: 'Consumo dos orçamentos do mês' })
    expect(bar).not.toHaveAttribute('aria-valuenow')
    expect(bar).toHaveAttribute('aria-valuetext', 'Percentual indisponível')
  })

  it('metas viram barras com nome e percentual', async () => {
    renderDashboard(
      dashboard({
        goals: [
          {
            id: 1,
            name: 'Reserva de emergência',
            targetAmount: 30000,
            currentAmount: 15200,
            remainingAmount: 14800,
            percentAchieved: 51,
            targetDate: null,
            status: 'IN_PROGRESS',
            suggestedMonthlyContribution: null,
          },
        ],
      }),
    )

    const bar = await screen.findByRole('progressbar', { name: 'Reserva de emergência' })
    expect(bar).toHaveAttribute('aria-valuenow', '51')
    expect(bar).toHaveAttribute('aria-valuetext', '51% alcançado')
  })

  it('budgetTone: só as contagens da API decidem a cor, nunca o percentual', () => {
    expect(budgetTone({ exceededCount: 0, warningCount: 0 })).toBe('ok')
    expect(budgetTone({ exceededCount: 0, warningCount: 2 })).toBe('warn')
    expect(budgetTone({ exceededCount: 1, warningCount: 0 })).toBe('over')
    expect(budgetTone({ exceededCount: 1, warningCount: 3 })).toBe('over')
  })

  it('ProgressBar limita o valor lido a 0–100', () => {
    render(<ProgressBar label="Teste" percent={140} tone="over" valueText="140%" />)
    expect(screen.getByRole('progressbar', { name: 'Teste' })).toHaveAttribute('aria-valuenow', '100')
  })
})

describe('gráfico de evolução', () => {
  it('descreve o conteúdo no nome acessível e traz legenda explícita', async () => {
    renderDashboard(
      dashboard({
        trend: [
          {
            currency: 'BRL',
            points: [
              { month: '2026-03', income: 8000, expense: 5000 },
              { month: '2026-04', income: 8200, expense: 5400 },
              { month: '2026-05', income: 8100, expense: 5200 },
              { month: '2026-06', income: 8300, expense: 5600 },
              { month: '2026-07', income: 8400, expense: 5100 },
              { month: '2026-08', income: 8500, expense: 5300 },
            ],
          },
        ],
      }),
    )

    const chart = await screen.findByRole('img', { name: /Receitas e despesas em BRL/ })
    expect(chart).toHaveAccessibleName(/Receitas de R\$\s8\.000,00 a R\$\s8\.500,00/)
    expect(chart).toHaveAccessibleName(/despesas de R\$\s5\.000,00 a R\$\s5\.600,00/)
    const legend = screen.getByRole('list', { name: 'Legenda do gráfico' })
    expect(within(legend).getByText(/Receitas \(linha contínua\)/)).toBeInTheDocument()
    expect(within(legend).getByText(/Despesas \(linha tracejada\)/)).toBeInTheDocument()
    // The same numbers, for anyone who cannot see the lines.
    expect(screen.getByRole('table', { name: 'Receitas e despesas por mês em BRL' })).toBeInTheDocument()
  })

  it('uma moeda, um gráfico: não mistura eixos', async () => {
    const points = [{ month: '2026-08', income: 100, expense: 50 }]
    renderDashboard(
      dashboard({
        trend: [
          { currency: 'BRL', points },
          { currency: 'USD', points },
        ],
      }),
    )

    expect(await screen.findAllByRole('img', { name: /Receitas e despesas em/ })).toHaveLength(2)
    expect(screen.getByRole('img', { name: /em USD/ })).toBeInTheDocument()
    expect(screen.getByRole('note')).toHaveTextContent(/não são somados entre moedas/)
  })

  it('a tabela escondida usa <Money> com a moeda da série, não texto formatado à mão', async () => {
    renderDashboard(
      dashboard({
        trend: [
          {
            currency: 'USD',
            points: [
              { month: '2026-07', income: 100, expense: 40 },
              { month: '2026-08', income: 120, expense: 60 },
            ],
          },
        ],
      }),
    )

    const table = await screen.findByRole('table', { name: 'Receitas e despesas por mês em USD' })
    const amounts = table.querySelectorAll('tbody td .money')
    expect(amounts).toHaveLength(4)
    expect(amounts[0]).toHaveTextContent(/US\$\s100,00/)
  })

  function plotted(polyline: Element | null): number[] {
    return (polyline?.getAttribute('points') ?? '')
      .split(' ')
      .filter(Boolean)
      .map((pair) => Number(pair.split(',')[1]))
  }

  it('despesa negativa no mês: a linha fica dentro do gráfico e o eixo mostra o lado negativo', async () => {
    renderDashboard(
      dashboard({
        trend: [
          {
            currency: 'BRL',
            points: [
              { month: '2026-06', income: 1000, expense: 500 },
              { month: '2026-07', income: 1200, expense: -300 },
              { month: '2026-08', income: 1100, expense: 400 },
            ],
          },
        ],
      }),
    )

    const chart = await screen.findByRole('img', { name: /Receitas e despesas em BRL/ })
    const ys = plotted(chart.querySelector('.dash-chart-expense'))
    expect(ys).toHaveLength(3)
    // The plot is 200 high: nothing is drawn below its floor, over the month labels.
    for (const y of ys) {
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y).toBeLessThanOrEqual(200)
    }
    // The negative month sits under the positive ones, on a lower rung of the axis.
    expect(ys[1]).toBeGreaterThan(ys[0])
    const ticks = [...chart.querySelectorAll('.dash-chart-tick')].map((tick) => tick.textContent ?? '')
    expect(ticks.some((text) => /^[-−]/.test(text))).toBe(true)
    expect(ticks).toContain('0')
  })

  it('série só com valores negativos ainda é desenhada, não vira "sem dados"', async () => {
    renderDashboard(
      dashboard({
        trend: [
          {
            currency: 'BRL',
            points: [
              { month: '2026-07', income: 0, expense: -100 },
              { month: '2026-08', income: 0, expense: -200 },
            ],
          },
        ],
      }),
    )

    const chart = await screen.findByRole('img', { name: /Receitas e despesas em BRL/ })
    expect(screen.queryByText('Ainda não há dados suficientes para o gráfico.')).not.toBeInTheDocument()
    for (const y of plotted(chart.querySelector('.dash-chart-expense'))) {
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y).toBeLessThanOrEqual(200)
    }
  })

  it('série toda em zero continua sem gráfico', async () => {
    renderDashboard(
      dashboard({
        trend: [{ currency: 'BRL', points: [{ month: '2026-08', income: 0, expense: 0 }] }],
      }),
    )

    expect(await screen.findByText('Ainda não há dados suficientes para o gráfico.')).toBeInTheDocument()
  })

  it('valores todos positivos mantêm o zero no pé do gráfico', async () => {
    renderDashboard(
      dashboard({
        trend: [
          {
            currency: 'BRL',
            points: [
              { month: '2026-07', income: 800, expense: 300 },
              { month: '2026-08', income: 900, expense: 350 },
            ],
          },
        ],
      }),
    )

    const chart = await screen.findByRole('img', { name: /Receitas e despesas em BRL/ })
    const ticks = [...chart.querySelectorAll('.dash-chart-tick')].map((tick) => tick.textContent ?? '')
    expect(ticks[0]).toBe('0')
    expect(ticks.some((text) => /^[-−]/.test(text))).toBe(false)
  })
})

describe('colunas independentes', () => {
  it('duas pilhas: cada seção flui na sua coluna, sem alinhar linhas entre colunas', async () => {
    renderDashboard(
      dashboard({
        trend: [{ currency: 'BRL', points: [{ month: '2026-08', income: 100, expense: 50 }] }],
      }),
    )

    const evolution = await screen.findByRole('region', { name: 'Evolução mensal' })
    const budgets = screen.getByRole('region', { name: 'Orçamentos' })
    const categories = screen.getByRole('region', { name: 'Principais categorias' })
    const commitments = screen.getByRole('region', { name: 'Próximos compromissos' })

    const left = evolution.closest('.dash-col')
    const right = categories.closest('.dash-col')
    expect(left).not.toBeNull()
    expect(right).not.toBeNull()
    expect(left).not.toBe(right)
    expect(budgets.closest('.dash-col')).toBe(left)
    expect(commitments.closest('.dash-col')).toBe(right)
    // Row-aligned grids are what left the voids; none may come back.
    expect(document.querySelector('.dash-pair, .dash-split')).toBeNull()
  })
})

describe('transações recentes', () => {
  it('cada linha traz descrição, categoria, data e o valor com a moeda', async () => {
    renderDashboard(
      dashboard({
        recentTransactions: [
          transaction({ id: 1 }),
          transaction({
            id: 2,
            type: 'INCOME',
            amount: 9800,
            description: 'Salário',
            category: { id: 2, name: 'Renda', type: 'INCOME' },
          }),
          transaction({ id: 3, amount: 9.99, currency: 'USD', description: 'Assinatura de música' }),
        ],
      }),
    )

    const table = await screen.findByRole('table', { name: 'Transações recentes' })
    expect(within(table).getByRole('columnheader', { name: 'Valor' })).toBeInTheDocument()
    expect(within(table).getByText('Padaria Boa Massa')).toBeInTheDocument()
    expect(within(table).getAllByText('Mercado').length).toBeGreaterThan(0)
    expect(within(table).getByText(/US\$\s9,99/)).toHaveTextContent(/^[-−]US\$\s9,99$/)
    expect(within(table).getByText('R$ 9.800,00').closest('td')).toHaveTextContent('+R$ 9.800,00')
  })

  it('usa o padrão reflow da tabela compartilhada para o celular', async () => {
    renderDashboard(dashboard())

    const table = await screen.findByRole('table', { name: 'Transações recentes' })
    expect(table).toHaveClass('data', 'reflow')
    // The value cell is the numeric one the shared stylesheet pins to the right.
    expect(within(table).getByText('Valor').closest('th')).toHaveClass('num')
    expect(table.querySelector('tbody td.num')).not.toBeNull()
  })

  it('a coluna Conta some inteira no celular: o cabeçalho leva a mesma classe da célula', async () => {
    renderDashboard(dashboard())

    const table = await screen.findByRole('table', { name: 'Transações recentes' })
    const header = within(table).getByRole('columnheader', { name: 'Conta' })
    const cell = within(table).getByText('Conta corrente')
    expect(header).toHaveClass('dash-hide-narrow')
    expect(cell).toHaveClass('dash-hide-narrow')
  })

  it('sem conta em nenhuma transação, nem coluna nem cabeçalho', async () => {
    renderDashboard(dashboard({ recentTransactions: [transaction({ account: null })] }))

    const table = await screen.findByRole('table', { name: 'Transações recentes' })
    expect(within(table).queryByRole('columnheader', { name: 'Conta' })).not.toBeInTheDocument()
  })
})

describe('estados', () => {
  it('sem nada registrado: uma frase que convida e a ação', async () => {
    renderDashboard(
      dashboard({
        accountBalances: EMPTY,
        recentTransactions: [],
      }),
    )

    expect(await screen.findByText(/Sem dados por enquanto/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Registrar primeira transação' })).toHaveAttribute(
      'href',
      '/transactions',
    )
  })

  it('erro: diz o que houve, como corrigir e oferece tentar de novo', async () => {
    const fetchMock = renderDashboard('error')

    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText('Não foi possível carregar os dados')).toBeInTheDocument()
    expect(within(alert).getByText(/Confira sua conexão/)).toBeInTheDocument()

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
    expect(screen.queryByRole('region', { name: 'Saldo em reais' })).not.toBeInTheDocument()
  })

  it('o seletor de mês continua montado carregando e com erro, para sair de um mês com falha', async () => {
    renderDashboard('pending')
    expect(screen.getByRole('group', { name: 'Selecionar mês' })).toBeInTheDocument()
  })

  it('erro: o usuário troca de mês sem recarregar a página', async () => {
    const fetchMock = renderDashboard('error')

    await screen.findByRole('alert')
    expect(screen.getByRole('heading', { level: 1, name: 'Visão geral' })).toBeInTheDocument()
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

  it('o texto do saldo não promete posição: outras moedas ficam "separadas", não "ao lado"', async () => {
    renderDashboard(
      dashboard({
        accountBalances: totals([
          { amount: 1000, currency: 'BRL' },
          { amount: 50, currency: 'USD' },
        ]),
      }),
    )

    const hero = await screen.findByRole('region', { name: 'Saldo em reais' })
    expect(hero.textContent).not.toMatch(/ao lado/)
    expect(hero.textContent).toMatch(/ficam separadas/)
  })

  it('sem conta em reais, o texto também não promete posição', async () => {
    renderDashboard(dashboard({ accountBalances: totals([{ amount: 50, currency: 'USD' }]) }))

    const hero = await screen.findByRole('region', { name: 'Saldo em reais' })
    expect(hero.textContent).not.toMatch(/ao lado/)
    expect(hero.textContent).toMatch(/Nenhuma conta ativa em reais/)
  })

  it('sem cartões nem previsão, as colunas seguem sem lacuna', async () => {
    renderDashboard(dashboard())

    await screen.findByRole('region', { name: 'Orçamentos' })
    expect(screen.queryByRole('region', { name: 'Cartões de crédito' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Caixa futuro' })).not.toBeInTheDocument()
    // Each lone section still invites an action instead of showing a bare zero.
    expect(screen.getByRole('link', { name: 'Criar orçamentos' })).toHaveAttribute('href', '/budgets')
    expect(screen.getByRole('link', { name: 'Cadastrar recorrentes' })).toHaveAttribute(
      'href',
      '/commitments',
    )
  })
})
