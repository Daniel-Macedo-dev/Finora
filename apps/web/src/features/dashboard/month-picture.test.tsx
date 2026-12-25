import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { emptyTotals, type CurrencyTotals } from '../../lib/money'
import { addMonths, currentMonth } from '../../lib/month'
import { formatMonth } from '../../lib/format'
import { screen, within } from '../../test/screen'
import type { CategoryReport, MonthReport } from '../reports/types'
import MonthPicture from './MonthPicture'
import { sixMonths } from './monthGrid'

/** The picture of the six months: what is drawn, and what is said instead of drawn. */

const reais = (amount: number): CurrencyTotals => ({
  ...emptyTotals('BRL'),
  byCurrency: [{ amount, currency: 'BRL' }],
  baseComplete: true,
  baseTotal: amount,
})

const unconverted: CurrencyTotals = {
  ...emptyTotals('BRL'),
  byCurrency: [{ amount: 40, currency: 'USD' }],
  baseComplete: false,
  baseTotal: null,
  converted: {
    currency: 'BRL',
    amount: null,
    status: 'RATE_MISSING',
    appliedRates: [],
    missing: [{ from: 'USD', to: 'BRL', fromDate: '2026-01-02', toDate: '2026-01-02' }],
  },
}

const category = (categoryId: number | null, categoryName: string, amount: number): CategoryReport => ({
  categoryId,
  categoryName,
  type: 'EXPENSE',
  nativeByCurrency: [{ currency: 'BRL', amount }],
})

function month(key: string, result: number | CurrencyTotals, byCategory = [category(1, 'Moradia', 100)]) {
  const totals = typeof result === 'number' ? reais(result) : result
  return {
    month: Number(key.slice(5)),
    byCategory,
    totals: { income: totals, expense: totals, monthResult: totals },
  } satisfies MonthReport
}

function draw(months: string[], reports: Array<MonthReport | undefined>) {
  return render(
    <MemoryRouter>
      <MonthPicture months={months} reports={reports} currency="BRL" baseCurrency="BRL" loading={false} />
    </MemoryRouter>,
  )
}

/** One entry per month of the results, oldest first. */
function results(): HTMLElement[] {
  return within(screen.getByRole('list', { name: 'Resultado mês a mês' })).getAllByRole('listitem')
}

const text = (element: Element) => (element.textContent ?? '').replace(/\s/g, ' ')
const bars = (element: Element) => element.querySelectorAll('.picture-bar')

const now = currentMonth()
const window6 = sixMonths(now)

