import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cssRules, declaredValue } from '../../components/cascadeForTests'
import { emptyTotals, type CurrencyCode, type CurrencyTotals } from '../../lib/money'
import { addMonths, currentMonth } from '../../lib/month'
import { formatMonth } from '../../lib/format'
import { screen, within } from '../../test/screen'
import DashboardPage from './DashboardPage'

/** The month summary: one sentence and six months side by side. */

function totals(lines: Array<[number, CurrencyCode]>, converted?: number): CurrencyTotals {
  const foreign = lines.some(([, currency]) => currency !== 'BRL')
  return {
    ...emptyTotals('BRL'),
    byCurrency: lines.map(([amount, currency]) => ({ amount, currency })),
    baseComplete: !foreign,
    baseTotal: foreign ? null : (lines[0]?.[0] ?? 0),
    ...(converted === undefined
      ? {}
      : { converted: { currency: 'BRL', amount: converted, status: 'COMPLETE', appliedRates: [], missing: [] } }),
  }
}

/** What the server holds for one month: the result, and optionally a USD part. */
interface Month {
  result: number
  usd?: number
}

const monthTotals = ({ result, usd }: Month) => ({
  income: usd ? totals([[result + 100, 'BRL'], [usd, 'USD']], result + 100) : totals([[result + 100, 'BRL']]),
  expense: totals([[100, 'BRL']]),
  monthResult: usd ? totals([[result, 'BRL'], [usd, 'USD']], result) : totals([[result, 'BRL']]),
})

function dashboardOf(month: string, held: Month | undefined) {
  const empty = emptyTotals('BRL')
  return {
    month,
    baseCurrency: 'BRL',
    accountBalances: totals([[1, 'BRL']]),
    ...(held ? monthTotals(held) : { income: empty, expense: empty, monthResult: empty }),
    savingsRate: null,
    previousMonthExpense: empty,
    expenseVariationPercent: null,
    recentTransactions: [],
  }
}

function reportOf(year: number, held: Map<string, Month>) {
  return {
    year,
    baseCurrency: 'BRL',
    months: Array.from({ length: 12 }, (_, index) => {
      const month = held.get(`${year}-${String(index + 1).padStart(2, '0')}`)
      const empty = emptyTotals('BRL')
      return month
        ? {
            month: index + 1,
            byCategory: [
              {
                categoryId: 1,
                categoryName: 'Moradia',
                type: 'EXPENSE',
                nativeByCurrency: [{ currency: 'BRL', amount: 100 }],
              },
            ],
            totals: monthTotals(month),
          }
        : { month: index + 1, byCategory: [], totals: { income: empty, expense: empty, monthResult: empty } }
    }),
    yearTotals: { income: empty0, expense: empty0, monthResult: empty0 },
  }
}
const empty0 = emptyTotals('BRL')

function server(held: Map<string, Month>) {
  const state = {
    held,
    failingYear: 0,
    /** Dashboard answers of these months wait until released. */
    held_back: new Map<string, () => void>(),
    slow: new Set<string>(),
    reads: [] as string[],
    insights: [] as unknown[],
    withIncomeCategory: false,
  }
  const answer = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      const path = url.pathname.replace(/^\/api/, '')
      state.reads.push(path + url.search)
      if (path === '/dashboard') {
        const month = url.searchParams.get('month') as string
        const send = () => answer(dashboardOf(month, state.held.get(month)))
        if (!state.slow.has(month)) return Promise.resolve(send())
        return new Promise<Response>((resolve) => state.held_back.set(month, () => resolve(send())))
      }
      if (path === '/reports/annual') {
        const year = Number(url.searchParams.get('year'))
        // Like the API, which refuses a year after the current one.
        if (year > Number(currentMonth().slice(0, 4))) return Promise.resolve(answer({ status: 400 }, 400))
        const report = reportOf(year, state.held)
        if (state.withIncomeCategory) {
          for (const month of report.months) {
            if (month.byCategory.length === 0) continue
            month.byCategory.push({
              categoryId: 2,
              categoryName: 'Salário',
              type: 'INCOME',
              nativeByCurrency: [{ currency: 'BRL', amount: 100 }],
            })
          }
        }
        return Promise.resolve(year === state.failingYear ? answer({ status: 500 }, 500) : answer(report))
      }
      if (path === '/insights') {
        return Promise.resolve(
          answer({ insights: state.insights, aggregateCoverage: { complete: true, missingCurrencies: [], unavailableRules: [] } }),
        )
      }
      return Promise.resolve(answer({}))
    }),
  )
  return state
}

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } })

