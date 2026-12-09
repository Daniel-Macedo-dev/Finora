import { useMemo, type ReactElement } from 'react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import Money from '../../components/Money'
import { formatDate } from '../../lib/format'
import { formatMoney, type CurrencyCode } from '../../lib/money'
import type { ForecastCurrencySummary, ForecastEvent } from './types'

type PointKind = 'open' | 'event' | 'close'

interface ChartPoint {
  /** Midnight UTC of the point's date: the axis is a real time axis. */
  t: number
  date: string
  balance: number
  kind: PointKind
  description?: string
  amount?: number
}

interface BalanceChartProps {
  summary: ForecastCurrencySummary
  /** Every event of the forecast; only this currency's are plotted. */
  events: ForecastEvent[]
  from: string
  to: string
}

const DAY_MS = 86_400_000

function toTime(isoDate: string): number {
  return Date.parse(`${isoDate}T00:00:00Z`)
}

/**
 * Round tick values for the value axis (1, 2, 5 times a power of ten). This is
 * where the axis starts and stops, not a financial figure: every plotted value
 * still comes from the API.
 */
function niceTicks(min: number, max: number, target = 5): number[] {
  let lo = min
  let hi = max
  if (!(hi > lo)) {
    const pad = Math.abs(lo) * 0.1 || 1
    lo -= pad
    hi += pad
  }
  const rough = (hi - lo) / (target - 1)
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  const fraction = rough / magnitude
  const step = (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * magnitude
  const first = Math.floor(lo / step) * step
  const last = Math.ceil(hi / step) * step
  const ticks: number[] = []
  for (let value = first; value <= last + step / 2; value += step) {
    ticks.push(Math.round(value / step) * step)
  }
  return ticks
}

const compactFormats = new Map<CurrencyCode, Intl.NumberFormat>()

/** "R$ 23 mil", "US$ 1,5 mi": short enough for an axis, still with its currency. */
function compactMoney(value: number, currency: CurrencyCode): string {
  let format = compactFormats.get(currency)
  if (!format) {
    format = new Intl.NumberFormat('pt-BR', {
      style: 'currency',
      currency,
      notation: 'compact',
      maximumFractionDigits: 1,
    })
    compactFormats.set(currency, format)
  }
  return format.format(value)
}

const dayMonthFormat = new Intl.DateTimeFormat('pt-BR', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
})
const monthYearFormat = new Intl.DateTimeFormat('pt-BR', {
  month: 'short',
  year: '2-digit',
  timeZone: 'UTC',
})

function joinParts(parts: Intl.DateTimeFormatPart[], keys: string[]): string {
  return keys
    .map((key) => parts.find((part) => part.type === key)?.value.replace('.', '') ?? '')
    .join(' ')
}

/** "9 dez" on short horizons, "dez 26" once the axis spans most of a year. */
function dateTickLabel(t: number, longSpan: boolean): string {
  const date = new Date(t)
  return longSpan
    ? joinParts(monthYearFormat.formatToParts(date), ['month', 'year'])
    : joinParts(dayMonthFormat.formatToParts(date), ['day', 'month'])
}

interface TickProps {
  x?: number | string
  y?: number | string
  index?: number
  visibleTicksCount?: number
  payload?: { value?: unknown }
  longSpan: boolean
}

/** The first label sits inside the plot, the last one too: neither is cut off. */
function DateTick({ x = 0, y = 0, index = 0, visibleTicksCount = 1, payload, longSpan }: TickProps) {
  const anchor = index === 0 ? 'start' : index === visibleTicksCount - 1 ? 'end' : 'middle'
  return (
    <text x={x} y={y} dy={16} textAnchor={anchor} className="balance-tick">
      {payload ? dateTickLabel(Number(payload.value), longSpan) : ''}
    </text>
  )
}

