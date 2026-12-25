import type { CurrencyCode } from '../../lib/money'

/** Midnight UTC of an ISO date; NaN when the text is not a date. */
export function toTime(isoDate: string): number {
  return Date.parse(`${isoDate}T00:00:00Z`)
}

/**
 * Round tick values for the value axis (1, 2, 5 times a power of ten). This is
 * where the axis starts and stops, not a financial figure: every plotted value
 * still comes from the API.
 *
 * <p>Ticks are whole multiples of the step, counted by an integer index and
 * scaled once, so 0.2 + 0.2 + 0.2 never shows up as 0.6000000000000001, and a
 * zero is always +0 (a "-R$ 0" label reads as a bug).
 */
export function niceTicks(min: number, max: number, target = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1]
  let lo = min
  let hi = max
  if (!(hi > lo)) {
    const pad = Math.abs(lo) * 0.1 || 1
    lo -= pad
    hi += pad
  }
  const rough = (hi - lo) / (target - 1)
  const exponent = Math.floor(Math.log10(rough))
  const fraction = rough / 10 ** exponent
  const mantissa = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10
  const at = (index: number): number => {
    const units = index * mantissa
    const value = exponent >= 0 ? units * 10 ** exponent : units / 10 ** -exponent
    return value === 0 ? 0 : value
  }
  const step = at(1)
  const first = Math.floor(lo / step)
  const last = Math.ceil(hi / step)
  const ticks: number[] = []
  for (let index = first; index <= last; index++) {
    ticks.push(at(index))
  }
  return ticks
}

/**
 * Ticks for the balance axis. The API's lowest projected balance is part of the
 * range: the "Menor" marker is drawn at that value and must not fall off the
 * bottom of the axis. A little air above and below keeps the marks off the edges.
 */
export function balanceAxisTicks(plotted: number[], lowest: number): number[] {
  const values = [...plotted, lowest].filter(Number.isFinite)
  if (values.length === 0) return niceTicks(Number.NaN, Number.NaN)
  const low = Math.min(...values)
  const high = Math.max(...values)
  const span = high - low || Math.abs(high) * 0.2 || 1
  return niceTicks(low - span * 0.18, high + span * 0.12)
}

/**
 * Least share of the axis kept under the lowest value: the room its label is
 * written in (28px of a 130px plot). It is the one area the line never crosses.
 */
const ROOM_UNDER_LOWEST = 0.22

/**
 * Where the balance axis starts and ends: at its first and last tick, unless the
 * lowest balance is so close to the bottom that its label would not fit under
 * it. The axis then reaches a little further, with no tick of its own, also
 * under zero when the lowest balance is next to it. Layout only.
 */
export function balanceAxisDomain(ticks: number[], lowest: number): [number, number] {
  const first = ticks[0]
  const top = ticks[ticks.length - 1]
  if (!Number.isFinite(lowest)) return [first, top]
  const wanted = (lowest - ROOM_UNDER_LOWEST * top) / (1 - ROOM_UNDER_LOWEST)
  return [Math.min(first, wanted), top]
}

/**
 * Which side of the last point the end label goes on. The line is a step, so the
 * level before the last change arrives as a vertical segment beside the label:
 * after a drop it comes from above, so the label goes below, and the other way
 * round. Layout only: no value is computed here.
 */
export function endLabelSide(balances: number[]): 'above' | 'below' {
  const values = balances.filter(Number.isFinite)
  const last = values.at(-1)
  if (last === undefined) return 'above'
  for (let i = values.length - 2; i >= 0; i--) {
    if (values[i] !== last) return values[i] > last ? 'below' : 'above'
  }
  return 'above'
}

export type ZeroLabelPosition =
  | 'insideTopLeft'
  | 'insideTopRight'
  | 'insideBottomLeft'
  | 'insideBottomRight'

/**
 * Where the "Saldo zero" label sits on the zero line: at the end of the line
 * where the balance is further from zero, on the side of the zero line away from
 * the balance line, so the two never share the same pixels.
 *
 * <p>On a horizontal Recharts ReferenceLine the names read the other way round:
 * `insideTop*` draws the label BELOW the line and `insideBottom*` ABOVE it. A
 * balance under zero therefore takes `insideBottom*` (label above the line).
 */
