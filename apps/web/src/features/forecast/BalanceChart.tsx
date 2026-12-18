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
  usePlotArea,
  useXAxisScale,
  useYAxisScale,
} from 'recharts'
import Money from '../../components/Money'
import { formatDate } from '../../lib/format'
import { formatMoney } from '../../lib/money'
import {
  balanceAxisTicks,
  compactMoney,
  crossingStepX,
  dateTickLabel,
  endLabelAnchor,
  endLabelSide,
  estimateLabelWidth,
  lowestMergesWithEnd,
  toTime,
  zeroLabelPosition,
  type EndLabelAnchor,
  type StepEdge,
} from './chartScale'
import PointTooltip, { type ChartPoint } from './PointTooltip'
import type { ForecastCurrencySummary, ForecastEvent } from './types'

interface BalanceChartProps {
  summary: ForecastCurrencySummary
  /** Every event of the forecast; only this currency's are plotted. */
  events: ForecastEvent[]
  from: string
  to: string
}

const DAY_MS = 86_400_000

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
  /** Horizontal shift of the label from the dot, in pixels. */
  dx?: number
  /** Above or below the dot. */
  side: 'above' | 'below'
  tone: 'balance' | 'low'
}

/** A dot with its value written next to it: the chart names what matters. */
function Marker({ cx = 0, cy = 0, label, anchor, dx = 0, side, tone }: MarkerProps) {
  return (
    <g>
      <circle cx={cx} cy={cy} r={5} className={`balance-dot balance-dot-${tone}`} />
      <text
        x={cx}
        y={cy}
        dx={dx}
        dy={side === 'above' ? -14 : 24}
        textAnchor={anchor}
        className="balance-marker-label"
      >
        {label}
      </text>
    </g>
  )
}

/** Room the chart leaves to the right of the plot (the AreaChart's right margin). */
const CHART_MARGIN_RIGHT = 8

interface EndMarkerProps {
  cx?: number
  cy?: number
  label: string
  side: 'above' | 'below'
  /** The plotted points, in line order. */
  points: ChartPoint[]
}

/**
 * The end dot and its value. On a narrow plot the step before the end can fall
 * inside the label's span; the label then moves clear of it. Pixel positions come
 * from the chart's own scales, so this stays layout: no value is computed.
 */
function EndMarker({ cx = 0, cy = 0, label, side, points }: EndMarkerProps) {
  const xScale = useXAxisScale()
  const yScale = useYAxisScale()
  const plot = usePlotArea()

  let placement: EndLabelAnchor = { anchor: 'end', dx: 0 }
  if (xScale && yScale && plot) {
    const edges: StepEdge[] = []
    for (let i = 1; i < points.length; i++) {
      const x = xScale(points[i].t)
      const yFrom = yScale(points[i - 1].balance)
      const yTo = yScale(points[i].balance)
      if (x !== undefined && yFrom !== undefined && yTo !== undefined) {
        edges.push({ x, yFrom, yTo })
      }
    }
    placement = endLabelAnchor({
      endX: cx,
      previousStepX: crossingStepX(edges, cx, cy, side),
      plotWidth: plot.width,
      labelWidth: estimateLabelWidth(label),
      rightRoom: CHART_MARGIN_RIGHT,
    })
  }

  return (
    <Marker
      cx={cx}
      cy={cy}
      label={label}
      anchor={placement.anchor}
      dx={placement.dx}
      side={side}
      tone="balance"
    />
  )
}

function anchorFor(fraction: number): 'start' | 'middle' | 'end' {
  return fraction > 0.7 ? 'end' : fraction < 0.3 ? 'start' : 'middle'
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
      // An event whose date cannot be placed on the time axis is left off the line.
      if (event.balanceAfter !== null && Number.isFinite(toTime(event.date))) {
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
    const timeAxisOk = Number.isFinite(t0) && Number.isFinite(t1)
    const yTicks = balanceAxisTicks(
      points.map((point) => point.balance),
      summary.lowestBalance,
    )
    const xTicks = timeAxisOk
      ? [
          ...new Set(
            [0, 1, 2, 3, 4].map((i) => t0 + Math.round(((t1 - t0) * i) / 4 / DAY_MS) * DAY_MS),
          ),
        ]
      : []
    return {
      mine,
      points,
      t0,
      t1,
      timeAxisOk,
      yTicks,
      xTicks,
      longSpan: (t1 - t0) / DAY_MS > 200,
    }
  }, [
    events,
    currency,
    from,
    to,
    summary.openingBalance,
    summary.closingBalance,
    summary.lowestBalance,
  ])

  // Without a usable horizon there is no time axis to draw on: say what is known.
  if (!model.timeAxisOk || (model.points.length <= 2 && model.mine.length === 0)) {
    return (
      <p className="balance-empty">
        Sem eventos projetados no horizonte — o saldo permanece em{' '}
        <Money value={summary.openingBalance} currency={currency} />.
      </p>
    )
  }

  const { points, t0, t1, yTicks, xTicks, longSpan } = model
  const domain: [number, number] = [yTicks[0], yTicks[yTicks.length - 1]]
  const hasNegative = summary.lowestBalance < 0
  const crossesZero = domain[0] < 0 && domain[1] > 0

  const lowestT = toTime(summary.lowestBalanceDate)
  const lowestIsEnd = lowestMergesWithEnd({
    lowestT,
    t0,
    t1,
    lowestBalance: summary.lowestBalance,
    closingBalance: summary.closingBalance,
  })
  const range = t1 - t0 || 1

  const endSide = endLabelSide(points.map((point) => point.balance))

  const markers: ReactElement[] = []
  markers.push(
    <ReferenceDot
      key="close"
      x={t1}
      y={summary.closingBalance}
      r={5}
      ifOverflow="visible"
      shape={(props: { cx?: number; cy?: number }) => (
        <EndMarker
          cx={props.cx}
          cy={props.cy}
          label={formatMoney(summary.closingBalance, currency)}
          side={endSide}
          points={points}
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
                label={{
                  value: 'Saldo zero',
                  position: zeroLabelPosition(summary.openingBalance, summary.closingBalance),
                  className: 'balance-zero-label',
                }}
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
