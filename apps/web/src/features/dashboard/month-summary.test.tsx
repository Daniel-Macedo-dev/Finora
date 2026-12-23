import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
        return Promise.resolve(
          year === state.failingYear ? answer({ status: 500 }, 500) : answer(reportOf(year, state.held)),
        )
      }
      if (path === '/insights') {
        return Promise.resolve(
          answer({ insights: [], aggregateCoverage: { complete: true, missingCurrencies: [], unavailableRules: [] } }),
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
})