export function zeroLabelPosition(opening: number, closing: number): ZeroLabelPosition {
  const atRight = Math.abs(closing) > Math.abs(opening)
  const balance = atRight ? closing : opening
  const vertical = balance < 0 ? 'Bottom' : 'Top'
  return `inside${vertical}${atRight ? 'Right' : 'Left'}`
}

/**
 * Whether the line ends at the lowest balance, so that "Menor" already says the
 * closing value and no other value is written at the end, wherever the balance
 * got there. A lowest date that is not a date cannot be placed: no "Menor" then,
 * and the end keeps its value. Layout only: no value is computed here.
 */
export function endsAtLowest(input: {
  lowestT: number
  lowestBalance: number
  closingBalance: number
}): boolean {
  const { lowestT, lowestBalance, closingBalance } = input
  return Number.isFinite(lowestT) && lowestBalance === closingBalance
}

/** Marker label font is 13px semibold with lining numerals: about 7px a character. */
const LABEL_CHAR_PX = 7
/** Air between a label and a step line. */
const LABEL_STEP_GAP_PX = 4
/** How far a label steps aside to clear the vertical over its own dot. */
const BESIDE_STEP_PX = LABEL_STEP_GAP_PX + 1

/**
 * Estimated width of a marker label, in pixels (see `.balance-marker-label`).
 * `textScale` is the root text size over the 16px default: the label fonts are in
 * rem, so they grow with it.
 */
export function estimateLabelWidth(text: string, textScale = 1): number {
  return [...text].length * LABEL_CHAR_PX * textScale
}

/** A point of the plotted line, in pixels. */
export interface PixelPoint {
  x: number
  y: number
}

/** One axis-aligned piece of the stepped line, in pixels. */
export interface Segment {
  x1: number
  y1: number
  x2: number
  y2: number
}

/**
 * Every piece of a `stepAfter` line through these pixel points: from point i-1 to
 * i, a horizontal run at the level of i-1 up to the x of i, then a vertical at that
 * x to the level of i. Pieces of no length are left out. Layout only.
 */
export function stepSegments(points: PixelPoint[]): Segment[] {
  const segments: Segment[] = []
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1]
    const to = points[i]
    if (![from.x, from.y, to.x, to.y].every(Number.isFinite)) continue
    if (to.x !== from.x) segments.push({ x1: from.x, y1: from.y, x2: to.x, y2: from.y })
    if (to.y !== from.y) segments.push({ x1: to.x, y1: from.y, x2: to.x, y2: to.y })
  }
  return segments
}

export type LabelSide = 'above' | 'below'
export type LabelAnchor = 'start' | 'middle' | 'end'

/**
 * Vertical band the text of a marker label covers, relative to its dot (SVG y
 * grows downwards): it starts 10px off the dot, clear of it at any text size, and
 * is as tall as the type (18px for 13px type).
 */
function labelBand(side: LabelSide, textScale: number): [number, number] {
  const height = 18 * textScale
  return side === 'above' ? [-10 - height, -10] : [10, 10 + height]
}

/** The `dy` a label is drawn with: its baseline inside the band, 14px above or 24px below at 13px. */
export function labelBaseline(side: LabelSide, textScale = 1): number {
  return side === 'above' ? -(10 + 4 * textScale) : 10 + 14 * textScale
}

/** A rectangle in pixels: where the text of a label is drawn. */
export interface LabelRect {
  left: number
  right: number
  top: number
  bottom: number
}

/** The rectangle of a label of `width` pixels on a dot, shifted by `dx` and anchored as `Marker` does. */
export function labelRect(
  dot: PixelPoint,
  side: LabelSide,
  anchor: LabelAnchor,
  dx: number,
  width: number,
  textScale = 1,
): LabelRect {
  const x = dot.x + dx
  const left = anchor === 'start' ? x : anchor === 'middle' ? x - width / 2 : x - width
  const [top, bottom] = labelBand(side, textScale)
  return { left, right: left + width, top: dot.y + top, bottom: dot.y + bottom }
}

/** Overlaps thinner than this are rounding, not contact. */
const OVERLAP_EPS = 1e-6

/**
 * Whether any piece of the line passes through the label rectangle, or through the
 * air gap kept around it. A piece that only touches the edge of that gap is clear.
 */
