import Money from '../../components/Money'
import { formatMonth } from '../../lib/format'
import { currencyLabel, formatMoney, type CurrencyCode } from '../../lib/money'
import type { MonthTrendSeries } from './types'

const SHORT_MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

/** The plot is drawn on a fixed grid and stretched; the lines keep a constant stroke. */
const PLOT_WIDTH = 600
const PLOT_HEIGHT = 200
const TICK_INTERVALS = 3

const tickFormat = new Intl.NumberFormat('pt-BR', {
  notation: 'compact',
  compactDisplay: 'short',
  maximumFractionDigits: 1,
})

function shortMonth(month: string): string {
  const [, monthPart] = month.split('-')
  return SHORT_MONTHS[Number(monthPart) - 1] ?? month
}

/**
 * Round axis bounds, so the ticks read 0 / 5 mil / 10 mil rather than fractions
 * of the largest value. The domain always contains zero and reaches below it
 * when a month is negative, so no point is ever drawn outside the plot. This is
 * chart scaling only: no figure shown to the reader is derived from it.
 */
function niceAxis(lowest: number, highest: number): { step: number; bottom: number; top: number } {
  const low = Math.min(0, lowest)
  const high = Math.max(0, highest)
  const raw = (high - low) / TICK_INTERVALS
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  const normalized = raw / magnitude
  const factor = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10
  const step = factor * magnitude
  // `+ 0` turns a -0 into 0 so the axis never prints "-0".
  return { step, bottom: Math.floor(low / step) * step + 0, top: Math.ceil(high / step) * step + 0 }
}

function describe(series: MonthTrendSeries): string {
  const { currency, points } = series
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

function SeriesChart({ series }: { series: MonthTrendSeries }) {
  const currency: CurrencyCode = series.currency
  const { points } = series
  const values = points.flatMap((point) => [point.income, point.expense])
  const { step, bottom, top } = niceAxis(Math.min(...values), Math.max(...values))
  const intervals = Math.max(1, Math.round((top - bottom) / step))
  const ticks = Array.from({ length: intervals + 1 }, (_, index) => bottom + index * step + 0)

  const x = (index: number) => ((index + 0.5) / points.length) * PLOT_WIDTH
  const y = (value: number) => PLOT_HEIGHT - ((value - bottom) / (top - bottom)) * PLOT_HEIGHT
  const line = (pick: (point: (typeof points)[number]) => number) =>
    points.map((point, index) => `${x(index).toFixed(1)},${y(pick(point)).toFixed(1)}`).join(' ')
  const incomeLine = line((point) => point.income)
  const expenseLine = line((point) => point.expense)
  // The income area is filled down to the zero line, not to the plot floor.
  const zeroY = y(0).toFixed(1)
  const area = `${x(0).toFixed(1)},${zeroY} ${incomeLine} ${x(points.length - 1).toFixed(1)},${zeroY}`

  return (
    <figure className="dash-chart">
      <div className="dash-chart-plot" role="img" aria-label={describe(series)}>
        <div className="dash-chart-yaxis" aria-hidden="true">
          {ticks.map((tick) => (
            <span
              key={tick}
              className="dash-chart-tick"
              style={{ bottom: `${((tick - bottom) / (top - bottom)) * 100}%` }}
            >
              {tickFormat.format(tick)}
            </span>
          ))}
        </div>
        <svg
          className="dash-chart-svg"
          viewBox={`0 0 ${PLOT_WIDTH} ${PLOT_HEIGHT}`}
          preserveAspectRatio="none"
          aria-hidden="true"
          focusable="false"
        >
          {ticks.map((tick) => (
            <line
              key={tick}
              className={tick === 0 ? 'dash-chart-grid dash-chart-zero' : 'dash-chart-grid'}
              x1={0}
              x2={PLOT_WIDTH}
              y1={y(tick)}
              y2={y(tick)}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          <polygon className="dash-chart-area" points={area} />
          <polyline
            className="dash-chart-line dash-chart-income"
            points={incomeLine}
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
          <polyline
            className="dash-chart-line dash-chart-expense"
            points={expenseLine}
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </div>
      <div className="dash-chart-xaxis" aria-hidden="true">
        {points.map((point) => (
          <span key={point.month}>{shortMonth(point.month)}</span>
        ))}
      </div>
      {/* The same numbers as the lines, for anyone who cannot see them. */}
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

function Legend() {
  return (
    <ul className="dash-legend" aria-label="Legenda do gráfico">
      <li>
        <span className="dash-legend-line dash-legend-income" aria-hidden="true" /> Receitas (linha contínua)
      </li>
      <li>
        <span className="dash-legend-line dash-legend-expense" aria-hidden="true" /> Despesas (linha tracejada)
      </li>
    </ul>
  )
}

/**
 * One chart per currency.
 *
 * <p>An axis carries a single denomination. Plotting reais and dollars on the
 * same scale would make the taller line look like the larger sum, so each
 * currency gets its own chart with its own axis and an explicit heading — the
 * denomination is never left to the reader to infer.
 */
export default function TrendChart({ series }: { series: MonthTrendSeries[] }) {
  const withData = series.filter((entry) =>
    entry.points.length > 0 && entry.points.some((point) => point.income !== 0 || point.expense !== 0),
  )
  if (withData.length === 0) {
    return <p className="dash-empty">Ainda não há dados suficientes para o gráfico.</p>
  }
  if (withData.length === 1) {
    return (
      <>
        <Legend />
        <p className="dash-chart-currency">Valores em {currencyLabel(withData[0].currency)}.</p>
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
      <p className="stat-footnote" role="note">
        Uma série por moeda. Os valores não são somados entre moedas — isso exigiria cotações, que
        ainda não existem no Finora.
      </p>
    </>
  )
}