interface MarkerProps {
  cx?: number
  cy?: number
  label: string
  anchor: 'start' | 'middle' | 'end'
  /** Above or below the dot. */
  side: 'above' | 'below'
  tone: 'balance' | 'low'
}

/** A dot with its value written next to it: the chart names what matters. */
function Marker({ cx = 0, cy = 0, label, anchor, side, tone }: MarkerProps) {
  return (
    <g>
      <circle cx={cx} cy={cy} r={5} className={`balance-dot balance-dot-${tone}`} />
      <text
        x={cx}
        y={cy}
        dy={side === 'above' ? -14 : 24}
        textAnchor={anchor}
        className="balance-marker-label"
      >
        {label}
      </text>
    </g>
  )
}

function anchorFor(fraction: number): 'start' | 'middle' | 'end' {
  return fraction > 0.7 ? 'end' : fraction < 0.3 ? 'start' : 'middle'
}

function PointTooltip({
  active,
  point,
  currency,
}: {
  active?: boolean
  point?: ChartPoint
  currency: CurrencyCode
}) {
  if (!active || !point) return null
  const title =
    point.kind === 'open'
      ? 'Início do horizonte'
      : point.kind === 'close'
        ? 'Fim do horizonte'
        : point.description
  return (
    <div className="balance-tooltip">
      <p className="balance-tooltip-date">{formatDate(point.date)}</p>
      <p className="balance-tooltip-title">{title}</p>
      {point.amount !== undefined && (
        <p className="balance-tooltip-amount">
          <Money value={point.amount} currency={currency} signed />
        </p>
      )}
      <p className="balance-tooltip-balance">
        Saldo: <Money value={point.balance} currency={currency} />
      </p>
    </div>
  )
}

/**
 * Projected balance line over the horizon, for one currency.
 *
 * <p>Points come straight from the backend's per-event running balance — the
 * chart adds no financial math. One axis carries one denomination: events of
 * another currency belong to another chart, because plotting them together
 * would make the taller line look like the larger sum.
 *
 * <p>The horizontal axis is real time, so a long gap between two events looks
 * like one. The end value and the lowest point are written on the chart; the
 * rest is in the tooltip and in the monthly table below.
 */