export function labelRectHitsSegments(rect: LabelRect, segments: Segment[]): boolean {
  const left = rect.left - LABEL_STEP_GAP_PX + OVERLAP_EPS
  const right = rect.right + LABEL_STEP_GAP_PX - OVERLAP_EPS
  const top = rect.top - LABEL_STEP_GAP_PX + OVERLAP_EPS
  const bottom = rect.bottom + LABEL_STEP_GAP_PX - OVERLAP_EPS
  return segments.some(
    (s) =>
      Math.max(s.x1, s.x2) > left &&
      Math.min(s.x1, s.x2) < right &&
      Math.max(s.y1, s.y2) > top &&
      Math.min(s.y1, s.y2) < bottom,
  )
}

/**
 * The x of every step before the end dot whose vertical reaches the band where a
 * label on `side` is written, nearest first. A step that stays on the other side
 * of the end level (the last small rise under a label above) is left out.
 */
function stepsReachingBand(segments: Segment[], endX: number, endY: number, side: LabelSide) {
  const [bandTop, bandBottom] = labelBand(side, 1)
  const top = endY + bandTop - LABEL_STEP_GAP_PX
  const bottom = endY + bandBottom + LABEL_STEP_GAP_PX
  const xs = new Set<number>()
  for (const s of segments) {
    if (s.x1 !== s.x2 || !(s.x1 < endX - 0.5)) continue
    if (Math.max(s.y1, s.y2) > top && Math.min(s.y1, s.y2) < bottom) xs.add(s.x1)
  }
  return [...xs].sort((a, b) => b - a)
}

export interface EndLabelPlacement {
  side: LabelSide
  anchor: 'start' | 'end'
  /** Horizontal shift of the text from the end dot, in pixels. */
  dx: number
}

/**
 * Where the end label goes, judged against EVERY piece of the stepped line (the
 * horizontal runs as well as the verticals): the first position whose rectangle
 * touches none of them, stays over `maxY` (the date axis) and clear of the
 * `obstacles` wins. On the preferred side, then on the other side of the dot, it
 * tries: (a) ending at the end dot, `pad` pixels short of it; (b) right of a
 * step before the end (it may use `rightRoom` pixels beyond the dot, the chart's
 * right margin); (c) left of that step, inside the plot. The steps tried are the
 * verticals that reach the label band, nearest first. Last, it ends just left of
 * the step that arrives at the dot itself. The run that ends at the dot is no
 * obstacle: it lies on the dot's own level, outside the band. Layout only.
 *
 * <p>When nothing is clear of the line, the label stays at the end dot, the
 * position that always reads as "the end value", on a side free of the other
 * labels and of the axis.
 */
export function placeEndLabel(input: {
  endX: number
  endY: number
  side: LabelSide
  labelWidth: number
  plotWidth: number
  rightRoom: number
  segments: Segment[]
  maxY?: number
  obstacles?: LabelRect[]
  pad?: number
}): EndLabelPlacement {
  const { endX, endY, side, labelWidth, plotWidth, rightRoom, segments } = input
  const { maxY = Number.POSITIVE_INFINITY, obstacles = [], pad = 0 } = input
  const dot = { x: endX, y: endY }
  const rectAt = (s: LabelSide, anchor: 'start' | 'end', dx: number) => {
    const rect = labelRect(dot, s, anchor, dx, labelWidth)
    return anchor === 'end' && dx === 0 ? { ...rect, left: rect.left - pad } : rect
  }
  const isFree = (rect: LabelRect) =>
    rect.bottom <= maxY && !obstacles.some((obstacle) => labelRectsOverlap(rect, obstacle))
  const isClear = (s: LabelSide, anchor: 'start' | 'end', dx: number) => {
    const rect = rectAt(s, anchor, dx)
    return isFree(rect) && !labelRectHitsSegments(rect, segments)
  }
  const sides = [side, side === 'above' ? 'below' : 'above'] as const

  // Where only another label or the axis takes the preferred place, the other
  // side of the same dot comes before any step: further along the line the value
  // would read as that of another point.
  const [preferred, opposite] = sides
  const atDot = rectAt(preferred, 'end', 0)
  if (!isFree(atDot) && !labelRectHitsSegments(atDot, segments) && isClear(opposite, 'end', 0)) {
    return { side: opposite, anchor: 'end', dx: 0 }
  }

  for (const s of sides) {
    if (isClear(s, 'end', 0)) return { side: s, anchor: 'end', dx: 0 }
    for (const stepX of stepsReachingBand(segments, endX, endY, s)) {
      const rightStart = stepX + LABEL_STEP_GAP_PX
      if (rightStart + labelWidth <= endX + rightRoom && isClear(s, 'start', rightStart - endX)) {
        return { side: s, anchor: 'start', dx: rightStart - endX }
      }
      const leftEnd = stepX - LABEL_STEP_GAP_PX
      if (leftEnd - labelWidth >= endX - plotWidth && isClear(s, 'end', leftEnd - endX)) {
        return { side: s, anchor: 'end', dx: leftEnd - endX }
      }
    }
  }
  for (const s of sides) {
    if (isClear(s, 'end', -BESIDE_STEP_PX)) return { side: s, anchor: 'end', dx: -BESIDE_STEP_PX }
  }
  const free = sides.find((s) => isFree(rectAt(s, 'end', 0)))
  const overAxis = rectAt(side, 'end', 0).bottom <= maxY ? side : 'above'
  return { side: free ?? overAxis, anchor: 'end', dx: 0 }
}

