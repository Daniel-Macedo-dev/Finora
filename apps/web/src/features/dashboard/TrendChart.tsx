import { useState, type ReactNode } from 'react'
import EndMarker from '../../components/EndMarker'
import Money from '../../components/Money'
import { formatMonth } from '../../lib/format'
import { currencyName, formatMoney, formatMoneyCompact, type CurrencyCode } from '../../lib/money'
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
  const expenses = points.map((point) => point.expense)
  const incomes = points.map((point) => point.income)
  const range = (values: number[]) =>
    `de ${formatMoney(Math.min(...values), currency)} a ${formatMoney(Math.max(...values), currency)}`
  return (
    `Despesas por mês em ${currency}, de ${formatMonth(points[0].month)} a ` +
    `${formatMonth(points[points.length - 1].month)}: ${range(expenses)}. ` +
    `A linha tracejada são as receitas: ${range(incomes)}.`
  )
}

/** Where the highest value and zero sit, in percent of the plot height. */
const PLOT_TOP = 12
const PLOT_BOTTOM = 88

/** Two labels closer than this (in percent of the plot height) would touch. */
const MIN_LABEL_GAP = 14

interface AxisLabel {
  key: string
  y: number
  text: string
}

/**
 * One series as a plotter line: the monthly expense as a thin solid line, the
 * monthly income as a dashed reference, both straight from the API's points.
 * Nothing is computed from money: the plot only scales the values to the box.
 * The latest month carries the end marker (a ring and a thin drop line) and
 * the two values are printed at the line ends; three y labels and three x
 * labels are all the axes there are.
 */
function SeriesChart({ series, kpis }: { series: MonthTrendSeries; kpis: ReactNode }) {
  const currency: CurrencyCode = series.currency
  const points = fromFirstMonthWithData(series.points)
  const count = points.length
  const values = points.flatMap((point) => [point.income, point.expense])
  // The scale always contains zero.
  const low = Math.min(0, ...values)
  const high = Math.max(0, ...values)
  const span = high - low || 1
  const yOf = (value: number) => PLOT_BOTTOM - ((value - low) / span) * (PLOT_BOTTOM - PLOT_TOP)
  const xOf = (index: number) => (count > 1 ? (index / (count - 1)) * 100 : 50)

  const expenseLine = points.map((point, index) => `${xOf(index)},${yOf(point.expense)}`).join(' ')
  const incomeLine = points.map((point, index) => `${xOf(index)},${yOf(point.income)}`).join(' ')

  const last = points[count - 1]
  const lastX = xOf(count - 1)
  const expenseY = yOf(last.expense)
  const incomeY = yOf(last.income)
  const zeroY = yOf(0)

  // Y labels, all of them values the API sent: the highest plotted value, the
  // lowest month of the solid line, and zero.
  const lowestExpense = Math.min(...points.map((point) => point.expense))
  const candidates: AxisLabel[] = [
    { key: 'high', y: yOf(high), text: formatMoneyCompact(high, currency) },
    { key: 'low', y: yOf(lowestExpense), text: formatMoneyCompact(lowestExpense, currency) },
    { key: 'zero', y: zeroY, text: formatMoneyCompact(0, currency) },
  ]
  const axisLabels = candidates.filter(
    (label, index) =>
      candidates.findIndex((other) => Math.abs(other.y - label.y) < MIN_LABEL_GAP) === index,
  )

  // Which end label sits above its point: the line that is higher on the plot.
  const expenseAbove = expenseY <= incomeY

  const monthLabels = [
    { index: 0, align: 'start' },
    ...(count > 2 ? [{ index: Math.floor((count - 1) / 2), align: 'center' }] : []),
    ...(count > 1 ? [{ index: count - 1, align: 'end' }] : []),
  ]

  return (
    <figure className="trend">
      {kpis}
      <div className="trend-body">
        <div className="trend-yaxis" aria-hidden="true">
          {axisLabels.map((label) => (
            <span
              key={label.key}
              className="trend-ylabel"
              data-money-compact=""
              style={{ top: `${label.y}%` }}
            >
              {label.text}
            </span>
          ))}
        </div>
        <div className="trend-plot" role="img" aria-label={describe(currency, points)}>
          <svg className="trend-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {axisLabels.map((label) => (
              <line
                key={label.key}
                className="trend-grid"
                x1="0"
                x2="100"
                y1={label.y}
                y2={label.y}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            <polyline className="trend-line-income" points={incomeLine} fill="none" vectorEffect="non-scaling-stroke" />
            <polyline className="trend-line" points={expenseLine} fill="none" vectorEffect="non-scaling-stroke" />
          </svg>
          <EndMarker left={lastX} top={expenseY} dropTo={zeroY} />
          <span
            className={`trend-end trend-end-${expenseAbove ? 'above' : 'below'}`}
            style={{ top: `${expenseY}%` }}
          >
            <span className="trend-end-name">Despesas</span>
            <Money value={last.expense} currency={currency} />
          </span>
          <span
            className={`trend-end trend-end-${expenseAbove ? 'below' : 'above'}`}
            style={{ top: `${incomeY}%` }}
          >
            <span className="trend-end-name">Receitas</span>
            <Money value={last.income} currency={currency} />
          </span>
        </div>
        <div className="trend-xaxis" aria-hidden="true">
          {monthLabels.map(({ index, align }) => (
            <span
              key={points[index].month}
              className={`trend-xlabel trend-xlabel-${align}`}
              style={{ left: `${xOf(index)}%` }}
            >
              {shortMonth(points[index].month)}
            </span>
          ))}
        </div>
      </div>
      {/* The same numbers as the line, for anyone who cannot see them. */}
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

interface TrendChartProps {
  series: MonthTrendSeries[]
  baseCurrency: CurrencyCode
  /** The small figures that sit above the line (month result, savings rate). */
  kpis: ReactNode
}

/**
 * One chart at a time, in one currency.
 *
 * <p>A scale carries a single denomination. Putting reais and dollars on the
 * same one would make the higher line look like the larger sum, so the chart
 * shows the base currency and, when the window holds more than one currency,
 * a small switch picks the other. The amounts printed on the chart carry their
 * symbol, which says the currency once per figure.
 */
export default function TrendChart({ series, baseCurrency, kpis }: TrendChartProps) {
  const withData = series.filter((entry) => fromFirstMonthWithData(entry.points).length > 0)
  const [chosen, setChosen] = useState<CurrencyCode | null>(null)

  if (withData.length === 0) {
    return (
      <>
        {kpis}
        <div className="trend-empty">
          <svg className="state-empty-line" viewBox="0 0 320 24" preserveAspectRatio="none" aria-hidden="true">
            <line x1="0" y1="12" x2="320" y2="12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          </svg>
          <p className="dash-empty">Ainda não há dados suficientes para o gráfico.</p>
        </div>
      </>
    )
  }

  const current =
    withData.find((entry) => entry.currency === chosen) ??
    withData.find((entry) => entry.currency === baseCurrency) ??
    withData[0]

  return (
    <>
      {withData.length > 1 && (
        <div className="trend-currencies" role="group" aria-label="Moeda do gráfico">
          {withData.map((entry) => (
            <button
              key={entry.currency}
              type="button"
              className="btn btn-secondary trend-currency"
              aria-pressed={entry.currency === current.currency}
              title={currencyName(entry.currency)}
              onClick={() => setChosen(entry.currency)}
            >
              {entry.currency}
            </button>
          ))}
        </div>
      )}
      <SeriesChart key={current.currency} series={current} kpis={kpis} />
    </>
  )
}
