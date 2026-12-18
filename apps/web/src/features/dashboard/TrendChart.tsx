import { useId } from 'react'
import EndMarker from '../../components/EndMarker'
import Money from '../../components/Money'
import { formatMonth } from '../../lib/format'
import { SIG } from '../../lib/signature'
import { currencyName, formatMoney, formatMoneyCompact, type CurrencyCode } from '../../lib/money'
import { fromFirstMonthWithData, roundAxisTop } from './trendSeries'
import type { MonthTrendPoint, MonthTrendSeries } from './types'

const SHORT_MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

function shortMonth(month: string): string {
  const [, monthPart] = month.split('-')
  return SHORT_MONTHS[Number(monthPart) - 1] ?? month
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

/** Where the highest tick and the lowest sit, in percent of the plot height. */
const PLOT_TOP = 4
const PLOT_BOTTOM = 100

interface AxisTick {
  key: string
  value: number
}

/** Zero, half and top: the three ticks of the value axis. */
function axisTicks(low: number, high: number): AxisTick[] {
  if (low < 0) {
    // A series below zero is not an income/expense pair; keep a plain three-tick scale.
    const mid = (low + high) / 2
    return [
      { key: 'low', value: low },
      { key: 'mid', value: mid },
      { key: 'top', value: high },
    ]
  }
  const top = roundAxisTop(high)
  return [
    { key: 'zero', value: 0 },
    { key: 'mid', value: top / 2 },
    { key: 'top', value: top },
  ]
}

interface CurrencySwitcherProps {
  currencies: CurrencyCode[]
  current: CurrencyCode
  onChange: (currency: CurrencyCode) => void
}

/**
 * A segmented track for the chart's currency: a warm stone channel, the active
 * currency an alabaster pill with a hairline edge and a small brass dot under the
 * code. A chart carries a single denomination, so this picks which one.
 */
export function CurrencySwitcher({ currencies, current, onChange }: CurrencySwitcherProps) {
  return (
    <div className="trend-currencies" role="group" aria-label="Moeda do gráfico">
      {currencies.map((currency) => (
        <button
          key={currency}
          type="button"
          className="trend-currency"
          aria-pressed={currency === current}
          title={currencyName(currency)}
          onClick={() => onChange(currency)}
        >
          {currency}
        </button>
      ))}
    </div>
  )
}

/**
 * One series as a drafting line: the monthly expense as a thick graphite line,
 * the monthly income as a dashed stone line, each with a faint wash under it,
 * both straight from the API's points. Nothing is computed from money: the plot
 * only scales the values to the box. The latest month carries the brass datum
 * with a drop stem to the calibrated baseline; the two latest values are printed
 * in a legend above the plot, never over it. Three round ticks on the value axis
 * and three months on the time axis are all the axes there are.
 */
export function SeriesPlot({ series }: { series: MonthTrendSeries }) {
  const gradientId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const currency: CurrencyCode = series.currency
  const points = fromFirstMonthWithData(series.points)
  const count = points.length
  const values = points.flatMap((point) => [point.income, point.expense])
  // The scale always contains zero.
  const low = Math.min(0, ...values)
  const high = Math.max(0, ...values)
  const ticks = axisTicks(low, high)
  const scaleLow = ticks[0].value
  const scaleHigh = ticks[ticks.length - 1].value
  const span = scaleHigh - scaleLow || 1
  const yOf = (value: number) =>
    PLOT_BOTTOM - ((value - scaleLow) / span) * (PLOT_BOTTOM - PLOT_TOP)
  const xOf = (index: number) => (count > 1 ? (index / (count - 1)) * 100 : 50)

  const expenseLine = points.map((point, index) => `${xOf(index)},${yOf(point.expense)}`).join(' ')
  const incomeLine = points.map((point, index) => `${xOf(index)},${yOf(point.income)}`).join(' ')

  const last = points[count - 1]
  const lastX = xOf(count - 1)
  const expenseY = yOf(last.expense)
  const zeroY = yOf(0)
  const baselineY = zeroY

  const washOf = (line: string) => `${line} ${xOf(count - 1)},${baselineY} ${xOf(0)},${baselineY}`

  const monthLabels = [
    { index: 0, align: 'start' },
    ...(count > 2 ? [{ index: Math.floor((count - 1) / 2), align: 'center' }] : []),
    ...(count > 1 ? [{ index: count - 1, align: 'end' }] : []),
  ]

  const solid = SIG === 'B'

  return (
    <figure className="trend" data-sig={SIG}>
      <div className="trend-legend">
        <span className="trend-scope">
          {solid ? `Fluxo mensal só em ${currency}` : `Série só em ${currency}`}
        </span>
        <ul className="trend-keys">
          <li className="trend-key">
            <svg className="trend-swatch" width="20" height="8" viewBox="0 0 20 8" aria-hidden="true">
              <line
                x1="1"
                y1="4"
                x2="19"
                y2="4"
                stroke="var(--chart-income)"
                strokeWidth="2"
                strokeDasharray="5 4"
                strokeLinecap="round"
              />
            </svg>
            <span className="trend-key-name">Receitas</span>
            <Money value={last.income} currency={currency} />
          </li>
          <li className="trend-key">
            <svg className="trend-swatch" width="20" height="8" viewBox="0 0 20 8" aria-hidden="true">
              <line
                x1="1"
                y1="4"
                x2="19"
                y2="4"
                stroke="var(--chart-expense)"
                strokeWidth="2.5"
                strokeLinecap="round"
              />
            </svg>
            <span className="trend-key-name">Despesas</span>
            <Money value={last.expense} currency={currency} />
          </li>
        </ul>
      </div>
      <div className="trend-body">
        <div className="trend-yaxis" aria-hidden="true">
          {ticks.map((tick) => (
            <span
              key={tick.key}
              className="trend-ylabel"
              data-money-compact=""
              style={{ top: `${yOf(tick.value)}%` }}
            >
              {formatMoneyCompact(tick.value, currency)}
            </span>
          ))}
        </div>
        <div className="trend-plot" role="img" aria-label={describe(currency, points)}>
          <svg className="trend-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {ticks.slice(1).map((tick) => (
              <line
                key={tick.key}
                className="trend-grid"
                x1="0"
                x2="100"
                y1={yOf(tick.value)}
                y2={yOf(tick.value)}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            <line
              className="trend-baseline"
              x1="0"
              x2="100"
              y1={baselineY}
              y2={baselineY}
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          <svg
            className="trend-svg trend-washes"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={`${gradientId}-expense`} x1="0" y1="0" x2="0" y2="1">
                <stop className="trend-wash-expense-top" offset="0" />
                <stop className="trend-wash-expense-bottom" offset="1" />
              </linearGradient>
              <linearGradient id={`${gradientId}-income`} x1="0" y1="0" x2="0" y2="1">
                <stop className="trend-wash-income-top" offset="0" />
                <stop className="trend-wash-income-bottom" offset="1" />
              </linearGradient>
            </defs>
            <polygon points={washOf(incomeLine)} fill={`url(#${gradientId}-income)`} />
            <polygon points={washOf(expenseLine)} fill={`url(#${gradientId}-expense)`} />
          </svg>
          <svg
            className="trend-svg trend-lines"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <polyline
              className="trend-line-income"
              points={incomeLine}
              fill="none"
              vectorEffect="non-scaling-stroke"
            />
            <polyline
              className="trend-line"
              points={expenseLine}
              fill="none"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {solid && (
            <svg
              className="trend-glow"
              width="96"
              height="96"
              viewBox="0 0 96 96"
              aria-hidden="true"
              focusable="false"
              style={{ left: `${lastX}%`, top: `${expenseY}%` }}
            >
              <defs>
                <radialGradient id={`${gradientId}-glow`}>
                  <stop offset="0" stopColor="var(--brand)" stopOpacity="0.12" />
                  <stop offset="1" stopColor="var(--brand)" stopOpacity="0" />
                </radialGradient>
              </defs>
              <circle cx="48" cy="48" r="48" fill={`url(#${gradientId}-glow)`} />
            </svg>
          )}
          <EndMarker
            left={lastX}
            top={expenseY}
            dropTo={baselineY}
            delay={solid ? '360ms' : '340ms'}
            stem={solid ? 'dashed' : 'solid'}
            kind={solid ? 'core' : 'ring'}
          />
        </div>
        <div className="trend-xaxis" aria-hidden="true">
          {monthLabels.map(({ index, align }) => (
            <span key={points[index].month}>
              <span className="trend-xtick" style={{ left: `${xOf(index)}%` }} />
              <span
                className={`trend-xlabel trend-xlabel-${align}${
                  solid && index === count - 1 ? ' trend-xbadge' : ''
                }`}
                style={{ left: `${xOf(index)}%` }}
              >
                {shortMonth(points[index].month)}
              </span>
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
