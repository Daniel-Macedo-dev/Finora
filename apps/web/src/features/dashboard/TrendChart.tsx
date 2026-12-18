import type { CSSProperties } from 'react'
import Money from '../../components/Money'
import { formatMonth } from '../../lib/format'
import { currencyLabel, formatMoney, type CurrencyCode } from '../../lib/money'
import type { MonthTrendPoint, MonthTrendSeries } from './types'

const SHORT_MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

function shortMonth(month: string): string {
  const [, monthPart] = month.split('-')
  return SHORT_MONTHS[Number(monthPart) - 1] ?? month
}

/**
 * The months worth drawing: from the first one that holds any income or expense
 * onward. Leading months with nothing in them are dropped rather than drawn as a
 * flat run of zeros; a quiet month after the first one with data stays, because
 * there it is information.
 */
function fromFirstMonthWithData(points: MonthTrendPoint[]): MonthTrendPoint[] {
  const first = points.findIndex((point) => point.income !== 0 || point.expense !== 0)
  return first === -1 ? [] : points.slice(first)
}

function describe(currency: CurrencyCode, points: MonthTrendPoint[]): string {
  const incomes = points.map((point) => point.income)
  const expenses = points.map((point) => point.expense)
  const range = (values: number[]) =>
    `de ${formatMoney(Math.min(...values), currency)} a ${formatMoney(Math.max(...values), currency)}`
  return (
    `Receitas e despesas em ${currency}, de ${formatMonth(points[0].month)} a ` +
    `${formatMonth(points[points.length - 1].month)}. ` +
    `Receitas ${range(incomes)}; despesas ${range(expenses)}.`
  )
}

interface BarProps {
  kind: 'income' | 'expense'
  value: number
  currency: CurrencyCode
  /** Where zero sits on the track, and how many percent one unit takes: display scaling only. */
  low: number
  span: number
}

/**
 * One bar and its value, on a track shared by every bar of the chart. The bar
 * runs from the zero line to the value (leftward for a negative month), so
 * lengths stay comparable across months. The value is printed after the bar, in
 * the same row, with its currency: nothing has to be read off an axis.
 */
function Bar({ kind, value, currency, low, span }: BarProps) {
  const left = ((Math.min(value, 0) - low) / span) * 100
  const width = (Math.abs(value) / span) * 100
  return (
    <div className="dash-bars-line">
      <span
        className={`dash-bars-bar dash-bars-${kind}${value === 0 ? ' dash-bars-none' : ''}`}
        style={{ marginLeft: `${left}%`, width: `${width}%` }}
        aria-hidden="true"
      />
      <span className="dash-bars-value">
        <Money value={value} currency={currency} />
      </span>
    </div>
  )
}

function SeriesChart({ series }: { series: MonthTrendSeries }) {
  const currency: CurrencyCode = series.currency
  const points = fromFirstMonthWithData(series.points)
  const values = points.flatMap((point) => [point.income, point.expense])
  // The scale always contains zero, so a bar never starts anywhere else.
  const low = Math.min(0, ...values)
  const high = Math.max(0, ...values)
  const span = high - low || 1
  const zero = (0 - low) / span

  return (
    <figure className="dash-chart">
      <ol
        className="dash-bars"
        role="img"
        aria-label={describe(currency, points)}
        style={{ '--dash-zero': zero } as CSSProperties}
      >
        {points.map((point) => (
          <li key={point.month} className="dash-bars-month-row">
            <span className="dash-bars-month">{shortMonth(point.month)}</span>
            <div className="dash-bars-tracks">
              <Bar kind="income" value={point.income} currency={currency} low={low} span={span} />
              <Bar kind="expense" value={point.expense} currency={currency} low={low} span={span} />
            </div>
          </li>
        ))}
      </ol>
      {/* The same numbers as the bars, for anyone who cannot see them. */}
      <table className="visually-hidden">
        <caption>{`Receitas e despesas por mês em ${currency}`}</caption>
        <thead>
          <tr>
            <th scope="col">Mês</th>
            <th scope="col">Receitas</th>
            <th scope="col">Despesas</th>
          </tr>
        </thead>
        <tbody>
          {points.map((point) => (
            <tr key={point.month}>
              <th scope="row">{formatMonth(point.month)}</th>
              <td>
                <Money value={point.income} currency={currency} />
              </td>
              <td>
                <Money value={point.expense} currency={currency} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  )
}

/** Income is the solid bar and expense the hatched one, so the two never rest on colour alone. */
function Legend() {
  return (
    <ul className="dash-legend" aria-label="Legenda do gráfico">
      <li>
        <span className="dash-legend-swatch dash-bars-income" aria-hidden="true" /> Receitas (barra cheia)
      </li>
      <li>
        <span className="dash-legend-swatch dash-bars-expense" aria-hidden="true" /> Despesas (barra listrada)
      </li>
    </ul>
  )
}

/**
 * One chart per currency.
 *
 * <p>A scale carries a single denomination. Putting reais and dollars on the
 * same one would make the longer bar look like the larger sum, so each currency
 * gets its own chart and, when there is more than one, its own heading. The
 * amounts printed on the bars carry their symbol, which says the currency once
 * per figure; the page does not repeat a note about it here.
 */
export default function TrendChart({ series }: { series: MonthTrendSeries[] }) {
  const withData = series.filter((entry) => fromFirstMonthWithData(entry.points).length > 0)
  if (withData.length === 0) {
    return <p className="dash-empty">Ainda não há dados suficientes para o gráfico.</p>
  }
  if (withData.length === 1) {
    return (
      <>
        <Legend />
        <SeriesChart series={withData[0]} />
      </>
    )
  }
  return (
    <>
      <Legend />
      {withData.map((entry) => (
        <section key={entry.currency} aria-label={`Evolução em ${entry.currency}`}>
          <h3 className="dash-chart-currency">{currencyLabel(entry.currency)}</h3>
          <SeriesChart series={entry} />
        </section>
      ))}
    </>
  )
}