/**
 * Where the "Menor" label goes. It starts below the lowest dot at `preferred` (the
 * anchor for the dot's place in the horizon); if the line crosses that rectangle it
 * tries the other anchors, then the same on the other side of the dot, inside
 * `minX`..`maxX` and no lower than `maxY` (the date axis). Last, it steps `dx`
 * aside from the dot: the step that comes down to the lowest point is a vertical
 * right over it. When nothing is clear of the line it still keeps off the other
 * labels and over the axis. Layout only.
 */
export function placeLowestLabel(input: {
  dotX: number
  dotY: number
  preferred: LabelAnchor
  labelWidth: number
  minX: number
  maxX: number
  maxY?: number
  segments: Segment[]
  /** Rectangles the label must also keep clear of (the end label and its dot). */
  obstacles?: LabelRect[]
}): { side: LabelSide; anchor: LabelAnchor; dx?: number } {
  const { dotX, dotY, preferred, labelWidth, minX, maxX, segments, obstacles = [] } = input
  const { maxY = Number.POSITIVE_INFINITY } = input
  const anchors = [preferred, ...(['start', 'middle', 'end'] as const).filter((a) => a !== preferred)]
  const rectAt = (side: LabelSide, anchor: LabelAnchor, dx: number) =>
    labelRect({ x: dotX, y: dotY }, side, anchor, dx, labelWidth)
  const isFree = (rect: LabelRect) =>
    rect.left >= minX &&
    rect.right <= maxX &&
    rect.bottom <= maxY &&
    !obstacles.some((obstacle) => labelRectsOverlap(rect, obstacle))
  const isClear = (side: LabelSide, anchor: LabelAnchor, dx: number) => {
    const rect = rectAt(side, anchor, dx)
    return isFree(rect) && !labelRectHitsSegments(rect, segments)
  }
  const sides = ['below', 'above'] as const
  for (const side of sides) {
    for (const anchor of anchors) {
      if (isClear(side, anchor, 0)) return { side, anchor }
    }
  }
  for (const side of sides) {
    for (const [anchor, dx] of [
      ['start', BESIDE_STEP_PX],
      ['end', -BESIDE_STEP_PX],
    ] as const) {
      if (isClear(side, anchor, dx)) return { side, anchor, dx }
    }
  }
  for (const side of sides) {
    const anchor = anchors.find((a) => isFree(rectAt(side, a, 0)))
    if (anchor) return { side, anchor }
  }
  return { side: rectAt('below', preferred, 0).bottom <= maxY ? 'below' : 'above', anchor: preferred }
}

/**
 * Air between the end label and the plot edge the end dot sits on: the text stops
 * this many pixels short of the dot's centre, so it never touches the dot or the
 * border of the plot.
 */
export const END_LABEL_PAD_PX = 8

/** Two label rectangles are in conflict when they are closer than `gap` pixels. */
export function labelRectsOverlap(a: LabelRect, b: LabelRect, gap = LABEL_STEP_GAP_PX): boolean {
  return (
    a.left < b.right + gap - OVERLAP_EPS &&
    a.right > b.left - gap + OVERLAP_EPS &&
    a.top < b.bottom + gap - OVERLAP_EPS &&
    a.bottom > b.top - gap + OVERLAP_EPS
  )
}

/** The square a marker dot of `radius` pixels occupies, to keep labels off it. */
export function dotRect(dot: PixelPoint, radius = 5): LabelRect {
  return { left: dot.x - radius, right: dot.x + radius, top: dot.y - radius, bottom: dot.y + radius }
}

