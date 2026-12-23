import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import CurrencyStat from '../../components/CurrencyStat'
import CurrencyTotal from '../../components/CurrencyTotal'
import { amount } from '../../test/money'
import { screen, within } from '../../test/screen'
import DashboardPage from './DashboardPage'
import type { DashboardData, InsightsData } from './types'
import {
  emptyTotals,
  type AppliedRate,
  type ConvertedTotal,
  type CurrencyTotals,
} from '../../lib/money'

/**
 * The converted states of a total (FX-S5): the figure and the quotation behind
 * it when the conversion is complete, the native amounts and a way to register
 * the missing quotation when it is not, and the old presentation when the
 * payload carries no `converted` at all (payloads cached before exchange rates).
 */

const USD_RATE: AppliedRate = {
  from: 'USD',
  to: 'BRL',
  direction: 'DIRECT',
  rate: '5.2000',
  rateDate: '2026-12-08',
  ageDays: 1,
  stale: false,
  actionableBlocked: false,
  source: 'MANUAL',
}

const COMPLETE: ConvertedTotal = {
  currency: 'BRL',
  amount: 9440,
  status: 'COMPLETE',
  appliedRates: [USD_RATE],
  missing: [],
}

const RATE_MISSING: ConvertedTotal = {
  currency: 'BRL',
  amount: null,
  status: 'RATE_MISSING',
  appliedRates: [],
  missing: [{ from: 'USD', to: 'BRL', fromDate: '2026-11-03', toDate: '2026-11-20' }],
}

const PARTIAL: ConvertedTotal = {
  currency: 'BRL',
  amount: null,
  status: 'PARTIAL',
  appliedRates: [USD_RATE],
  missing: [{ from: 'EUR', to: 'BRL', fromDate: '2026-12-09', toDate: '2026-12-09' }],
}

