import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import BudgetsPage from './BudgetsPage'
import type { Budget, BudgetSummary } from './types'
import { currentMonth } from '../../lib/month'
import type { AppliedRate, CurrencyTotals } from '../../lib/money'

/**
 * Budgets with foreign spending converted by the server (RF-10) and the
 * RATE_STALE verdict withheld on a rate older than 30 days (RF-18). The page
 * only displays what the API returned: every figure here is a fixture value.
 */

function appliedRate(overrides: Partial<AppliedRate> = {}): AppliedRate {
  return {
    from: 'USD',
    to: 'BRL',
    direction: 'DIRECT',
    rate: '5.0000000000',
    rateDate: '2026-08-05',
    ageDays: 3,
    stale: false,
    actionableBlocked: false,
    source: 'MANUAL',
    ...overrides,
  }
}

function totals(converted: CurrencyTotals['converted']): CurrencyTotals {
  return {
    baseCurrency: 'BRL',
    byCurrency: [
      { amount: 400, currency: 'BRL' },
      { amount: 20, currency: 'USD' },
    ],
    homogeneous: false,
    homogeneousCurrency: null,
    nativeTotal: null,
    baseComplete: false,
    baseTotal: null,
    unconvertedCurrencies: ['USD'],
    ...(converted === undefined ? {} : { converted }),
  }
}

