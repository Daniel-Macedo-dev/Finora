import type { CSSProperties } from 'react'
import Money from '../../components/Money'
import { Skeleton } from '../../components/ui/skeleton'
import { formatMonth } from '../../lib/format'
import { formatMoney, type CurrencyCode } from '../../lib/money'
import { currentMonth } from '../../lib/month'
import type { MonthReport } from '../reports/types'
import { categoryRows, monthResultCell, monthWord, type Cell, type CategoryRow } from './monthGrid'
import './MonthPicture.css'

/** How many categories the picture draws; the table below has every one. */
const CATEGORIES_DRAWN = 5

interface MonthPictureProps {
  /** The six months shown, oldest first; the last one is the chosen month. */
  months: string[]
  reports: Array<MonthReport | undefined>
  currency: CurrencyCode
  baseCurrency: CurrencyCode
  loading: boolean
}

const shortMonth = (month: string) => formatMonth(month).slice(0, 3)

/** Bar lengths only: the share of the longest bar, never a figure to read. */
const share = (amount: number, longest: number) => (longest > 0 ? Math.abs(amount) / longest : 0)

function amountsOf(cells: ReadonlyArray<Cell | null>): number[] {
  return cells.flatMap((cell) => (cell?.kind === 'amount' ? [cell.amount] : []))
}

