import { useEffect, useId, useMemo, useState, type ReactElement } from 'react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  DefaultZIndexes,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  ZIndexLayer,
  usePlotArea,
  useXAxisScale,
  useYAxisScale,
} from 'recharts'
import Money from '../../components/Money'
import { formatDate } from '../../lib/format'
import { formatMoney } from '../../lib/money'
import {
  END_LABEL_PAD_PX,
  balanceAxisDomain,
  balanceAxisTicks,
  compactMoney,
  compactSigned,
  dateTickLabel,
  dotRect,
  endLabelPad,
  endLabelSide,
  endTextRect,
  endsAtLowest,
  estimateLabelWidth,
  fitDateTicks,
  labelBaseline,
  labelRect,
  labelRectsOverlap,
  layoutMarkerLabels,
  pickLargestEvents,
  placeEventLabel,
  placeZeroLabel,
  stepSegments,
  toTime,
  zeroLabelPlaces,
  zeroLabelPosition,
  zeroLabelRect,
  type EndLabelPlacement,
  type LabelAnchor,
  type LabelRect,
  type MarkerLayout,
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
  /** Called with the date of the point clicked, or chosen with the arrow keys and Enter. */
  onPickDate?: (date: string) => void
}

const DAY_MS = 86_400_000

/**
 * A plot shorter than this (at the default text size) has no room for values
 * written on the line: the end and lowest points keep their dots, the figures are
 * in the sentence above the chart, and no event is marked. A label under the last
 * point would otherwise land on the date axis. The page's plot is taller than
 * this at every window size; the rule is the floor for a squeezed one.
 */
const SHORT_PLOT_PX = 100

interface TickProps {
  x?: number | string
  y?: number | string
  index?: number
  visibleTicksCount?: number
  payload?: { value?: unknown }
  longSpan: boolean
  /** Root text size over the default; above 1 the labels that do not fit are left out. */
  textScale: number
  /** Every tick of the axis, and the horizon they lie in. */
  ticks: number[]
  t0: number
  t1: number
}

/** How much larger than the 16px default the page's text is; 1 for the default or smaller. */
function readTextScale(): number {
  const size = parseFloat(getComputedStyle(document.documentElement).fontSize)
  return size > 16 ? size / 16 : 1
}

/** The text scale, read again when `node` resizes: its height is in rem, so it follows the text. */
function useTextScale(node: Element | null): number {
  const [scale, setScale] = useState(readTextScale)
  useEffect(() => {
    if (!node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setScale(readTextScale()))
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])
  return scale
}