function open(client = newClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <DashboardPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const region = () => screen.findByRole('region', { name: 'Resultado do mês' })

/** The cells of the "Sobrou" row, oldest month first. */
async function leftOver(): Promise<string[]> {
  const table = await within(await region()).findByRole('table')
  await waitFor(() => expect(table).toHaveAttribute('aria-busy', 'false'))
  const row = within(table).getByRole('rowheader', { name: 'Sobrou' }).closest('tr') as HTMLElement
  return Array.from(row.querySelectorAll('td'), (cell) => (cell.textContent ?? '').replace(/\s/g, ' '))
}

const sentence = () => (document.querySelector('.month-sentence')?.textContent ?? '').replace(/\s/g, ' ')

const now = currentMonth()
const previous = addMonths(now, -1)

afterEach(() => vi.unstubAllGlobals())

describe('month summary', () => {
  it('shows the same figure in the sentence and in the grid, with one currency', async () => {
    server(new Map([[now, { result: 4679 }]]))
    open()
    expect((await leftOver())[5]).toBe('R$ 4.679,00')
    expect(sentence()).toContain('sobrou R$ 4.679,00')
    expect(sentence()).toContain('até hoje: sobrou')
    expect(screen.queryByRole('group', { name: 'Moeda' })).not.toBeInTheDocument()
  })

  it('shows the same figure in both with two currencies, one currency at a time', async () => {
    server(new Map([[now, { result: 900, usd: 40 }]]))
    open()
    expect((await leftOver())[5]).toBe('R$ 900,00')
    expect(sentence()).toContain('sobrou R$ 900,00')

    fireEvent.click(within(screen.getByRole('group', { name: 'Moeda' })).getByRole('button', { name: 'USD' }))
    expect((await leftOver())[5]).toBe('US$ 40,00')
    expect(sentence()).toContain('sobrou US$ 40,00')
    expect((await region()).textContent).not.toContain('R$')
  })

  it('shows a dash, never zero, for the current month with no entry', async () => {
    server(new Map([[previous, { result: 10 }]]))
    open()
    const cells = await leftOver()
    expect(cells[5]).toContain('—')
    expect(cells[4]).toBe('R$ 10,00')
    expect(sentence()).toContain('nenhum lançamento neste mês')
    expect((await region()).textContent).not.toMatch(/R\$\s0,00/)
  })

  it('reads two years when the six months cross one, and keeps the sentence if one read fails', async () => {
    const api = server(new Map([[now, { result: 50 }]]))
    const year = Number(now.slice(0, 4))
    api.failingYear = year - 1
    open()
    await leftOver()
    // Back to a month whose six columns start in the year before it.
    const steps = Number(now.slice(5)) > 3 ? Number(now.slice(5)) - 3 : 0
    for (let step = 0; step < steps; step++) {
      fireEvent.click(await screen.findByRole('button', { name: 'Mês anterior' }))
    }
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Não foi possível comparar os meses.')
    expect(api.reads).toContain(`/reports/annual?year=${year - 1}`)
    expect(api.reads).toContain(`/reports/annual?year=${year}`)
    await waitFor(() => expect(sentence()).not.toBe(''))

    api.failingYear = 0
    fireEvent.click(within(alert).getByRole('button', { name: 'Tentar novamente' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(await leftOver()).toHaveLength(6)
  })

  it('never fills the new month with a late answer of the previous one', async () => {
    const api = server(
      new Map([
        [now, { result: 30 }],
        [previous, { result: 999 }],
      ]),
    )
    api.slow.add(previous)
    open()
    await leftOver()
    fireEvent.click(screen.getByRole('button', { name: 'Mês anterior' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Próximo mês' }))
    await waitFor(() => expect(sentence()).toContain('R$ 30,00'))
    api.held_back.get(previous)?.()
    await new Promise((done) => setTimeout(done, 20))
    expect(sentence()).toContain('R$ 30,00')
    expect((await leftOver())[5]).toBe('R$ 30,00')
  })

  it('picks a month by its heading and reads again what was added elsewhere', async () => {
    const api = server(new Map([[previous, { result: 10 }]]))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })
    const first = open(client)
    await leftOver()
    fireEvent.click(screen.getByRole('button', { name: formatMonth(previous) }))
    await waitFor(() => expect(sentence()).toContain('R$ 10,00'))
    // Only the current month is still running.
    expect(sentence()).not.toContain('até hoje')
    first.unmount()

    api.held.set(now, { result: 70 })
    await client.invalidateQueries()
    open(client)
    await waitFor(async () => expect((await leftOver())[5]).toBe('R$ 70,00'))
    expect(sentence()).toContain('R$ 70,00')
  })

  it('opens the observations in a dialog that gives the focus back', async () => {
    server(new Map([[now, { result: 1 }]]))
    open()
    const button = await screen.findByRole('button', { name: 'Observações (0)' })
    button.focus()
    fireEvent.click(button)
    const dialog = screen.getByRole('dialog', { name: 'Observações' })
    expect(within(dialog).getByRole('region', { name: 'Observações' })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))
    expect(button).toHaveFocus()
  })

  it('lists every observation the button counts', async () => {
    const api = server(new Map([[now, { result: 1 }]]))
    api.insights = Array.from({ length: 5 }, (_, index) => ({
      type: 'GOAL_OFF_PACE',
      severity: 'INFO',
      title: `Observação ${index + 1}`,
      message: 'Texto',
      amount: null,
      currency: null,
    }))
    open()
    fireEvent.click(await screen.findByRole('button', { name: 'Observações (5)' }))
    const dialog = screen.getByRole('dialog', { name: 'Observações' })
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(5)
    expect(within(dialog).queryByRole('link', { name: /Ver todos/ })).not.toBeInTheDocument()
  })

  it('keeps the tint of the chosen month through the income group row', async () => {
    const api = server(new Map([[now, { result: 1 }]]))
    api.withIncomeCategory = true
    open()
    await leftOver()
    const row = screen.getByText('Entradas por categoria').closest('tr') as HTMLElement
    expect(row.lastElementChild).toHaveClass('month-grid-chosen')
  })
})

/* ---------- failures and loading, on the kit parts ---------- */

/** Answers one path differently from the rest of the server. */
function answering(path: string, reply: () => Promise<Response>) {
  const fetchMock = vi.mocked(fetch)
  const answer = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation((input, init) => (String(input).includes(path) ? reply() : answer(input, init)))
}

const broken = () => Promise.resolve(new Response('{}', { status: 500 }))

describe('month summary failures and loading', () => {
  it('tells the failure of the observations without announcing it, and reads again', async () => {
    const api = server(new Map([[now, { result: 1 }]]))
    answering('/insights', broken)
    open()
    await leftOver()
    fireEvent.click(screen.getByRole('button', { name: 'Observações' }))
    const dialog = screen.getByRole('dialog', { name: 'Observações' })
    expect(await within(dialog).findByText('Não foi possível gerar as observações agora.')).toBeInTheDocument()
    expect(within(dialog).getByText('O restante da página continua valendo.')).toBeInTheDocument()
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()

    const retry = within(dialog).getByRole('button', { name: 'Tentar novamente' })
    expect(retry).toHaveAttribute('data-slot', 'button')
    const reads = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes('/insights')).length
    const before = reads()
    fireEvent.click(retry)
    await waitFor(() => expect(reads()).toBeGreaterThan(before))
    expect(api.reads).toContain(`/dashboard?month=${now}`)
  })

  it('keeps the failure of the six months an alert that a read-only screen still answers', async () => {
    server(new Map([[now, { result: 1 }]]))
    answering('/reports/annual', broken)
    open()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveAttribute('data-slot', 'alert')
    expect(alert).toHaveAttribute('data-reads-only')
    expect(alert).toHaveTextContent('Não foi possível comparar os meses.')
    expect(alert).toHaveTextContent('O resultado do mês acima continua valendo.')
    expect(within(alert).getByRole('button', { name: 'Tentar novamente' })).toHaveAttribute('data-slot', 'button')
  })

  it('draws hidden shapes where the picture and the figures will be', async () => {
    server(new Map([[now, { result: 1 }]]))
    answering('/reports/annual', () => new Promise<Response>(() => {}))
    open()
    const table = await screen.findByRole('table')
    expect(table).toHaveAttribute('aria-busy', 'true')
    for (const shape of ['.picture-skeleton', '.month-grid-skeleton']) {
      const element = document.querySelector(shape)
      expect(element).toHaveClass('skeleton')
      expect(element).toHaveAttribute('data-slot', 'skeleton')
      expect(element).toHaveAttribute('aria-hidden', 'true')
    }
  })

  // The chosen month's column is tinted with the token behind the kit's
  // `bg-muted`: a shape filled with that cannot be seen there.
  it('fills the loading shapes with a tone that none of their backgrounds has', async () => {
    server(new Map([[now, { result: 1 }]]))
    answering('/reports/annual', () => new Promise<Response>(() => {}))
    open()
    const table = await screen.findByRole('table')
    // Three rows of six months, and the picture.
    const shapes = document.querySelectorAll('.skeleton')
    expect(shapes).toHaveLength(19)
    // jsdom draws no utility: the fill is read from the class, the tint from the sheet.
    for (const shape of shapes) {
      expect(shape).toHaveClass('bg-(--bg-inset)')
      expect(shape).not.toHaveClass('bg-muted')
    }
    const chosen = table.querySelectorAll('td.month-grid-chosen:has(.skeleton)')
    expect(chosen).toHaveLength(3)
    const sheet = cssRules('features/dashboard/dashboard.css')
    expect(declaredValue(chosen[0]!, 'background', sheet)).toBe('var(--bg-subtle)')
  })
})

/* ---------- months the annual report does not answer for yet ---------- */

const thisYear = Number(now.slice(0, 4))
/** Clicks on "Próximo mês" from today to a month of this year (13 and up: of the next). */
const stepsTo = (month: number) => month - Number(now.slice(5))

async function forward(steps: number) {
  for (let step = 0; step < steps; step++) {
    fireEvent.click(await screen.findByRole('button', { name: 'Próximo mês' }))
  }
}

/** Every month of this year holds a result. */
const wholeYear = () =>
  new Map(
    Array.from({ length: 12 }, (_, index): [string, Month] => [
      `${thisYear}-${String(index + 1).padStart(2, '0')}`,
      { result: index + 1 },
    ]),
  )

const yearsRead = (reads: string[]) =>
  [...new Set(reads.filter((url) => url.startsWith('/reports/annual')).map((url) => Number(url.slice(-4))))]

describe('month summary past the current year', () => {
  it('shows all six months up to December of this year', async () => {
    server(wholeYear())
    open()
    await forward(stepsTo(12))
    const cells = await leftOver()
    expect(cells).toHaveLength(6)
    expect(cells.join()).not.toContain('Ainda sem comparação')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps five months in January of next year and says the sixth has no comparison yet', async () => {
    const api = server(wholeYear())
    open()
    await forward(stepsTo(13))
    const cells = await leftOver()
    expect(cells.slice(0, 5)).toEqual(['R$ 8,00', 'R$ 9,00', 'R$ 10,00', 'R$ 11,00', 'R$ 12,00'])
    expect(cells[5]).toBe('Ainda sem comparação')
    const category = screen.getByRole('rowheader', { name: 'Moradia' }).closest('tr') as HTMLElement
    expect(category.lastElementChild).toHaveTextContent('Ainda sem comparação')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(yearsRead(api.reads)).toEqual([thisYear])
  })

  it.each([18, 21])('replaces the empty grid with a plain line (%i months from January)', async (month) => {
    const api = server(wholeYear())
    open()
    await forward(stepsTo(month))
    expect(await screen.findByText('Ainda sem comparação para estes meses.')).toBeInTheDocument()
    await waitFor(() => expect(sentence()).toContain('nenhum lançamento'))
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).not.toBeInTheDocument()
    expect(yearsRead(api.reads)).toEqual([thisYear])
  })
})

describe('the comparison with the month before, past the current year', () => {
  /** Every month the server is asked for says the same: -80% of expenses, 25% saved. */
  function comparing() {
    // Months of the next year have entries too, so the sentence has a result to tell.
    const held = wholeYear()
    for (const month of [13, 18]) held.set(addMonths(now, stepsTo(month)), { result: 30 })
    const api = server(held)
    const fetchMock = vi.mocked(fetch)
    const answer = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      const response = await answer(input, init)
      if (!String(input).includes('/dashboard?')) return response
      return new Response(
        JSON.stringify({ ...(await response.json()), expenseVariationPercent: -80, savingsRate: 25 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })
    return api
  }

  const compare = () => (document.querySelector('.month-compare')?.textContent ?? '').replace(/\s/g, ' ')

  it('compares December of the current year with November', async () => {
    comparing()
    open()
    await forward(stepsTo(12))
    await waitFor(() => expect(compare()).toContain('despesas -80% sobre novembro'))
    expect(screen.getByText('-80% nas despesas em relação ao mês anterior')).toBeInTheDocument()
  })

  it.each([13, 18])('says only what was saved in a month of a later year (month %i)', async (month) => {
    comparing()
    open()
    await forward(stepsTo(month))
    await screen.findAllByText(/Ainda sem comparação/)
    await waitFor(() => expect(compare()).toContain('guardou 25%'))
    expect(compare()).not.toContain('sobre')
    expect(screen.queryByText(/mês anterior/, { selector: 'p' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Comparação indisponível|Sem base de comparação/)).not.toBeInTheDocument()
    expect(screen.getByText('Taxa de poupança: 25%')).toBeInTheDocument()
  })
})

describe('a person who only has card purchases', () => {
  const purchase = {
    id: 1, cardId: 1, cardName: 'Cartão Roxo', description: 'Fone', purchaseDate: `${now}-01`,
    totalAmount: 320, currency: 'BRL', installmentCount: 1,
  }

  /** Everything else is empty: no account, no transaction, nothing in the month. */
  function cardOnly(purchases: unknown[]) {
    server(new Map())
    const fetchMock = vi.mocked(fetch)
    const answer = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      const response = await answer(input, init)
      if (!String(input).includes('/dashboard?')) return response
      return new Response(
        JSON.stringify({
          ...(await response.json()),
          accountBalances: emptyTotals('BRL'),
          cards: { recentPurchases: purchases },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })
  }

  const firstUse = 'Registre sua primeira transação para ver o resumo do mês'

  it('sees the sentence, the six months and "Observações"', async () => {
    cardOnly([purchase])
    open()
    expect(await leftOver()).toHaveLength(6)
    expect(sentence()).toContain('nenhum lançamento neste mês')
    expect(screen.getByRole('button', { name: /^Observações/ })).toBeInTheDocument()
    expect(screen.queryByText(firstUse)).not.toBeInTheDocument()
  })

  it('with no purchase either, keeps the first-use screen', async () => {
    cardOnly([])
    open()
    expect(await screen.findByText(firstUse)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Observações/ })).not.toBeInTheDocument()
  })
})

/* ---------- focus while the next month loads ---------- */

describe('month summary while the chosen month loads', () => {
  const two = addMonths(now, -2)

  /** Chooses with the keyboard while the answer of `target` waits. */
  async function chooseSlowly(name: string, target: string) {
    const api = server(
      new Map([
        [now, { result: 30 }],
        [two, { result: 20 }],
        [previous, { result: 10 }],
      ]),
    )
    api.slow.add(target)
    open()
    await leftOver()
    const table = screen.getByRole('table')
    const button = screen.getByRole('button', { name })
    button.focus()
    await userEvent.keyboard('{Enter}')

    expect(document.activeElement).toBe(button)
    expect(table).toBeInTheDocument()
    expect(sentence()).toContain('Carregando')
    expect(sentence()).not.toContain('R$')

    await waitFor(() => expect(api.held_back.has(target)).toBe(true))
    api.held_back.get(target)?.()
    await waitFor(() => expect(sentence()).not.toContain('Carregando'))
    expect(document.activeElement).toBe(button)
  }

  it('keeps the focus on the month heading pressed', async () => {
    await chooseSlowly(formatMonth(two), two)
  })

  it('keeps the focus on "Mês anterior"', async () => {
    await chooseSlowly('Mês anterior', previous)
  })

  it('keeps the focus on "Próximo mês"', async () => {
    await chooseSlowly('Próximo mês', addMonths(now, 1))
  })

  it('keeps the focus on "Próximo mês" when no column is left to compare', async () => {
    const api = server(wholeYear())
    const target = `${thisYear + 1}-06`
    api.slow.add(target)
    open()
    await forward(stepsTo(17))
    await leftOver()
    const button = screen.getByRole('button', { name: 'Próximo mês' })
    button.focus()
    await userEvent.keyboard('{Enter}')
    expect(document.activeElement).toBe(button)
    expect(await screen.findByText('Ainda sem comparação para estes meses.')).toBeInTheDocument()
    api.held_back.get(target)?.()
    await waitFor(() => expect(sentence()).toContain('nenhum lançamento'))
    expect(document.activeElement).toBe(button)
  })
})