/** The months' results around a zero line. A null cell is a month not reported yet. */
function Results({
  months,
  cells,
  currency,
}: {
  months: string[]
  cells: Array<Cell | null>
  currency: CurrencyCode
}) {
  const chosen = months[months.length - 1] as string
  const today = currentMonth()
  const amounts = amountsOf(cells)
  const above = Math.max(0, ...amounts)
  const below = Math.max(0, ...amounts.map((amount) => -amount))
  const scale = {
    '--above': above + below > 0 ? above / (above + below) : 1,
    '--has-below': below > 0 ? 1 : 0,
  } as CSSProperties

  const value = (cell: Cell | null) => {
    if (cell?.kind === 'amount') {
      return (
        <Money value={cell.amount} currency={currency} tone={cell.amount < 0 ? 'negative' : undefined} />
      )
    }
    if (cell?.kind === 'missing') {
      return <span className="picture-unknown">{cell.converted ? 'sem cotação' : 'sem total'}</span>
    }
    return (
      <span className="picture-unknown">
        <span aria-hidden="true">—</span>
        <span className="visually-hidden">{cell ? 'sem lançamento' : 'ainda sem comparação'}</span>
      </span>
    )
  }

  return (
    <div className="picture-results">
      <p className="picture-title">Resultado mês a mês</p>
      <ol className="picture-months" style={scale} aria-label="Resultado mês a mês">
        {months.map((month, index) => {
          const cell = cells[index] ?? null
          const amount = cell?.kind === 'amount' ? cell.amount : null
          const negative = amount !== null && amount < 0
          const bar =
            amount === null || amount === 0 ? null : (
              <span
                className={negative ? 'picture-bar picture-bar-negative' : 'picture-bar'}
                style={{ '--length': share(amount, negative ? below : above) } as CSSProperties}
                aria-hidden="true"
              />
            )
          const sub =
            month === chosen && month === today
              ? 'até hoje'
              : index === 0 || month.endsWith('-01')
                ? month.slice(0, 4)
                : null
          return (
            <li
              key={month}
              className={month === chosen ? 'picture-month picture-month-chosen' : 'picture-month'}
              aria-current={month === chosen ? 'true' : undefined}
            >
              <span className="picture-name">
                <span className="picture-name-short" aria-hidden="true">
                  {shortMonth(month)}
                </span>
                <span className="visually-hidden">{formatMonth(month)}: </span>
                {sub && <span className="picture-name-sub">{sub}</span>}
              </span>
              <span className="picture-above">
                {!negative && (
                  <>
                    <span className="picture-value">{value(cell)}</span>
                    {bar}
                  </>
                )}
              </span>
              <span className="picture-below">
                {negative && (
                  <>
                    {bar}
                    <span className="picture-value">{value(cell)}</span>
                  </>
                )}
              </span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

/**
 * The chosen month's largest expense categories, each with its six months on one
 * scale shared by every row, so a jump is as tall as it is large.
 */
function Categories({
  months,
  rows,
  currency,
}: {
  months: string[]
  rows: CategoryRow[]
  currency: CurrencyCode
}) {
  const chosen = months[months.length - 1] as string
  // Only spending is drawn: a refund or a credit arrives as a negative expense.
  const known = rows.filter((row) => {
    const cell = row.cells[months.length - 1]
    return cell?.kind === 'amount' && cell.amount > 0
  })
  const unknown = rows.filter((row) => row.cells[months.length - 1]?.kind === 'missing')
  // A category with no quotation may be the largest one: it keeps a place, and
  // the title stops claiming these are the largest.
  const unknownDrawn = unknown.slice(0, 2)
  const drawn = [...known.slice(0, CATEGORIES_DRAWN - unknownDrawn.length), ...unknownDrawn]
  if (drawn.length === 0) return null

  const longest = Math.max(0, ...drawn.flatMap((row) => amountsOf(row.cells)))
  const title = `${unknown.length > 0 ? 'Gastos' : 'Maiores gastos'} de ${monthWord(chosen)}`
  const spoken = (cell: Cell | undefined) =>
    cell?.kind === 'amount'
      ? formatMoney(cell.amount, currency)
      : cell?.kind === 'missing'
        ? 'sem cotação'
        : 'sem lançamento'

  return (
    <div className="picture-categories">
      <p className="picture-title">{title}</p>
      <ul className="picture-rows" aria-label={title} style={{ '--rows': drawn.length } as CSSProperties}>
        {drawn.map((row) => {
          const last = row.cells[months.length - 1]
          return (
            <li key={row.key} className="picture-row">
              <span className="picture-row-name">{row.name}</span>
              <span
                className="picture-history"
                role="img"
                aria-label={`${row.name} nos seis meses: ${months
                  .map((month, index) => `${formatMonth(month)}, ${spoken(row.cells[index])}`)
                  .join('; ')}`}
              >
                {months.map((month, index) => {
                  const cell = row.cells[index]
                  return (
                    <span
                      key={month}
                      className={month === chosen ? 'picture-slot picture-slot-chosen' : 'picture-slot'}
                    >
                      {cell?.kind !== 'amount' ? (
                        <span className="picture-gap" />
                      ) : (
                        // Zero or a negative month leaves its slot empty.
                        cell.amount > 0 && (
                          <span
                            className="picture-tick"
                            style={{ '--length': share(cell.amount, longest) } as CSSProperties}
                          />
                        )
                      )}
                    </span>
                  )
                })}
              </span>
              <span className="picture-row-value">
                {last?.kind === 'amount' ? (
                  <Money value={last.amount} currency={currency} />
                ) : (
                  <span className="picture-unknown">sem cotação</span>
                )}
              </span>
            </li>
          )
        })}
        <li className="picture-row picture-axis" aria-hidden="true">
          <span className="picture-axis-months">
            <span>{shortMonth(months[0] as string)}</span>
            <span className="picture-axis-chosen">{shortMonth(chosen)}</span>
          </span>
        </li>
      </ul>
    </div>
  )
}

/**
 * The six months drawn: how each one ended and what the chosen month was spent
 * on. Every number is one the API sent; only the lengths are worked out here.
 */
export default function MonthPicture({
  months,
  reports,
  currency,
  baseCurrency,
  loading,
}: MonthPictureProps) {
  const chosen = months[months.length - 1] as string
  // The grid's fill: the kit's `bg-muted` is faint on the page.
  if (loading) return <Skeleton className="skeleton picture-skeleton bg-(--bg-inset)" aria-hidden="true" />

  // The report stops at the current year: a later month is not an empty one.
  const thisYear = currentMonth().slice(0, 4)
  const cells = months.map((month, index) =>
    month.slice(0, 4) > thisYear ? null : monthResultCell(reports[index], currency),
  )
  const expenses = categoryRows(reports, currency, baseCurrency).filter((row) => row.type === 'EXPENSE')

  return (
    <figure className="month-picture" aria-label={`Gráfico dos seis meses até ${formatMonth(chosen)}`}>
      <Results months={months} cells={cells} currency={currency} />
      <Categories months={months} rows={expenses} currency={currency} />
    </figure>
  )
}