function budget(overrides: Partial<Budget> = {}): Budget {
  return {
    id: 7,
    month: currentMonth(),
    category: { id: 1, name: 'Alimentação', type: 'EXPENSE' },
    limitAmount: 1000,
    currency: 'BRL',
    consumedAmount: 500,
    consumedTotals: totals({
      currency: 'BRL',
      amount: 500,
      status: 'COMPLETE',
      appliedRates: [appliedRate()],
      missing: [],
    }),
    remainingAmount: 500,
    percentUsed: 50,
    status: 'HEALTHY',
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
    consumedTotals: totals(null),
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

/** Intl puts no-break spaces in money; read them as plain spaces. */
function plain(element: HTMLElement): string {
  return (element.textContent ?? '').replace(/\s/g, ' ')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('orçamento com gasto convertido', () => {
  it('mostra o consumo convertido e a taxa usada: "convertido a <taxa> de <data>"', async () => {
    renderPage(summary([budget()]))

    const row = (await screen.findByText('Alimentação')).closest('li')!
    expect(within(row).getByText('Saudável')).toBeInTheDocument()
    expect(plain(row)).toContain('R$ 500,00 de R$ 1.000,00')
    expect(within(row).getByRole('note')).toHaveTextContent(
      'Convertido a 5,00 de 05/08/2026 (USD para BRL)',
    )
  })

  it('cotação entre 8 e 30 dias avisa a idade, mas o status segue o do servidor', async () => {
    const aged = appliedRate({ rateDate: '2026-07-20', ageDays: 16, stale: true })
    renderPage(
      summary([
        budget({
          consumedTotals: totals({
            currency: 'BRL',
            amount: 500,
            status: 'COMPLETE',
            appliedRates: [aged],
            missing: [],
          }),
        }),
      ]),
    )

    const row = (await screen.findByText('Alimentação')).closest('li')!
    expect(within(row).getByText('Saudável')).toBeInTheDocument()
    expect(within(row).getByRole('note')).toHaveTextContent('20/07/2026 (USD para BRL, 16 dias antes)')
    expect(within(row).queryByText('Cotação antiga')).not.toBeInTheDocument()
  })

  it('"converted" ausente (cofre offline anterior ao câmbio): só o valor nativo, sem erro e sem taxa inventada', async () => {
    renderPage(summary([budget({ consumedTotals: totals(undefined) })], { staleCount: undefined }))

    const row = (await screen.findByText('Alimentação')).closest('li')!
    expect(within(row).getByText('Saudável')).toBeInTheDocument()
    expect(plain(row)).toContain('R$ 500,00 de R$ 1.000,00')
    expect(within(row).queryByRole('note')).not.toBeInTheDocument()
    expect(screen.queryByText(/Convertido a/)).not.toBeInTheDocument()
  })

  it('"converted: null" também cai para o nativo', async () => {
    renderPage(summary([budget({ consumedTotals: totals(null) })]))

    const row = (await screen.findByText('Alimentação')).closest('li')!
    expect(within(row).queryByRole('note')).not.toBeInTheDocument()
  })
})

describe('RATE_STALE', () => {
  const staleBudget = () =>
    budget({
      status: 'RATE_STALE',
      consumedTotals: totals({
        currency: 'BRL',
        amount: 500,
        status: 'COMPLETE',
        appliedRates: [
          appliedRate({
            rateDate: '2026-07-04',
            ageDays: 31,
            stale: true,
            actionableBlocked: true,
          }),
        ],
        missing: [],
      }),
    })

  it('mostra a insígnia "Cotação antiga" e a saída (atualizar o câmbio), sem veredito', async () => {
    renderPage(
      summary([staleBudget()], { staleCount: 1, totalRemaining: null, percentUsed: null }),
    )

    const row = (await screen.findByText('Alimentação')).closest('li')!
    expect(within(row).getByText('Cotação antiga')).toBeInTheDocument()
    for (const verdict of ['Saudável', 'Perto do limite', 'Estourado']) {
      expect(within(row).queryByText(verdict)).not.toBeInTheDocument()
    }
    expect(
      within(row).getByText(
        'Cotação de 04/07/2026, 31 dias: atualize o câmbio para ver o status do orçamento.',
      ),
    ).toBeInTheDocument()
  })

  it('mantém os valores visíveis: consumido, restante e barra de progresso', async () => {
    renderPage(
      summary([staleBudget()], { staleCount: 1, totalRemaining: null, percentUsed: null }),
    )

    const row = (await screen.findByText('Alimentação')).closest('li')!
    expect(plain(row)).toContain('R$ 500,00 de R$ 1.000,00')
    expect(plain(row)).toContain('Restam R$ 500,00')
    expect(
      within(row).getByRole('img', { name: 'Alimentação: 50% do limite consumido' }),
    ).toBeInTheDocument()
    // The converted quotation is still said out loud.
    expect(within(row).getByText(/Convertido a 5,00 de 04\/07\/2026/)).toBeInTheDocument()
  })

  it('o resumo diz que o restante está indisponível por causa da cotação antiga', async () => {
    renderPage(
      summary([staleBudget()], { staleCount: 1, totalRemaining: null, percentUsed: null }),
    )

    await screen.findByText('Alimentação')
    expect(
      screen.getByText('Indisponível: 1 orçamento usa cotação antiga.'),
    ).toBeInTheDocument()
  })

  it('um orçamento incompleto continua com o texto de antes', async () => {
    renderPage(
      summary(
        [
          budget({
            status: 'INCOMPLETE',
            remainingAmount: null,
            percentUsed: null,
            consumedAmount: 400,
            consumedTotals: totals({
              currency: 'BRL',
              amount: null,
              status: 'PARTIAL',
              appliedRates: [],
              missing: [{ from: 'USD', to: 'BRL', fromDate: '2026-08-05', toDate: '2026-08-05' }],
            }),
          }),
        ],
        { incompleteCount: 1, totalRemaining: null, percentUsed: null },
      ),
    )

    const row = (await screen.findByText('Alimentação')).closest('li')!
    expect(within(row).getByText('Consumo incompleto')).toBeInTheDocument()
    expect(
      screen.getByText('Indisponível: 1 orçamento tem gastos em outra moeda.'),
    ).toBeInTheDocument()
    expect(within(row).queryByText(/Convertido a/)).not.toBeInTheDocument()
  })

  it('o aviso de incompleto cita só a moeda sem cotação, não a que já foi convertida', async () => {
    renderPage(
      summary(
        [
          budget({
            status: 'INCOMPLETE',
            remainingAmount: null,
            percentUsed: null,
            consumedAmount: 400,
            consumedTotals: {
              ...totals({
                currency: 'BRL',
                amount: null,
                status: 'PARTIAL',
                appliedRates: [appliedRate()],
                missing: [{ from: 'EUR', to: 'BRL', fromDate: '2026-08-05', toDate: '2026-08-05' }],
              }),
              byCurrency: [
                { amount: 400, currency: 'BRL' },
                { amount: 100, currency: 'USD' },
                { amount: 50, currency: 'EUR' },
              ],
              unconvertedCurrencies: ['USD', 'EUR'],
            },
          }),
        ],
        { incompleteCount: 1, totalRemaining: null, percentUsed: null },
      ),
    )

    const row = (await screen.findByText('Alimentação')).closest('li')!
    const note = plain(within(row).getByText(/Há gastos nesta categoria em/))
    expect(note).toContain('em EUR: € 50,00. Sem cotações')
    expect(note).not.toContain('USD')
    expect(note).not.toContain('US$')
  })

  describe('cotação que falta: nomeia o par e a data e leva a cadastrar', () => {
    const jpyBudget = (name: string, gap: { fromDate: string; toDate: string }) =>
      budget({
        id: name.charCodeAt(0),
        category: { id: name.charCodeAt(0), name, type: 'EXPENSE' },
        status: 'INCOMPLETE',
        remainingAmount: null,
        percentUsed: null,
        consumedAmount: 0,
        consumedTotals: {
          ...totals({
            currency: 'BRL',
            amount: null,
            status: 'RATE_MISSING',
            appliedRates: [],
            missing: [{ from: 'JPY', to: 'BRL', ...gap }],
          }),
          byCurrency: [{ amount: 3000, currency: 'JPY' }],
          unconvertedCurrencies: ['JPY'],
        },
      })
    const day = { fromDate: '2026-12-18', toDate: '2026-12-18' }
    const unavailable = { incompleteCount: 1, totalRemaining: null, percentUsed: null }

    it('a linha cita "JPY → BRL em 18/12/2026" e oferece o link para as cotações', async () => {
      renderPage(summary([jpyBudget('Viagens', day)], unavailable))

      const row = (await screen.findByText('Viagens')).closest('li')!
      expect(plain(within(row).getByRole('note'))).toContain('JPY → BRL em 18/12/2026')
      expect(within(row).getByRole('link', { name: /Cadastrar cotação/ })).toHaveAttribute(
        'href',
        '/exchange-rates',
      )
    })

    it('um intervalo vira "de dd/mm a dd/mm/aaaa", sem deslocar o dia pelo fuso', async () => {
      renderPage(
        summary(
          [jpyBudget('Viagens', { fromDate: '2026-12-01', toDate: '2026-12-18' })],
          unavailable,
        ),
      )

      const row = (await screen.findByText('Viagens')).closest('li')!
      expect(plain(within(row).getByRole('note'))).toContain('JPY → BRL de 01/12 a 18/12/2026')
    })

    it('o resumo do mês junta os pares das linhas sem repetir e leva ao mesmo cadastro', async () => {
      renderPage(
        summary([jpyBudget('Viagens', day), jpyBudget('Compras', day)], {
          ...unavailable,
          incompleteCount: 2,
        }),
      )

      await screen.findByText('Viagens')
      const hero = screen.getByRole('region', { name: 'Resumo do mês' })
      const text = plain(hero)
      expect(text).toContain('JPY → BRL em 18/12/2026')
      expect(text.split('JPY → BRL em 18/12/2026')).toHaveLength(2)
      expect(within(hero).getByRole('link', { name: /Cadastrar cotação/ })).toHaveAttribute(
        'href',
        '/exchange-rates',
      )
    })

    it('sem orçamento incompleto, não oferece o link', async () => {
      renderPage(summary([budget()]))

      await screen.findByText('Alimentação')
      expect(screen.queryByRole('link', { name: /Cadastrar cotação/ })).not.toBeInTheDocument()
    })
  })

  it('sem motivo conhecido, o resumo não deixa um "Indisponível:" solto', async () => {
    renderPage(
      summary([budget()], { totalRemaining: null, percentUsed: null, staleCount: undefined }),
    )

    await screen.findByText('Alimentação')
    expect(screen.getByText('Indisponível.')).toBeInTheDocument()
    expect(screen.queryByText('Indisponível:')).not.toBeInTheDocument()
  })
})
