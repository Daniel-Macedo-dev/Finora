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
  END_LABEL_PAD_PX,
  balanceAxisTicks,
  compactMoney,
  compactSigned,
  dateTickLabel,
  dotRect,
  endLabelSide,
  estimateLabelWidth,
  labelRect,
  lowestMergesWithEnd,
  pickLargestEvents,
  placeEndLabel,
  placeEventLabel,
  placeLowestLabel,
  stepSegments,
  toTime,
  zeroLabelPosition,
  zeroLabelRect,
  type EndLabelPlacement,
  type LabelAnchor,
  type LabelRect,
  type PixelPoint,
  type Segment,
  type ZeroLabelPosition,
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
  /** Horizontal shift of the label from `labelX`, in pixels. */
  dx?: number
  /** Where the label's own x starts; the dot's x unless the label is padded away from it. */
  labelX?: number
  /** Above or below the dot. */
  side: 'above' | 'below'
  tone: 'balance' | 'low'
}

/** A dot with its value written next to it: the chart names what matters. */
function Marker({ cx = 0, cy = 0, label, anchor, dx = 0, labelX, side, tone }: MarkerProps) {
  return (
    <g>
      <circle cx={cx} cy={cy} r={5} className={`balance-dot balance-dot-${tone}`} />
      <text
        x={labelX ?? cx}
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

interface StepGeometry {
  /** Every horizontal run and vertical step of the plotted line, in pixels. */
  segments: Segment[]
  /** Left edge and width of the plot area, in pixels. */
  plotLeft: number
  plotWidth: number
  /** Top edge and height of the plot area, in pixels. */
  plotTop: number
  plotHeight: number
  /** A (time, balance) pair in pixels; undefined when the scales cannot place it. */
  pixel: (t: number, balance: number) => PixelPoint | undefined
}

/**
 * The plotted line in pixels, from the chart's own scales. It is undefined until
 * the chart has them (no layout yet), and labels then keep their default place.
 * Layout only: no value is computed.
 */
function useStepGeometry(points: ChartPoint[]): StepGeometry | undefined {
  const xScale = useXAxisScale()
  const yScale = useYAxisScale()
  const plot = usePlotArea()
  if (!xScale || !yScale || !plot) return undefined

  const pixels: PixelPoint[] = []
  for (const point of points) {
    const x = xScale(point.t)
    const y = yScale(point.balance)
    if (x !== undefined && y !== undefined) pixels.push({ x, y })
  }
  return {
    segments: stepSegments(pixels),
    plotLeft: plot.x,
    plotWidth: plot.width,
    plotTop: plot.y,
    plotHeight: plot.height,
    pixel: (t, balance) => {
      const x = xScale(t)
      const y = yScale(balance)
      return x !== undefined && y !== undefined ? { x, y } : undefined
    },
  }
}

/**
 * How far the text is drawn short of the end dot's x. The placement is judged
 * against the dot itself (its steps and bounds are the dot's); only a label that
 * ends at the dot keeps off the plot edge by this padding. A label moved beside a
 * step keeps its own gap to that step.
 */
function endLabelPad(placement: EndLabelPlacement): number {
  return placement.anchor === 'end' && placement.dx === 0 ? END_LABEL_PAD_PX : 0
}

/** Where the end label goes for an end dot at (cx, cy); the padding is applied when it is drawn. */
function endPlacementAt(
  geometry: StepGeometry,
  dot: PixelPoint,
  label: string,
  side: 'above' | 'below',
): EndLabelPlacement {
  return placeEndLabel({
    endX: dot.x,
    endY: dot.y,
    side,
    labelWidth: estimateLabelWidth(label),
    plotWidth: geometry.plotWidth,
    rightRoom: CHART_MARGIN_RIGHT,
    segments: geometry.segments,
  })
}

/** The end dot and what is written beside it. */
interface EndInfo {
  t: number
  balance: number
  label: string
  side: 'above' | 'below'
}

/** The end dot and its label as rectangles: the places no other label may take. */
function endObstacles(geometry: StepGeometry, end: EndInfo): LabelRect[] {
  const dot = geometry.pixel(end.t, end.balance)
  if (!dot) return []
  const placement = endPlacementAt(geometry, dot, end.label, end.side)
  return [
    dotRect(dot),
    labelRect(
      { x: dot.x - endLabelPad(placement), y: dot.y },
      placement.side,
      placement.anchor,
      placement.dx,
      estimateLabelWidth(end.label),
    ),
  ]
}

/** Where the "Menor" label goes for the lowest dot, clear of the end label. */
function lowPlacementAt(
  geometry: StepGeometry,
  dot: PixelPoint,
  label: string,
  fraction: number,
  obstacles: LabelRect[] = [],
): { side: 'above' | 'below'; anchor: LabelAnchor } {
  return placeLowestLabel({
    dotX: dot.x,
    dotY: dot.y,
    preferred: anchorFor(fraction),
    labelWidth: estimateLabelWidth(label),
    minX: geometry.plotLeft,
    maxX: geometry.plotLeft + geometry.plotWidth + CHART_MARGIN_RIGHT,
    segments: geometry.segments,
    obstacles,
  })
}

interface EndMarkerProps {
  cx?: number
  cy?: number
  label: string
  side: 'above' | 'below'
  /** The plotted points, in line order. */
  points: ChartPoint[]
}

/**
 * The end dot and its value. The label goes where no piece of the line crosses it:
 * at the dot, beside the step before it, or on the other side of the dot.
 */
function EndMarker({ cx = 0, cy = 0, label, side, points }: EndMarkerProps) {
  const geometry = useStepGeometry(points)

  const placement: EndLabelPlacement = geometry
    ? endPlacementAt(geometry, { x: cx, y: cy }, label, side)
    : { side, anchor: 'end', dx: 0 }

  return (
    <Marker
      cx={cx}
      cy={cy}
      label={label}
      anchor={placement.anchor}
      dx={placement.dx}
      labelX={cx - endLabelPad(placement)}
      side={placement.side}
      tone="balance"
    />
  )
}

function anchorFor(fraction: number): LabelAnchor {
  return fraction > 0.7 ? 'end' : fraction < 0.3 ? 'start' : 'middle'
}

interface LowMarkerProps {
  cx?: number
  cy?: number
  label: string
  /** Where the lowest point lies in the horizon, 0 to 1. */
  fraction: number
  points: ChartPoint[]
  /** The end marker, whose label this one must not cover. */
  end: EndInfo
}

/**
 * The "Menor" dot: its label sits below it unless the line crosses that place or
 * the end label is there.
 */
function LowMarker({ cx = 0, cy = 0, label, fraction, points, end }: LowMarkerProps) {
  const geometry = useStepGeometry(points)
  const preferred = anchorFor(fraction)

  const placement: { side: 'above' | 'below'; anchor: LabelAnchor } = geometry
    ? lowPlacementAt(geometry, { x: cx, y: cy }, label, fraction, endObstacles(geometry, end))
    : { side: 'below', anchor: preferred }

  return (
    <Marker
      cx={cx}
      cy={cy}
      label={label}
      anchor={placement.anchor}
      side={placement.side}
      tone="low"
    />
  )
}

/** How many of the largest events get a marker on the line. */
const MAX_EVENT_MARKS = 2

interface EventMark {
  key: string
  t: number
  balance: number
  /** What is written on the chart: the signed compact amount only, short enough to find room. */
  label: string
  /** The event's name and amount in full: the hover text of the marker. */
  title: string
}

interface EventMarkersProps {
  marks: EventMark[]
  points: ChartPoint[]
  /** The end dot and its label, which the event labels must keep clear of. */
  closing: EndInfo
  /** The "Menor" dot and its label; null when it is the end dot. */
  low: { t: number; balance: number; label: string; fraction: number } | null
  /** Where Recharts writes "Saldo zero"; null when there is no zero line. */
  zero: ZeroLabelPosition | null
  t0: number
}

/** A small dot on the line with the signed amount of one large event; its name is the hover text. */
function EventMarker({
  dot,
  label,
  title,
  side,
  anchor,
}: {
  dot: PixelPoint
  label: string
  title: string
  side: 'above' | 'below'
  anchor: LabelAnchor
}) {
  return (
    <g className="balance-event">
      <title>{title}</title>
      <circle cx={dot.x} cy={dot.y} r={3.5} className="balance-dot balance-dot-event" />
      <text
        x={dot.x}
        y={dot.y}
        dy={side === 'above' ? -14 : 24}
        textAnchor={anchor}
        className="balance-event-label"
      >
        {label}
      </text>
    </g>
  )
}

/**
 * Markers for the largest events the API sent. They are placed after the end and
 * "Menor" labels (whose places are worked out again here from the same geometry),
 * so a label never lands on another label, a dot, the zero label or the line. A
 * marker that finds no clear place is left out; the tooltip and the list still
 * have the event. Layout only: every value comes from the API.
 */
function EventMarkers({ marks, points, closing, low, zero, t0 }: EventMarkersProps) {
  const geometry = useStepGeometry(points)
  if (!geometry || marks.length === 0) return null

  const bounds: LabelRect = {
    left: geometry.plotLeft,
    right: geometry.plotLeft + geometry.plotWidth + CHART_MARGIN_RIGHT,
    top: geometry.plotTop - 20,
    bottom: geometry.plotTop + geometry.plotHeight,
  }

  const obstacles: LabelRect[] = endObstacles(geometry, closing)
  const lowDot = low ? geometry.pixel(low.t, low.balance) : undefined
  if (low && lowDot) {
    const placement = lowPlacementAt(
      geometry,
      lowDot,
      low.label,
      low.fraction,
      endObstacles(geometry, closing),
    )
    obstacles.push(
      dotRect(lowDot),
      labelRect(lowDot, placement.side, placement.anchor, 0, estimateLabelWidth(low.label)),
    )
  }
  const zeroY = zero ? geometry.pixel(t0, 0)?.y : undefined
  if (zero && zeroY !== undefined) {
    obstacles.push(
      zeroLabelRect(
        zero,
        zeroY,
        geometry.plotLeft,
        geometry.plotWidth,
        estimateLabelWidth('Saldo zero'),
      ),
    )
  }

  const placed = marks.flatMap((mark) => {
    const dot = geometry.pixel(mark.t, mark.balance)
    return dot ? [{ mark, dot }] : []
  })
  for (const { dot } of placed) obstacles.push(dotRect(dot, 3.5))

  const drawn: ReactElement[] = []
  for (const { mark, dot } of placed) {
    const width = estimateLabelWidth(mark.label)
    const placement = placeEventLabel({
      dot,
      labelWidth: width,
      preferred: anchorFor((dot.x - geometry.plotLeft) / (geometry.plotWidth || 1)),
      bounds,
      segments: geometry.segments,
      obstacles,
    })
    if (!placement) continue
    obstacles.push(labelRect(dot, placement.side, placement.anchor, 0, width))
    drawn.push(
      <EventMarker
        key={mark.key}
        dot={dot}
        label={mark.label}
        title={mark.title}
        side={placement.side}
        anchor={placement.anchor}
      />,
    )
  }
  return <g className="balance-events">{drawn}</g>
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
  const endLabel = formatMoney(summary.closingBalance, currency)
  const lowLabel = lowestIsEnd
    ? ''
    : `Menor ${formatMoney(summary.lowestBalance, currency)} · ${dateTickLabel(lowestT, false)}`

  // The largest events the API returned for this currency, minus any that sit on
  // the end or the lowest dot (those already have a marker).
  const eventMarks: EventMark[] = pickLargestEvents(
    model.mine.filter(
      (event) => event.balanceAfter !== null && Number.isFinite(toTime(event.date)),
    ),
    MAX_EVENT_MARKS,
  )
    .filter((event) => {
      const t = toTime(event.date)
      const onEnd = t === t1 && event.balanceAfter === summary.closingBalance
      const onLowest = !lowestIsEnd && t === lowestT && event.balanceAfter === summary.lowestBalance
      return !onEnd && !onLowest
    })
    .map((event) => ({
      key: `${event.date}|${event.description}`,
      t: toTime(event.date),
      balance: event.balanceAfter as number,
      label: compactSigned(event.amount, currency),
      title: `${event.description} ${compactSigned(event.amount, currency)}`,
    }))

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
          label={endLabel}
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
          <LowMarker
            cx={props.cx}
            cy={props.cy}
            label={lowLabel}
            fraction={(lowestT - t0) / range}
            points={points}
            end={{ t: t1, balance: summary.closingBalance, label: endLabel, side: endSide }}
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
            <EventMarkers
              marks={eventMarks}
              points={points}
              closing={{
                t: t1,
                balance: summary.closingBalance,
                label: endLabel,
                side: endSide,
              }}
              low={
                lowestIsEnd
                  ? null
                  : {
                      t: lowestT,
                      balance: summary.lowestBalance,
                      label: lowLabel,
                      fraction: (lowestT - t0) / range,
                    }
              }
              zero={
                hasNegative && crossesZero
                  ? zeroLabelPosition(summary.openingBalance, summary.closingBalance)
                  : null
              }
              t0={t0}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}