export default function BalanceChart({ summary, events, from, to }: BalanceChartProps) {
  const currency = summary.currency

  const model = useMemo(() => {
    const mine = events.filter((event) => event.currency === currency)
    const points: ChartPoint[] = [
      { t: toTime(from), date: from, balance: summary.openingBalance, kind: 'open' },
    ]
    for (const event of mine) {
      if (event.balanceAfter !== null) {
        points.push({
          t: toTime(event.date),
          date: event.date,
          balance: event.balanceAfter,
          kind: 'event',
          description: event.description,
          amount: event.amount,
        })
      }
    }
    points.push({ t: toTime(to), date: to, balance: summary.closingBalance, kind: 'close' })

    const t0 = toTime(from)
    const t1 = toTime(to)
    const values = points.map((point) => point.balance)
    const low = Math.min(...values)
    const high = Math.max(...values)
    const span = high - low || Math.abs(high) * 0.2 || 1
    const yTicks = niceTicks(low - span * 0.18, high + span * 0.12)
    const xTicks = [
      ...new Set(
        [0, 1, 2, 3, 4].map((i) => t0 + Math.round(((t1 - t0) * i) / 4 / DAY_MS) * DAY_MS),
      ),
    ]
    return {
      mine,
      points,
      t0,
      t1,
      yTicks,
      xTicks,
      longSpan: (t1 - t0) / DAY_MS > 200,
    }
  }, [events, currency, from, to, summary.openingBalance, summary.closingBalance])

  if (model.points.length <= 2 && model.mine.length === 0) {
    return (
      <p className="balance-empty">
        Sem eventos projetados no horizonte — o saldo permanece em{' '}
        {formatMoney(summary.openingBalance, currency)}.
      </p>
    )
  }

  const { points, t0, t1, yTicks, xTicks, longSpan } = model
  const domain: [number, number] = [yTicks[0], yTicks[yTicks.length - 1]]
  const hasNegative = summary.lowestBalance < 0
  const crossesZero = domain[0] < 0 && domain[1] > 0

  const lowestT = toTime(summary.lowestBalanceDate)
  const lowestIsEnd = lowestT === t1 && summary.lowestBalance === summary.closingBalance
  const range = t1 - t0 || 1

  const markers: ReactElement[] = []
  markers.push(
    <ReferenceDot
      key="close"
      x={t1}
      y={summary.closingBalance}
      r={5}
      ifOverflow="visible"
      shape={(props: { cx?: number; cy?: number }) => (
        <Marker
          cx={props.cx}
          cy={props.cy}
          label={formatMoney(summary.closingBalance, currency)}
          anchor="end"
          side="above"
          tone="balance"
        />
      )}
    />,
  )
  if (!lowestIsEnd) {
    markers.push(
      <ReferenceDot
        key="low"
        x={lowestT}
        y={summary.lowestBalance}
        r={5}
        ifOverflow="visible"
        shape={(props: { cx?: number; cy?: number }) => (
          <Marker
            cx={props.cx}
            cy={props.cy}
            label={`Menor ${formatMoney(summary.lowestBalance, currency)}`}
            anchor={anchorFor((lowestT - t0) / range)}
            side="below"
            tone="low"
          />
        )}
      />,
    )
  }

  return (
    <div
      className="balance-chart"
      role="img"
      aria-label={`Saldo projetado em ${currency}: de ${formatMoney(
        summary.openingBalance,
        currency,
      )} em ${formatDate(from)} até ${formatMoney(
        summary.closingBalance,
        currency,
      )} em ${formatDate(to)}; menor saldo ${formatMoney(
        summary.lowestBalance,
        currency,
      )}. Os valores estão detalhados no resumo mensal e na lista de eventos.`}
    >
      {/* The key restarts the draw-in when the horizon changes. */}
      <div className="balance-plot" key={`${from}|${to}`}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={points} margin={{ top: 28, right: 8, bottom: 4, left: 0 }}>
            <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
            <XAxis
              dataKey="t"
              type="number"
              scale="time"
              domain={[t0, t1]}
              ticks={xTicks}
              // The five ticks are chosen above; none is thinned out.
              interval={0}
              axisLine={{ stroke: 'var(--border-strong)' }}
              tickLine={false}
              tick={(props: Omit<TickProps, 'longSpan'>) => (
                <DateTick {...props} longSpan={longSpan} />
              )}
            />
            <YAxis
              type="number"
              domain={domain}
              ticks={yTicks}
              axisLine={false}
              tickLine={false}
              width="auto"
              tickMargin={8}
              tickFormatter={(value: number) => compactMoney(value, currency)}
            />
            <Tooltip
              cursor={{ stroke: 'var(--border-strong)' }}
              isAnimationActive={false}
              content={(props) => (
                <PointTooltip
                  active={props.active}
                  point={props.payload?.[0]?.payload as ChartPoint | undefined}
                  currency={currency}
                />
              )}
            />
            {hasNegative && crossesZero && (
              <ReferenceLine
                y={0}
                stroke="var(--negative)"
                strokeDasharray="4 4"
                label={{ value: 'Saldo zero', position: 'insideTopLeft', className: 'balance-zero-label' }}
              />
            )}
            <Area
              type="stepAfter"
              dataKey="balance"
              stroke="var(--chart-income)"
              strokeWidth={2.5}
              strokeLinejoin="round"
              fill="var(--chart-income)"
              fillOpacity={0.12}
              baseValue={domain[0]}
              activeDot={{ r: 5, fill: 'var(--chart-income)', stroke: 'var(--bg-page)', strokeWidth: 2 }}
              isAnimationActive={false}
            />
            {markers}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}