/** The first label sits inside the plot, the last one too: neither is cut off. */
function DateTick(props: TickProps) {
  const { x = 0, y = 0, index = 0, visibleTicksCount = 1, payload, longSpan, textScale } = props
  const plot = usePlotArea()
  let textX = x
  let anchor: LabelAnchor =
    index === 0 ? 'start' : index === visibleTicksCount - 1 ? 'end' : 'middle'
  if (textScale > 1 && plot) {
    const { ticks, t0, t1 } = props
    const fitted = fitDateTicks(
      ticks.map((t) => plot.x + ((t - t0) / (t1 - t0 || 1)) * plot.width),
      ticks.map((t) => estimateLabelWidth(dateTickLabel(t, longSpan), textScale)),
      0,
    ).find((tick) => tick.index === index)
    if (!fitted) return <g />
    textX = fitted.x
    anchor = fitted.anchor
  }
  return (
    // Large text also sits lower, clear of the lowest value of the other axis.
    <text x={textX} y={y} dy={20 * textScale - 4} textAnchor={anchor} className="balance-tick">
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
  /** The value of the dot is below zero. */
  negative?: boolean
  textScale?: number
}

/** A dot with its value written next to it: the chart names what matters. */
function Marker({
  cx = 0,
  cy = 0,
  label,
  anchor,
  dx = 0,
  labelX,
  side,
  tone,
  negative,
  textScale,
}: MarkerProps) {
  const sign = negative ? ' is-negative' : ''
  return (
    <g>
      <circle
        cx={cx}
        cy={cy}
        r={tone === 'low' ? 6 : 5}
        className={`balance-dot balance-dot-${tone}${sign}`}
      />
      {label && (
        <text
          x={labelX ?? cx}
          y={cy}
          dx={dx}
          dy={labelBaseline(side, textScale)}
          textAnchor={anchor}
          className={`balance-marker-label${sign}`}
        >
          {label}
        </text>
      )}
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

/** What places "Saldo zero": the position asked for and where the zero line is. */
interface ZeroInfo {
  preferred: ZeroLabelPosition
  /** The start of the time axis, to find the zero line. */
  t0: number
}

/** The "Menor" dot and its label. */
interface LowInfo {
  t: number
  balance: number
  label: string
  /** Where the lowest point lies in the horizon, 0 to 1. */
  fraction: number
}

/** The end dot and what is written beside it. */
interface EndInfo {
  t: number
  balance: number
  label: string
  side: 'above' | 'below'
  /** The label is "Menor": the line ends at the lowest balance, on the last day. */
  isLowest: boolean
  /** The "Menor" dot, when it is not the end dot. */
  low: LowInfo | null
}

/** The places of "Menor", "Saldo zero" and the end label: every marker reads the same ones. */
function layoutAt(geometry: StepGeometry, end: EndInfo, zero: ZeroInfo | null): MarkerLayout {
  const { plotLeft, plotWidth, plotTop, plotHeight, segments } = geometry
  const short = plotHeight < SHORT_PLOT_PX
  const endDot = geometry.pixel(end.t, end.balance)
  const lowDot = end.low ? geometry.pixel(end.low.t, end.low.balance) : undefined
  const zeroY = zero ? geometry.pixel(zero.t0, 0)?.y : undefined
  return layoutMarkerLabels({
    plotLeft,
    plotWidth,
    maxY: plotTop + plotHeight,
    rightRoom: CHART_MARGIN_RIGHT,
    segments,
    end: endDot
      ? {
          dot: endDot,
          radius: end.isLowest ? 6 : 5,
          labelWidth: short ? 0 : estimateLabelWidth(end.label),
          side: end.side,
          isLowest: end.isLowest,
        }
      : null,
    low:
      end.low && lowDot
        ? {
            dot: lowDot,
            radius: 6,
            labelWidth: short ? 0 : estimateLabelWidth(end.low.label),
            preferred: anchorFor(end.low.fraction),
          }
        : null,
    zero:
      zero && zeroY !== undefined
        ? { preferred: zero.preferred, zeroY, width: estimateLabelWidth('Saldo zero') }
        : null,
  })
}

/** The "Saldo zero" text in the room it was given, painted over the area and the line. */
function ZeroText({
  position,
  rect,
  textScale = 1,
}: {
  position: ZeroLabelPosition
  rect: LabelRect
  textScale?: number
}) {
  const atRight = position.endsWith('Right')
  return (
    <ZIndexLayer zIndex={DefaultZIndexes.label}>
      <text
        x={atRight ? rect.right : rect.left}
        y={
          position.startsWith('insideBottom')
            ? rect.bottom - 5 * textScale
            : rect.top + 15 * textScale
        }
        textAnchor={atRight ? 'end' : 'start'}
        className="balance-zero-label"
      >
        Saldo zero
      </text>
    </ZIndexLayer>
  )
}

function ZeroLabel({ points, end, zero }: { points: ChartPoint[]; end: EndInfo; zero: ZeroInfo }) {
  const geometry = useStepGeometry(points)
  const zeroY = geometry?.pixel(zero.t0, 0)?.y
  if (!geometry || zeroY === undefined) return null
  const position = layoutAt(geometry, end, zero).zero
  if (!position) return null
  const { plotLeft, plotWidth } = geometry
  const width = estimateLabelWidth('Saldo zero')
  return <ZeroText position={position} rect={zeroLabelRect(position, zeroY, plotLeft, plotWidth, width)} />
}

interface EndMarkerProps {
  cx?: number
  cy?: number
  end: EndInfo
  zero: ZeroInfo | null
  negative: boolean
  /** The plotted points, in line order. */
  points: ChartPoint[]
}

/**
 * The end dot and its value. The label stays beside the dot, where no piece of
 * the line crosses it and over the date axis: at the dot, beside a near step, or
 * on the other side of it. With no such place it is not written.
 */
function EndMarker({ cx = 0, cy = 0, end, zero, negative, points }: EndMarkerProps) {
  const geometry = useStepGeometry(points)

  const placed = geometry && layoutAt(geometry, end, zero).end
  const placement: EndLabelPlacement = placed ?? { side: end.side, anchor: 'end', dx: 0 }

  return (
    <Marker
      cx={cx}
      cy={cy}
      label={geometry && !placed ? '' : end.label}
      anchor={placement.anchor}
      dx={placement.dx}
      labelX={cx - endLabelPad(placement)}
      side={placement.side}
      tone={end.isLowest ? 'low' : 'balance'}
      negative={negative}
    />
  )
}

function anchorFor(fraction: number): LabelAnchor {
  return fraction > 0.7 ? 'end' : fraction < 0.3 ? 'start' : 'middle'
}

interface LowMarkerProps {
  cx?: number
  cy?: number
  low: LowInfo
  points: ChartPoint[]
  end: EndInfo
  zero: ZeroInfo | null
  negative: boolean
}

/**
 * The "Menor" dot: its label sits below it unless the line crosses that place. It
 * is placed before "Saldo zero" and the closing value, which keep off it.
 */
function LowMarker({ cx = 0, cy = 0, low, points, end, zero, negative }: LowMarkerProps) {
  const geometry = useStepGeometry(points)

  const placed = geometry && layoutAt(geometry, end, zero).low
  const placement = placed ?? { side: 'below' as const, anchor: anchorFor(low.fraction), dx: 0 }

  return (
    <Marker
      cx={cx}
      cy={cy}
      label={geometry && !placed ? '' : low.label}
      anchor={placement.anchor}
      dx={placement.dx}
      side={placement.side}
      tone="low"
      negative={negative}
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
  /** The end dot and the "Menor" one, whose labels the event labels keep clear of. */
  closing: EndInfo
  /** Null when there is no zero line. */
  zero: ZeroInfo | null
}

/** A small dot on the line with the signed amount of one large event; its name is the hover text. */
function EventMarker({
  dot,
  label,
  title,
  side,
  anchor,
  textScale,
}: {
  dot: PixelPoint
  label: string
  title: string
  side: 'above' | 'below'
  anchor: LabelAnchor
  textScale?: number
}) {
  return (
    <g className="balance-event">
      <title>{title}</title>
      <circle cx={dot.x} cy={dot.y} r={3.5} className="balance-dot balance-dot-event" />
      <text
        x={dot.x}
        y={dot.y}
        dy={labelBaseline(side, textScale)}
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
 * "Menor" labels (read from the same layout), so a label never lands on another
 * label, a dot, the zero label or the line. A marker that finds no clear place is
 * left out; the tooltip and the list still have the event. Layout only: every
 * value comes from the API.
 */
function EventMarkers({ marks, points, closing, zero }: EventMarkersProps) {
  const geometry = useStepGeometry(points)
  if (!geometry || marks.length === 0 || geometry.plotHeight < SHORT_PLOT_PX) return null

  const bounds: LabelRect = {
    left: geometry.plotLeft,
    right: geometry.plotLeft + geometry.plotWidth + CHART_MARGIN_RIGHT,
    top: geometry.plotTop - 20,
    bottom: geometry.plotTop + geometry.plotHeight,
  }

  const layout = layoutAt(geometry, closing, zero)
  const obstacles: LabelRect[] = []
  const endDot = geometry.pixel(closing.t, closing.balance)
  if (endDot) {
    obstacles.push(dotRect(endDot))
    if (layout.end) obstacles.push(endTextRect(endDot, layout.end, estimateLabelWidth(closing.label)))
  }
  const low = closing.low
  const lowDot = low ? geometry.pixel(low.t, low.balance) : undefined
  if (low && lowDot && layout.low) {
    const { side, anchor, dx = 0 } = layout.low
    obstacles.push(dotRect(lowDot), labelRect(lowDot, side, anchor, dx, estimateLabelWidth(low.label)))
  }
  const zeroY = zero ? geometry.pixel(zero.t0, 0)?.y : undefined
  if (layout.zero && zeroY !== undefined) {
    const width = estimateLabelWidth('Saldo zero')
    obstacles.push(zeroLabelRect(layout.zero, zeroY, geometry.plotLeft, geometry.plotWidth, width))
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
 * Every label of the chart when the text is large. The room is then too short for
 * labels that are always written: "Menor", "Saldo zero", the closing value and
 * the events take their places in that order, and one that finds no place inside
 * the chart, clear of the others and of the value axis, is left out. The figures
 * stay in the facts, the table and the list. Layout only.
 */
function LargeTextMarkers({
  marks,
  points,
  closing,
  zero,
  t0,
  textScale,
  yTicks,
}: EventMarkersProps & {
  t0: number
  textScale: number
  yTicks: number[]
}) {
  const geometry = useStepGeometry(points)
  if (!geometry) return null

  const { plotLeft, plotWidth, plotTop, plotHeight, segments } = geometry
  const bounds: LabelRect = {
    left: 0,
    right: plotLeft + plotWidth + CHART_MARGIN_RIGHT,
    top: 0,
    bottom: plotTop + plotHeight,
  }
  const low = closing.low
  const lowestAtEnd = closing.isLowest
  const endDot = geometry.pixel(closing.t, closing.balance)
  const lowDot = low ? geometry.pixel(low.t, low.balance) : undefined

  // The value axis and the two dots come first: no label may cover them.
  const obstacles: LabelRect[] = yTicks.flatMap((tick) => {
    const at = geometry.pixel(t0, tick)
    return at
      ? [{ left: 0, right: plotLeft - 8, top: at.y - 10 * textScale, bottom: at.y + 10 * textScale }]
      : []
  })
  for (const dot of [endDot, lowDot]) if (dot) obstacles.push(dotRect(dot))

  /**
   * A place off the line, clear of what is written and of `also`; with `onLine`,
   * one on the line (the text has an outline) rather than none.
   */
  const take = (
    dot: PixelPoint,
    label: string,
    preferred: LabelAnchor,
    first: 'above' | 'below',
    onLine: boolean,
    also: LabelRect[] = [],
  ) => {
    const input = {
      dot,
      labelWidth: estimateLabelWidth(label, textScale),
      preferred,
      sides: [first, first === 'above' ? ('below' as const) : ('above' as const)],
      bounds,
      obstacles: [...obstacles, ...also],
      textScale,
    }
    const placement =
      placeEventLabel({ ...input, segments }) ?? (onLine ? placeEventLabel({ ...input, segments: [] }) : null)
    if (placement) {
      obstacles.push(labelRect(dot, placement.side, placement.anchor, 0, input.labelWidth, textScale))
    }
    return placement
  }

  const endText = endDot && { x: endDot.x - END_LABEL_PAD_PX, y: endDot.y }
  const short = plotHeight < SHORT_PLOT_PX * textScale
  const lowPlacement =
    low && lowDot && !short ? take(lowDot, low.label, anchorFor(low.fraction), 'below', true) : null
  // On the last day the end label is "Menor".
  let endPlacement =
    lowestAtEnd && endText && !short ? take(endText, closing.label, 'end', closing.side, true) : null

  const zeroY = zero ? geometry.pixel(zero.t0, 0)?.y : undefined
  let zeroChoices: Array<{ position: ZeroLabelPosition; rect: LabelRect }> = []
  if (zero && zeroY !== undefined) {
    const width = estimateLabelWidth('Saldo zero', textScale)
    const input = {
      preferred: zero.preferred,
      zeroY,
      plotLeft,
      plotWidth,
      width,
      textScale,
      maxY: plotTop + plotHeight,
      segments,
      dots: [],
      labels: obstacles,
    }
    zeroChoices = [...new Set([placeZeroLabel(input), ...zeroLabelPlaces(input)])]
      .map((position) => ({
        position,
        rect: zeroLabelRect(position, zeroY, plotLeft, plotWidth, width, textScale),
      }))
      .filter(
        ({ rect }) =>
          rect.left >= plotLeft &&
          rect.right <= plotLeft + plotWidth &&
          !obstacles.some((obstacle) => labelRectsOverlap(rect, obstacle)),
      )
  }

  // The closing value, with "Saldo zero" where it is or in another of its corners.
  let saldoZero = zeroChoices.at(0)
  if (!lowestAtEnd && endText && closing.label && !short) {
    const at = (onLine: boolean, choice = saldoZero) =>
      take(endText, closing.label, 'end', closing.side, onLine, choice ? [choice.rect] : [])
    for (const choice of zeroChoices) {
      endPlacement = at(false, choice)
      if (endPlacement) {
        saldoZero = choice
        break
      }
    }
    endPlacement ??= at(true)
  }
  if (saldoZero) obstacles.push(saldoZero.rect)

  const placed = marks.flatMap((mark) => {
    const dot = geometry.pixel(mark.t, mark.balance)
    return dot ? [{ mark, dot }] : []
  })
  for (const { dot } of placed) obstacles.push(dotRect(dot, 3.5))

  const events = (short ? [] : placed).flatMap(({ mark, dot }) => {
    const labelWidth = estimateLabelWidth(mark.label, textScale)
    const placement = placeEventLabel({
      dot,
      labelWidth,
      preferred: anchorFor((dot.x - plotLeft) / (plotWidth || 1)),
      bounds,
      segments,
      obstacles,
      textScale,
    })
    if (!placement) return []
    obstacles.push(labelRect(dot, placement.side, placement.anchor, 0, labelWidth, textScale))
    return [
      <EventMarker
        key={mark.key}
        dot={dot}
        label={mark.label}
        title={mark.title}
        side={placement.side}
        anchor={placement.anchor}
        textScale={textScale}
      />,
    ]
  })

  return (
    <g>
      {saldoZero && (
        <ZeroText position={saldoZero.position} rect={saldoZero.rect} textScale={textScale} />
      )}
      {endDot && (
        <Marker
          cx={endDot.x}
          cy={endDot.y}
          label={endPlacement ? closing.label : ''}
          anchor={endPlacement?.anchor ?? 'end'}
          labelX={endDot.x - END_LABEL_PAD_PX}
          side={endPlacement?.side ?? closing.side}
          tone={lowestAtEnd ? 'low' : 'balance'}
          negative={closing.balance < 0}
          textScale={textScale}
        />
      )}
      {low && lowDot && (
        <Marker
          cx={lowDot.x}
          cy={lowDot.y}
          label={lowPlacement ? low.label : ''}
          anchor={lowPlacement?.anchor ?? 'start'}
          side={lowPlacement?.side ?? 'below'}
          tone="low"
          negative={low.balance < 0}
          textScale={textScale}
        />
      )}
      <g className="balance-events">{events}</g>
    </g>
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
 * like one. It is the main picture of the page: the lowest point is named on it
 * with its value and date, the end value too when it is another figure, and a
 * balance below zero is hatched under a solid zero line. The rest is in the
 * tooltip and in the ledger below.
 */
export default function BalanceChart({ summary, events, from, to, onPickDate }: BalanceChartProps) {
  const currency = summary.currency
  // Only what a url(#…) reference takes.
  const hatchId = `balance-below-${useId().replace(/[^\w-]/g, '')}`
  const [plotNode, setPlotNode] = useState<HTMLDivElement | null>(null)
  const textScale = useTextScale(plotNode)
  const largeText = textScale > 1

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
      // A balance that goes negative always shows where zero is.
      [...points.map((point) => point.balance), ...(summary.lowestBalance < 0 ? [0] : [])],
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
  const domain = balanceAxisDomain(yTicks, summary.lowestBalance)
  const hasNegative = summary.lowestBalance < 0
  const crossesZero = domain[0] < 0 && domain[1] > 0

  const lowestT = toTime(summary.lowestBalanceDate)
  const dated = Number.isFinite(lowestT)
  const atLowest = endsAtLowest({
    lowestT,
    lowestBalance: summary.lowestBalance,
    closingBalance: summary.closingBalance,
  })
  const range = t1 - t0 || 1

  // One label says the lowest point when it is also where the line ends: beside
  // the end dot on the last day, else on the dot where the balance first got there.
  const lowestAtEnd = atLowest && lowestT >= t1
  const endSide = endLabelSide(points.map((point) => point.balance))
  // The date in words; with its year once the horizon is long enough to repeat a day.
  const lowestDay = dated
    ? ` · ${dateTickLabel(lowestT, false)}${longSpan ? ` ${new Date(lowestT).getUTCFullYear()}` : ''}`
    : ''
  const lowestText = `Menor ${formatMoney(summary.lowestBalance, currency)}${lowestDay}`
  const endLabel = lowestAtEnd
    ? lowestText
    : atLowest
      ? ''
      : formatMoney(summary.closingBalance, currency)
  const low =
    !dated || lowestAtEnd
      ? null
      : {
          t: lowestT,
          balance: summary.lowestBalance,
          label: lowestText,
          fraction: (lowestT - t0) / range,
        }
  const closing: EndInfo = {
    t: t1,
    balance: summary.closingBalance,
    label: endLabel,
    side: endSide,
    isLowest: lowestAtEnd,
    low,
  }
  const zero: ZeroInfo | null =
    hasNegative && crossesZero
      ? { preferred: zeroLabelPosition(summary.openingBalance, summary.closingBalance), t0 }
      : null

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
      const onLowest = !lowestAtEnd && t === lowestT && event.balanceAfter === summary.lowestBalance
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
          end={closing}
          zero={zero}
          negative={summary.closingBalance < 0}
          points={points}
        />
      )}
    />,
  )
  if (low) {
    markers.push(
      <ReferenceDot
        key="low"
        x={low.t}
        y={low.balance}
        r={6}
        ifOverflow="visible"
        shape={(props: { cx?: number; cy?: number }) => (
          <LowMarker
            cx={props.cx}
            cy={props.cy}
            low={low}
            points={points}
            end={closing}
            zero={zero}
            negative={low.balance < 0}
          />
        )}
      />,
    )
  }

  const labels: EventMarkersProps = { marks: eventMarks, points, closing, zero }

  // The tooltip is the point under the pointer, or the one the arrow keys are on.
  const pick = (chart: HTMLElement) => {
    const date = chart.querySelector<HTMLElement>('.balance-tooltip[data-date]')?.dataset.date
    if (date) onPickDate?.(date)
  }

  return (
    <div
      className="balance-chart"
      role="img"
      data-pickable={onPickDate ? '' : undefined}
      onClick={(event) => pick(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') pick(event.currentTarget)
      }}
      aria-label={`Saldo projetado em ${currency}: de ${formatMoney(
        summary.openingBalance,
        currency,
      )} em ${formatDate(from)} até ${formatMoney(
        summary.closingBalance,
        currency,
      )} em ${formatDate(to)}; menor saldo ${formatMoney(
        summary.lowestBalance,
        currency,
      )}. Os valores estão detalhados nos meses e eventos abaixo. Clique num ponto, ou use as setas e Enter, para ir ao mês.`}
    >
      {/* The key restarts the draw-in when the horizon changes. */}
      <div className="balance-plot" key={`${from}|${to}`} ref={setPlotNode}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={points}
            margin={{
              top: Math.round(28 * textScale),
              right: CHART_MARGIN_RIGHT,
              bottom: 4,
              left: 0,
            }}
          >
            {zero && (
              <defs>
                {/* Below zero is told by the stripes, not by the red alone. */}
                <pattern
                  id={hatchId}
                  patternUnits="userSpaceOnUse"
                  width={7}
                  height={7}
                  patternTransform="rotate(45)"
                >
                  <rect width={7} height={7} className="balance-hatch-ground" />
                  <line x1={1} y1={0} x2={1} y2={7} className="balance-hatch-line" />
                </pattern>
              </defs>
            )}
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
              height={Math.round(30 * textScale)}
              tick={(props: Omit<TickProps, 'longSpan' | 'textScale' | 'ticks' | 't0' | 't1'>) => (
                <DateTick
                  {...props}
                  longSpan={longSpan}
                  textScale={textScale}
                  ticks={xTicks}
                  t0={t0}
                  t1={t1}
                />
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
            {zero && (
              // Only the stretch under zero: between the zero line and the balance.
              <Area
                type="stepAfter"
                className="balance-below-zero"
                dataKey={(point: ChartPoint) => Math.min(point.balance, 0)}
                baseValue={0}
                stroke="none"
                fill={`url(#${hatchId})`}
                fillOpacity={1}
                activeDot={false}
                isAnimationActive={false}
              />
            )}
            {zero && <ReferenceLine y={0} stroke="var(--negative)" strokeWidth={1.5} />}
            {zero && !largeText && <ZeroLabel points={points} end={closing} zero={zero} />}
            <Area
              type="stepAfter"
              dataKey="balance"
              stroke="var(--ink-primary)"
              strokeWidth={2.5}
              strokeLinejoin="round"
              fill="var(--ink-primary)"
              fillOpacity={0.07}
              // With a zero line the tint lies between it and the balance.
              baseValue={zero ? 0 : domain[0]}
              activeDot={{ r: 5, fill: 'var(--ink-primary)', stroke: 'var(--bg-page)', strokeWidth: 2 }}
              isAnimationActive={false}
            />
            {largeText ? (
              <LargeTextMarkers
                {...labels}
                t0={t0}
                textScale={textScale}
                yTicks={yTicks}
              />
            ) : (
              markers
            )}
            {!largeText && <EventMarkers {...labels} />}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  )
}
