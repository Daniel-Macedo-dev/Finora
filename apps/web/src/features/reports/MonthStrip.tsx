import type { CSSProperties } from 'react'
import { formatMoney, type CurrencyCode } from '../../lib/money'
import { formatMonth } from '../../lib/format'
import { baseFigure, type BaseFigure } from './figures'
import { monthKey, monthName } from './months'
import type { MonthReport } from './types'

interface MonthStripProps {
  year: number
  baseCurrency: CurrencyCode
  months: MonthReport[]
  /** Open the month, scroll to it and move focus to its heading. */
  onSelect: (month: number) => void
}

interface Column {
  month: number
  title: string
  short: string
  quiet: boolean
  income: BaseFigure | null
  expense: BaseFigure | null
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function spoken(label: string, figure: BaseFigure | null): string {
  return `${label} ${figure ? formatMoney(figure.amount, figure.currency) : 'total incompleto'}`
}

/** Bar height as a share of the tallest bar: display scale only, the figures are the API's. */
function barStyle(figure: BaseFigure | null, tallest: number): CSSProperties | undefined {
  if (!figure || tallest <= 0) {
    return undefined
  }
  return { '--bar': `${(Math.abs(figure.amount) / tallest) * 100}%` } as CSSProperties
}

function barState(figure: BaseFigure | null): 'value' | 'zero' | 'incomplete' {
  if (!figure) return 'incomplete'
  return figure.amount === 0 ? 'zero' : 'value'
}

/**
 * Twelve months, two bars each (income, expense), in the base currency the API
 * converted to, and the way to jump to a month. A month the API could not total
 * is drawn as an empty dashed bar and said so out loud; a month with no movement
 * is muted and has nowhere to go. The expense bar is hatched, so the two are
 * told apart by pattern and by the legend, not by hue.
 */
export default function MonthStrip({ year, baseCurrency, months, onSelect }: MonthStripProps) {
  const columns: Column[] = months.map((month) => ({
    month: month.month,
    title: capitalise(formatMonth(monthKey(year, month.month))),
    short: monthName(year, month.month).slice(0, 3),
    quiet: month.byCategory.length === 0,
    income: baseFigure(month.totals.income),
    expense: baseFigure(month.totals.expense),
  }))
  const tallest = Math.max(
    0,
    ...columns
      .filter((column) => !column.quiet)
      .flatMap((column) => [column.income, column.expense])
      .map((figure) => (figure ? Math.abs(figure.amount) : 0)),
  )
  const hasIncomplete = columns.some(
    (column) => !column.quiet && (column.income === null || column.expense === null),
  )

  return (
    <section aria-labelledby="report-strip-title" className="report-strip">
      <div className="report-strip-head">
        <h2 id="report-strip-title" className="report-strip-title">
          Mês a mês
        </h2>
        <p className="report-strip-legend">
          <span className="report-legend-item">
            <span className="report-swatch report-swatch-income" aria-hidden="true" />
            Receitas
          </span>
          <span className="report-legend-item">
            <span className="report-swatch report-swatch-expense" aria-hidden="true" />
            Despesas
          </span>
          {hasIncomplete && (
            <span className="report-legend-item">
              <span className="report-swatch report-swatch-incomplete" aria-hidden="true" />
              Total incompleto
            </span>
          )}
          <span className="report-legend-scale">Em {baseCurrency}</span>
        </p>
      </div>

      <ul className="report-strip-list">
        {columns.map((column) => {
          const bars = (
            <span className="report-strip-plot" aria-hidden="true">
              <span
                className="report-bar report-bar-income"
                data-state={column.quiet ? 'zero' : barState(column.income)}
                style={barStyle(column.income, tallest)}
              />
              <span
                className="report-bar report-bar-expense"
                data-state={column.quiet ? 'zero' : barState(column.expense)}
                style={barStyle(column.expense, tallest)}
              />
            </span>
          )
          return (
            <li key={column.month} className="report-strip-item">
              {column.quiet ? (
                <span className="report-strip-cell" data-quiet="true">
                  <span className="visually-hidden">{column.title}: sem movimento</span>
                  {bars}
                  <span className="report-strip-month" aria-hidden="true">
                    {column.short}
                  </span>
                </span>
              ) : (
                <button
                  type="button"
                  className="report-strip-cell"
                  aria-label={`Ir para ${column.title}: ${spoken('receitas', column.income)}, ${spoken('despesas', column.expense)}`}
                  onClick={() => onSelect(column.month)}
                >
                  {bars}
                  <span className="report-strip-month" aria-hidden="true">
                    {column.short}
                  </span>
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