/**
 * The rectangle of the "Saldo zero" label Recharts draws on the zero line, from the
 * position `zeroLabelPosition` asked for. `Bottom` names a label ABOVE the line.
 */
export function zeroLabelRect(
  position: ZeroLabelPosition,
  zeroY: number,
  plotLeft: number,
  plotWidth: number,
  width: number,
  textScale = 1,
): LabelRect {
  const atRight = position.endsWith('Right')
  const above = position.startsWith('insideBottom')
  const left = atRight ? plotLeft + plotWidth - 5 - width : plotLeft + 5
  const height = 20 * textScale
  return {
    left,
    right: left + width,
    top: above ? zeroY - 2 - height : zeroY + 2,
    bottom: above ? zeroY - 2 : zeroY + 2 + height,
  }
}

/**
 * Where "Saldo zero" is written: at `preferred`, unless that place holds the line
 * or one of the `dots`, or goes under `maxY` (the date axis). It then takes the
 * other end of its line, then the other side of it at either end; with no free
 * place it stays at `preferred`. Layout only.
 */
export function placeZeroLabel(input: {
  preferred: ZeroLabelPosition
  zeroY: number
  plotLeft: number
  plotWidth: number
  width: number
  textScale?: number
  maxY: number
  segments: Segment[]
  dots: LabelRect[]
}): ZeroLabelPosition {
  const { preferred, zeroY, plotLeft, plotWidth, width, textScale, maxY, segments, dots } = input
  const [side, otherSide] = preferred.startsWith('insideBottom')
    ? (['Bottom', 'Top'] as const)
    : (['Top', 'Bottom'] as const)
  const [end, otherEnd] = preferred.endsWith('Right')
    ? (['Right', 'Left'] as const)
    : (['Left', 'Right'] as const)
  const places: ZeroLabelPosition[] = [
    preferred,
    `inside${side}${otherEnd}`,
    `inside${otherSide}${end}`,
    `inside${otherSide}${otherEnd}`,
  ]
  const isFree = (position: ZeroLabelPosition) => {
    const rect = zeroLabelRect(position, zeroY, plotLeft, plotWidth, width, textScale)
    // The room is taller than the type, which sits clear of the zero line: the
    // air asked of the balance line is not counted twice on that side.
    const text = position.startsWith('insideBottom')
      ? { ...rect, bottom: rect.bottom - LABEL_STEP_GAP_PX }
      : { ...rect, top: rect.top + LABEL_STEP_GAP_PX }
    return (
      rect.bottom <= maxY &&
      !labelRectHitsSegments(text, segments) &&
      !dots.some((dot) => labelRectsOverlap(rect, dot, 0))
    )
  }
  return places.find(isFree) ?? preferred
}

/**
 * Where a label that may be left out goes (the small event markers, and every
 * label when the text is large): the first of the `sides` (above, then below) x
 * anchors, the preferred one first, whose rectangle lies inside `bounds`, touches
 * no piece of the line and stays clear of every obstacle (other labels, other
 * dots). `null` when nothing fits: the label is then left out rather than
 * overlapping. Layout only.
 */
export function placeEventLabel(input: {
  dot: PixelPoint
  labelWidth: number
  preferred: LabelAnchor
  bounds: LabelRect
  segments: Segment[]
  obstacles: LabelRect[]
  sides?: LabelSide[]
  textScale?: number
}): { side: LabelSide; anchor: LabelAnchor } | null {
  const { dot, labelWidth, preferred, bounds, segments, obstacles } = input
  const { sides = ['above', 'below'], textScale = 1 } = input
  const anchors = [preferred, ...(['middle', 'start', 'end'] as const).filter((a) => a !== preferred)]
  for (const side of sides) {
    for (const anchor of anchors) {
      const rect = labelRect(dot, side, anchor, 0, labelWidth, textScale)
      if (
        rect.left < bounds.left ||
        rect.right > bounds.right ||
        rect.top < bounds.top ||
        rect.bottom > bounds.bottom
      ) {
        continue
      }
      if (labelRectHitsSegments(rect, segments)) continue
      if (obstacles.some((obstacle) => labelRectsOverlap(rect, obstacle))) continue
      return { side, anchor }
    }
  }
  return null
}