describe('month picture', () => {
  it('tells a negative month from the positive ones by its side of the line and its sign', () => {
    draw(
      window6,
      window6.map((key, index) => month(key, index === 5 ? -450 : 300)),
    )
    const [first, , , , , last] = results() as HTMLElement[]

    expect(text(last!)).toContain('-R$ 450,00')
    expect(last!.querySelector('.picture-below .picture-bar-negative')).not.toBeNull()
    expect(last!.querySelector('.picture-above .picture-bar')).toBeNull()
    expect(first!.querySelector('.picture-above .picture-bar')).not.toBeNull()
    expect(first!.querySelector('.picture-below .picture-bar')).toBeNull()
    // The chosen month is also the one marked, in markup and in its class.
    expect(last).toHaveAttribute('aria-current', 'true')
    expect(last).toHaveClass('picture-month-chosen')
    expect(first).not.toHaveAttribute('aria-current')
  })

  it('writes a dash and no bar, never zero, for a month without data', () => {
    draw(
      window6,
      window6.map((key, index) => (index === 2 ? month(key, 0, []) : month(key, 300))),
    )
    const empty = results()[2]!

    expect(text(empty)).toContain('—')
    expect(text(empty)).toContain('sem lançamento')
    expect(text(empty)).not.toContain('R$')
    expect(bars(empty)).toHaveLength(0)
  })

  it('writes the value of a month with result 0 and draws no bar for it', () => {
    draw(
      window6,
      window6.map((key, index) => month(key, index === 5 ? 0 : 300)),
    )
    const zero = results()[5]!

    expect(text(zero)).toContain('R$ 0,00')
    expect(bars(zero)).toHaveLength(0)
  })

  it('says a rate is missing in the month and keeps the category it cannot measure', () => {
    const foreign: CategoryReport = {
      categoryId: 2,
      categoryName: 'Viagem',
      type: 'EXPENSE',
      nativeByCurrency: [{ currency: 'USD', amount: 40 }],
    }
    draw(
      window6,
      window6.map((key, index) =>
        index === 5 ? month(key, unconverted, [category(1, 'Moradia', 100), foreign]) : month(key, 300),
      ),
    )
    const chosen = results()[5]!

    expect(text(chosen)).toContain('sem cotação')
    expect(bars(chosen)).toHaveLength(0)
    // The title no longer claims these are the largest: one has no figure.
    const list = screen.getByRole('list', { name: /^Gastos de / })
    expect(within(list).getByText('Viagem').closest('li')).toHaveTextContent('sem cotação')
    expect(screen.queryByText(/^Maiores gastos/)).not.toBeInTheDocument()
  })

  it('names the year where the six months cross it', () => {
    const months = sixMonths('2026-02')
    draw(
      months,
      months.map((key) => month(key, 300)),
    )
    const items = results()

    expect(text(items[0]!)).toContain('2025')
    expect(text(items[4]!)).toContain('2026')
    expect(text(items[1]!)).not.toMatch(/202\d(?!.*:)/)
    expect(screen.getByRole('figure', { name: 'Gráfico dos seis meses até fevereiro de 2026' })).toBeInTheDocument()
  })

  it('draws one month for a new user and nothing for the five before', () => {
    draw(
      window6,
      window6.map((key, index) =>
        index === 5 ? month(key, 2263.6, [category(1, 'Moradia', 950)]) : month(key, 0, []),
      ),
    )

    expect(results().map((item) => bars(item).length)).toEqual([0, 0, 0, 0, 0, 1])
    const history = screen.getByRole('img', { name: /^Moradia nos seis meses/ })
    expect(history.querySelectorAll('.picture-tick')).toHaveLength(1)
    expect(history.querySelectorAll('.picture-gap')).toHaveLength(5)
    expect(history.getAttribute('aria-label')).toContain(`${formatMonth(addMonths(now, -1))}, sem lançamento`)
  })

  it('draws the largest categories of the chosen month on one scale', () => {
    const names = ['Moradia', 'Lazer', 'Alimentação', 'Saúde', 'Educação', 'Pets']
    draw(
      window6,
      window6.map((key, index) =>
        month(
          key,
          300,
          names.map((name, at) => category(at + 1, name, name === 'Lazer' && index === 5 ? 2000 : 600 - at * 50)),
        ),
      ),
    )
    const rows = screen.getAllByRole('img').map((image) => image.getAttribute('aria-label')!.split(' nos ')[0])
    expect(rows).toEqual(['Lazer', 'Moradia', 'Alimentação', 'Saúde', 'Educação'])

    const lengths = (name: RegExp) =>
      Array.from(screen.getByRole('img', { name }).querySelectorAll<HTMLElement>('.picture-tick'), (tick) =>
        Number(tick.style.getPropertyValue('--length')),
      )
    expect(lengths(/^Lazer/)[5]).toBe(1)
    expect(lengths(/^Lazer/)[0]).toBeCloseTo(550 / 2000)
    expect(lengths(/^Moradia/)[5]).toBeCloseTo(600 / 2000)
  })

  // A card refund or credit arrives as a negative expense.
  it('does not draw a refund as spending', () => {
    const { container } = draw(
      window6,
      window6.map((key, index) =>
        month(key, 300, [
          category(1, 'Mercado', 300),
          category(2, 'Transporte', 200),
          ...(index === 5 ? [category(null, 'Sem categoria', -900)] : []),
        ]),
      ),
    )

    const rows = screen.getAllByRole('img').map((image) => image.getAttribute('aria-label')!.split(' nos ')[0])
    expect(rows).toEqual(['Mercado', 'Transporte'])
    expect(screen.queryByText('Sem categoria')).not.toBeInTheDocument()
    const lengths = Array.from(container.querySelectorAll<HTMLElement>('[style*="--length"]'), (mark) =>
      Number(mark.style.getPropertyValue('--length')),
    )
    expect(Math.max(...lengths)).toBeLessThanOrEqual(1)
  })

  it('leaves the slot of a negative past month empty and still says its value', () => {
    draw(
      window6,
      window6.map((key, index) => month(key, 300, [category(1, 'Mercado', index === 2 ? -900 : 300)])),
    )
    const history = screen.getByRole('img', { name: /^Mercado nos seis meses/ })
    const slot = history.querySelectorAll('.picture-slot')[2]!

    expect(slot.querySelector('.picture-tick')).toBeNull()
    expect(slot.querySelector('.picture-gap')).toBeNull()
    expect(history.querySelectorAll('.picture-tick')).toHaveLength(5)
    expect(history.getAttribute('aria-label')!.replace(/\s/g, ' ')).toContain(
      `${formatMonth(addMonths(now, -3))}, -R$ 900,00`,
    )
  })

  it.each([-900, 0])('draws no categories when the only one of the month is %s', (amount) => {
    draw(
      window6,
      window6.map((key, index) => month(key, 300, [category(1, 'Mercado', index === 5 ? amount : 300)])),
    )

    expect(screen.queryByText(/gastos de /i)).not.toBeInTheDocument()
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(results().map((item) => bars(item).length)).toEqual([1, 1, 1, 1, 1, 1])
  })
})