function mixed(converted?: ConvertedTotal | null): CurrencyTotals {
  return {
    baseCurrency: 'BRL',
    byCurrency: [
      { amount: 8000, currency: 'BRL' },
      { amount: 1200, currency: 'USD' },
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

function foreignOnly(converted?: ConvertedTotal | null): CurrencyTotals {
  return {
    baseCurrency: 'BRL',
    byCurrency: [{ amount: 1500, currency: 'USD' }],
    homogeneous: true,
    homogeneousCurrency: 'USD',
    nativeTotal: 1500,
    baseComplete: false,
    baseTotal: null,
    unconvertedCurrencies: ['USD'],
    ...(converted === undefined ? {} : { converted }),
  }
}

function inRouter(node: React.ReactNode) {
  return render(<MemoryRouter>{node}</MemoryRouter>)
}

describe('CurrencyStat converted states', () => {
  it('shows the converted figure and the quotation behind it when complete', () => {
    inRouter(<CurrencyStat totals={mixed(COMPLETE)} />)
    expect(screen.getByText('R$ 9.440,00')).toBeInTheDocument()
    expect(screen.getByText(/convertido à taxa 5,20 de 08\/12\/2026/)).toBeInTheDocument()
    expect(screen.getByText(/USD para BRL/)).toBeInTheDocument()
    // Nothing of the old "no rates exist" explanation survives a complete total.
    expect(screen.queryByText(/ainda não existem/)).not.toBeInTheDocument()
  })

  it('warns when the quotation behind a converted figure is stale', () => {
    const stale = { ...USD_RATE, stale: true, ageDays: 12, rateDate: '2026-11-27' }
    inRouter(<CurrencyStat totals={mixed({ ...COMPLETE, appliedRates: [stale] })} />)
    expect(screen.getByText(/cotação defasada/i)).toHaveTextContent(/12 dias/)
  })

  it('lists one quotation per currency pair when several were applied', () => {
    const eur: AppliedRate = { ...USD_RATE, from: 'EUR', rate: '6.1', rateDate: '2026-12-07' }
    inRouter(<CurrencyStat totals={mixed({ ...COMPLETE, appliedRates: [USD_RATE, eur] })} />)
    expect(screen.getByText(/USD para BRL/)).toBeInTheDocument()
    expect(screen.getByText(/EUR para BRL/)).toHaveTextContent(/taxa 6,10 de 07\/12\/2026/)
  })

  it('colors a converted signed figure by its sign', () => {
    inRouter(<CurrencyStat totals={mixed({ ...COMPLETE, amount: -300 })} signed />)
    expect(screen.getByText(amount(/^-R\$\s300,00$/))).toHaveAttribute('data-tone', 'negative')
  })

  it('keeps the native amounts and links to the quotations when a rate is missing', () => {
    inRouter(<CurrencyStat totals={mixed(RATE_MISSING)} />)
    expect(screen.getByText('R$ 8.000,00')).toBeInTheDocument()
    expect(screen.getByText('US$ 1.200,00')).toBeInTheDocument()
    expect(screen.queryByText(/9\.200/)).not.toBeInTheDocument()
    expect(screen.getByRole('note')).toHaveTextContent(/falta cotação de USD para BRL/)
    expect(screen.getByRole('note')).toHaveTextContent(/03\/11\/2026 a 20\/11\/2026/)
    expect(screen.getByRole('link', { name: /Cadastrar cotações/ })).toHaveAttribute(
      'href',
      '/exchange-rates',
    )
    expect(screen.queryByText(/ainda não existem/)).not.toBeInTheDocument()
  })

  it('keeps the note and the link as separate nodes with a separator between them', () => {
    inRouter(<CurrencyStat totals={mixed(RATE_MISSING)} />)
    const note = screen.getByRole('note')
    const link = screen.getByRole('link', { name: /Cadastrar cotações/ })
    // The link is not part of the note, and both live in one wrapper that
    // owns the spacing (a class, so the stylesheet decides how they stack).
    expect(note).not.toContainElement(link)
    const wrapper = link.parentElement as HTMLElement
    expect(wrapper).toContainElement(note)
    expect(wrapper).toHaveClass('currency-missing')
    expect(link).toHaveClass('currency-missing-link')
    // Even unstyled, the text never runs together as "...09/12/2026.Cadastrar".
    expect(wrapper.textContent).toMatch(/\.\s+Cadastrar cotações$/)
  })

  it('says a partial conversion is incomplete and still links to the quotations', () => {
    inRouter(<CurrencyStat totals={mixed(PARTIAL)} />)
    expect(screen.getByRole('note')).toHaveTextContent(/parcial|incompleto/i)
    expect(screen.getByRole('note')).toHaveTextContent(/falta cotação de EUR para BRL/)
    expect(screen.getByRole('note')).toHaveTextContent(/09\/12\/2026/)
    expect(screen.getByRole('link', { name: /Cadastrar cotações/ })).toHaveAttribute(
      'href',
      '/exchange-rates',
    )
    // The partial sum is never offered as the total.
    expect(screen.queryByText(/convertido à taxa/)).not.toBeInTheDocument()
  })

  it('keeps the foreign label next to the missing-rate notice for a single foreign currency', () => {
    inRouter(<CurrencyStat totals={foreignOnly(RATE_MISSING)} />)
    expect(screen.getByText('US$ 1.500,00')).toBeInTheDocument()
    expect(screen.getByText(/Valor em USD, não em BRL/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Cadastrar cotações/ })).toBeInTheDocument()
  })

  it('falls back to the native presentation when converted is undefined', () => {
    render(<CurrencyStat totals={mixed()} />)
    expect(screen.getByRole('note')).toHaveTextContent(/Sem total consolidado/)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.queryByText(/convertido/)).not.toBeInTheDocument()
  })

  it('treats a null converted like an undefined one', () => {
    render(<CurrencyStat totals={mixed(null)} />)
    expect(screen.getByRole('note')).toHaveTextContent(/Sem total consolidado/)
  })

  it('shows no conversion note for a base-currency total whose conversion needed no rate', () => {
    const base: CurrencyTotals = {
      ...emptyTotals('BRL'),
      byCurrency: [{ amount: 500, currency: 'BRL' }],
      nativeTotal: 500,
      baseTotal: 500,
      converted: { currency: 'BRL', amount: 500, status: 'COMPLETE', appliedRates: [], missing: [] },
    }
    render(<CurrencyStat totals={base} />)
    expect(screen.getByText('R$ 500,00')).toBeInTheDocument()
    expect(screen.queryByText(/convertido/)).not.toBeInTheDocument()
  })
})

describe('CurrencyTotal converted states', () => {
  it('states the converted total with its quotation when complete', () => {
    inRouter(<CurrencyTotal label="Total projetado" totals={mixed(COMPLETE)} />)
    expect(screen.getByText(/^Total projetado:/)).toHaveTextContent('Total projetado: R$ 9.440,00')
    expect(screen.getByText(/convertido à taxa 5,20 de 08\/12\/2026/)).toBeInTheDocument()
  })

  it('lists the native amounts and links to the quotations when a rate is missing', () => {
    inRouter(<CurrencyTotal label="Total projetado" totals={mixed(RATE_MISSING)} />)
    expect(screen.getByText('BRL')).toBeInTheDocument()
    expect(screen.getByText('USD')).toBeInTheDocument()
    expect(screen.getByRole('note')).toHaveTextContent(/falta cotação de USD para BRL/)
    expect(screen.getByRole('link', { name: /Cadastrar cotações/ })).toHaveAttribute(
      'href',
      '/exchange-rates',
    )
  })

  it('falls back to the native presentation when converted is undefined', () => {
    render(<CurrencyTotal label="Total projetado" totals={mixed()} />)
    expect(screen.getByRole('note')).toHaveTextContent(/exige cotações/)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })
})

// ── The dashboard page ───────────────────────────────────────────────────────

const EMPTY = emptyTotals('BRL')

function dashboard(overrides: Partial<DashboardData> = {}): DashboardData {
  return {
    month: '2026-11',
    baseCurrency: 'BRL',
    accountBalances: mixed(),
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
    upcomingExpenseTotals: EMPTY,
    upcomingIncomeTotals: EMPTY,
    goals: [],
    recentTransactions: [],
    cards: null,
    futureCash: null,
    ...overrides,
  }
}

const NO_INSIGHTS: InsightsData = {
  month: '2026-11',
  baseCurrency: 'BRL',
  insights: [],
  aggregateCoverage: { complete: true, missingCurrencies: [], unavailableRules: [] },
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function renderDashboard(data: DashboardData) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/dashboard')) return json(data)
      if (url.includes('/insights')) return json(NO_INSIGHTS)
      return json([])
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return screen.findByRole('region', { name: 'Resultado do mês' })
}

/** The folded notes under the page: the quotations behind each converted figure. */
function notes(): HTMLElement {
  return document.querySelector('details.dash-notes') as HTMLElement
}

describe('DashboardPage with converted totals', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows the month figures converted, each with its quotation', async () => {
    const stats = await renderDashboard(
      dashboard({
        income: mixed({ ...COMPLETE, amount: 12000 }),
        expense: mixed({ ...COMPLETE, amount: 4000 }),
        monthResult: mixed({ ...COMPLETE, amount: 8000 }),
        savingsRate: 66.7,
      }),
    )
    // The result is the headline figure, income and expense sit in the strip under it.
    expect(within(stats).getByText('R$ 8.000,00')).toHaveClass('money-hero')
    expect(within(stats).getByText('R$ 12.000,00')).toBeInTheDocument()
    expect(within(stats).getByText('R$ 4.000,00')).toBeInTheDocument()
    expect(within(stats).getByText('Consolidado em BRL')).toBeInTheDocument()
    expect(within(stats).getByText(/Poupou 66,7/)).toBeInTheDocument()
    // The quotation behind each of the three figures is kept in the folded notes.
    const folded = within(notes())
    expect(folded.getAllByText(/convertido à taxa 5,20 de 08\/12\/2026/)).toHaveLength(3)
    expect(folded.getByText('Receitas do mês')).toBeInTheDocument()
    expect(folded.getByText('Despesas do mês')).toBeInTheDocument()
    expect(folded.getByText('Resultado do mês')).toBeInTheDocument()
    expect(folded.getByText(/Taxa de poupança: 66,7/)).toBeInTheDocument()
  })

  it('does not blame foreign currencies for a missing savings rate when the totals are complete', async () => {
    await renderDashboard(
      dashboard({
        income: mixed({ ...COMPLETE, amount: 0, appliedRates: [] }),
        expense: mixed({ ...COMPLETE, amount: 0, appliedRates: [] }),
        monthResult: mixed({ ...COMPLETE, amount: 0, appliedRates: [] }),
      }),
    )
    expect(within(notes()).getByText('Sem receitas neste mês')).toBeInTheDocument()
    expect(screen.queryByText(/há valores fora de BRL/)).not.toBeInTheDocument()
  })

  it('offers the quotations page for a month whose rates are missing', async () => {
    const stats = await renderDashboard(
      dashboard({
        income: mixed(RATE_MISSING),
        expense: mixed(RATE_MISSING),
        monthResult: mixed(RATE_MISSING),
      }),
    )
    expect(within(stats).getAllByRole('link', { name: /Cadastrar cotações/ })).toHaveLength(3)
    expect(within(stats).getByText('Sem total consolidado em BRL')).toBeInTheDocument()
    expect(within(stats).getByText(/Taxa de poupança indisponível/)).toBeInTheDocument()
    expect(within(notes()).getByText(/Taxa de poupança indisponível: há valores fora de BRL/)).toBeInTheDocument()
  })

  it('says once, in the month block, that a foreign-only month has no quotation', async () => {
    const stats = await renderDashboard(
      dashboard({
        income: foreignOnly(RATE_MISSING),
        expense: foreignOnly(RATE_MISSING),
        monthResult: foreignOnly(RATE_MISSING),
      }),
    )
    // Each figure keeps saying which currency it is in, without repeating the way out.
    expect(within(stats).getAllByText(/Valor em USD, não em BRL/).length).toBeGreaterThanOrEqual(2)
    const notices = within(stats)
      .getAllByRole('note')
      .filter((note) => /Sem total convertido: falta cotação de USD para BRL/.test(note.textContent ?? ''))
    expect(notices).toHaveLength(1)
    const links = within(stats).getAllByRole('link', { name: /Cadastrar cotações/ })
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAttribute('href', '/exchange-rates')
    expect(links[0]).toHaveAccessibleName(/Cadastrar cotações de USD para BRL/)
  })

  it('does not offer the quotations link on a foreign-only month that has converted nothing to say', async () => {
    const stats = await renderDashboard(
      dashboard({ income: foreignOnly(), expense: foreignOnly(), monthResult: foreignOnly() }),
    )
    expect(within(stats).queryByRole('link', { name: /cotaç/i })).not.toBeInTheDocument()
  })

  it('keeps the native presentation when the payload has no converted block', async () => {
    const stats = await renderDashboard(
      dashboard({ income: mixed(), expense: mixed(), monthResult: mixed() }),
    )
    // The forecast link of the hero stays; no link to the quotations page is offered.
    expect(within(stats).queryByRole('link', { name: /cotaç/i })).not.toBeInTheDocument()
    expect(within(stats).queryByText(/convertido/)).not.toBeInTheDocument()
    // The result, the income and the expense each say it in a note of their own.
    const noted = within(stats).getAllByRole('note')
    expect(noted).toHaveLength(3)
    for (const note of noted) expect(note).toHaveTextContent(/Sem total consolidado: converter USD/)
    expect(within(stats).getByText('Sem total consolidado em BRL')).toBeInTheDocument()
  })

  it('lists the converted balance as its own row, under each currency, with the quotation in the notes', async () => {
    await renderDashboard(dashboard({ accountBalances: mixed(COMPLETE) }))
    const section = await screen.findByRole('region', { name: 'Saldo das contas' })
    const rows = Array.from(section.querySelectorAll('dl.dash-kv > div'))
    expect(rows.map((row) => row.querySelector('dt')?.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'Real brasileiro BRL',
      'Dólar americano USD',
      'Total convertido para reais',
    ])
    expect(within(section).getByText('R$ 8.000,00')).toBeInTheDocument()
    expect(within(section).getByText('US$ 1.200,00')).toBeInTheDocument()
    expect(within(section).getByText('R$ 9.440,00')).toBeInTheDocument()
    const folded = within(notes())
    expect(folded.getByText('Saldo das contas')).toBeInTheDocument()
    expect(folded.getByText(/convertido à taxa 5,20 de 08\/12\/2026/)).toBeInTheDocument()
  })

  it('keeps the base-only balance as the only row when there is nothing to convert', async () => {
    const baseOnly: CurrencyTotals = {
      ...emptyTotals('BRL'),
      byCurrency: [{ amount: 1000, currency: 'BRL' }],
      nativeTotal: 1000,
      baseTotal: 1000,
      converted: { currency: 'BRL', amount: 1000, status: 'COMPLETE', appliedRates: [], missing: [] },
    }
    await renderDashboard(dashboard({ accountBalances: baseOnly }))
    const section = await screen.findByRole('region', { name: 'Saldo das contas' })
    expect(section.querySelectorAll('dl.dash-kv > div')).toHaveLength(1)
    expect(within(section).getByText('R$ 1.000,00')).toBeInTheDocument()
    expect(within(section).queryByText(/convertido/)).not.toBeInTheDocument()
  })

  it('points to the quotations page when the balance cannot be converted', async () => {
    await renderDashboard(dashboard({ accountBalances: mixed(RATE_MISSING) }))
    const section = await screen.findByRole('region', { name: 'Saldo das contas' })
    expect(within(section).getByRole('note')).toHaveTextContent(
      'Falta a cotação do dólar (USD) para somar tudo em reais.',
    )
    expect(within(section).getByRole('link', { name: 'Informar cotação de USD' })).toHaveAttribute(
      'href',
      '/exchange-rates',
    )
    // The base balance stays on its own row; USD is never added to it.
    expect(within(section).getByText('R$ 8.000,00')).toBeInTheDocument()
    expect(within(section).getByText('US$ 1.200,00')).toBeInTheDocument()
    expect(within(section).queryByText('R$ 9.440,00')).not.toBeInTheDocument()
    expect(within(section).queryByText(/Total convertido/)).not.toBeInTheDocument()
  })
})