/**
 * The events worth a marker on the line: the `limit` with the largest absolute
 * amount, one per description (a weekly charge is one marker, not thirteen), kept
 * in the order they came. A comparison of amounts the API sent; nothing is added.
 */
export function pickLargestEvents<T extends { description: string; amount: number }>(
  events: T[],
  limit: number,
): T[] {
  const ranked = events
    .map((event, index) => ({ event, index }))
    .filter(({ event }) => Number.isFinite(event.amount))
    .sort((a, b) => Math.abs(b.event.amount) - Math.abs(a.event.amount) || a.index - b.index)
  const seen = new Set<string>()
  const chosen: Array<{ event: T; index: number }> = []
  for (const entry of ranked) {
    if (chosen.length >= limit) break
    if (seen.has(entry.event.description)) continue
    seen.add(entry.event.description)
    chosen.push(entry)
  }
  return chosen.sort((a, b) => a.index - b.index).map(({ event }) => event)
}

/** Least air between two date labels, in pixels. */
const TICK_GAP_PX = 8

/** A date label that is written: which tick, and where its text starts, centres or ends. */
export interface PlacedTick {
  index: number
  x: number
  anchor: LabelAnchor
}

/**
 * Which date labels fit side by side: all of them, else every second one and so
 * on, always keeping the first and the last day. When even those two collide, the
 * first one moves left of its tick, under the value axis (no further than `minX`);
 * with no room there either, only the last day is written. Layout only.
 */
export function fitDateTicks(xs: number[], widths: number[], minX: number): PlacedTick[] {
  const last = xs.length - 1
  const place = (index: number): PlacedTick => ({
    index,
    x: xs[index],
    anchor: index === 0 ? 'start' : index === last ? 'end' : 'middle',
  })
  const leftOf = ({ index, x, anchor }: PlacedTick) =>
    anchor === 'start' ? x : anchor === 'end' ? x - widths[index] : x - widths[index] / 2
  if (last < 1) return xs.map((_, index) => place(index))

  for (let step = 1; step <= last; step++) {
    if (last % step !== 0) continue
    const ticks = Array.from({ length: last / step + 1 }, (_, i) => place(i * step))
    const clear = ticks.every(
      (tick, i) =>
        i === 0 || leftOf(tick) >= leftOf(ticks[i - 1]) + widths[ticks[i - 1].index] + TICK_GAP_PX,
    )
    if (clear) return ticks
  }
  const end = place(last)
  const start = leftOf(end) - TICK_GAP_PX - widths[0]
  return start >= minX ? [{ index: 0, x: start, anchor: 'start' }, end] : [end]
}

/** At most `max` characters, with an ellipsis when the text had to be cut. */
export function shortenText(text: string, max: number): string {
  const chars = [...text.trim()]
  if (chars.length <= max) return chars.join('')
  return `${chars.slice(0, Math.max(1, max - 1)).join('').trimEnd()}…`
}

const compactFormats = new Map<CurrencyCode, Intl.NumberFormat>()

/** "R$ 23 mil", "US$ 1,5 mi": short enough for an axis, still with its currency. */
export function compactMoney(value: number, currency: CurrencyCode): string {
  let format = compactFormats.get(currency)
  if (!format) {
    format = new Intl.NumberFormat('pt-BR', {
      style: 'currency',
      currency,
      notation: 'compact',
      minimumFractionDigits: 0,
      maximumFractionDigits: 1,
    })
    compactFormats.set(currency, format)
  }
  return format.format(value === 0 ? 0 : value)
}

/** "+R$ 3 mil" or "-R$ 3 mil": the direction of an event stays explicit on a label. */
export function compactSigned(value: number, currency: CurrencyCode): string {
  return `${value > 0 ? '+' : ''}${compactMoney(value, currency)}`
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

/**
 * "9 dez" on short horizons, "dez 26" once the axis spans most of a year. A time
 * that is not a date gives an empty label: Intl throws on an invalid Date, and
 * one bad tick must not take the chart down.
 */
export function dateTickLabel(t: number, longSpan: boolean): string {
  if (!Number.isFinite(t)) return ''
  const date = new Date(t)
  if (Number.isNaN(date.getTime())) return ''
  return longSpan
    ? joinParts(monthYearFormat.formatToParts(date), ['month', 'year'])
    : joinParts(dayMonthFormat.formatToParts(date), ['day', 'month'])
}
