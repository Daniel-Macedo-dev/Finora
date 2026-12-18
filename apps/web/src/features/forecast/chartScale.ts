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

/** From this fraction of the horizon on, the "Menor" label would sit on the end label. */
const LATE_FRACTION = 0.7

/**
 * Whether the "Menor" marker and the end marker are one: the lowest point is the
 * last day, or it lies in the last 30% of the horizon with the closing balance
 * (the balance stayed flat to the end), so both labels would be drawn over each
 * other. Then only the end label is written. A late lowest point whose balance
 * differs from the closing one keeps its own label. A date that is not a date
 * cannot be placed, so it merges too. Layout only: no value is computed here.
 */
export function lowestMergesWithEnd(input: {
  lowestT: number
  t0: number
  t1: number
  lowestBalance: number
  closingBalance: number
}): boolean {
  const { lowestT, t0, t1, lowestBalance, closingBalance } = input
  if (!Number.isFinite(lowestT)) return true
  if (lowestBalance !== closingBalance) return false
  if (lowestT >= t1) return true
  return (lowestT - t0) / (t1 - t0 || 1) >= LATE_FRACTION
}

/** Marker label font is 13px semibold with lining numerals: about 7px a character. */
const LABEL_CHAR_PX = 7
/** Air between a label and a step line. */
const LABEL_STEP_GAP_PX = 4

/** Estimated width of a marker label, in pixels (see `.balance-marker-label`). */
export function estimateLabelWidth(text: string): number {
  return [...text].length * LABEL_CHAR_PX
}

/** One vertical of the step line, in pixels: at `x`, between `yFrom` and `yTo`. */
export interface StepEdge {
  x: number
  yFrom: number
  yTo: number
}

/**
 * Vertical band the text of an end label covers, relative to its dot (SVG y grows
 * downwards). It matches the offsets `Marker` draws with: baseline 14px above or
 * 24px below the dot, 13px type.
 */
const LABEL_BAND: Record<'above' | 'below', [number, number]> = {
  above: [-28, -10],
  below: [10, 28],
}

/**
 * The x of the nearest step before the end dot whose vertical reaches the band
 * where the end label is written, or undefined when none does. A step that stays
 * on the other side of the end level (the last small rise under a label above)
 * is no obstacle.
 */
export function crossingStepX(
  edges: StepEdge[],
  endX: number,
  endY: number,
  side: 'above' | 'below',
): number | undefined {
  const [bandTop, bandBottom] = LABEL_BAND[side]
  let found: number | undefined
  for (const edge of edges) {
    if (!(edge.x < endX - 0.5)) continue
    const top = Math.min(edge.yFrom, edge.yTo)
    const bottom = Math.max(edge.yFrom, edge.yTo)
    if (bottom < endY + bandTop || top > endY + bandBottom) continue
    if (found === undefined || edge.x > found) found = edge.x
  }
  return found
}

export interface EndLabelAnchor {
  anchor: 'start' | 'end'
  /** Horizontal shift of the text from the end dot, in pixels. */
  dx: number
}

/**
 * Where the end label sits horizontally. By default it ends at the end dot. When
 * the step before it falls inside that span (a narrow plot), the label moves clear
 * of that step's x: first to its right (it may use `rightRoom` pixels beyond the
 * end dot, the chart's right margin), then to its left, inside the plot. With no
 * room on either side it stays where it is. Layout only.
 */
export function endLabelAnchor(input: {
  endX: number
  previousStepX: number | undefined
  plotWidth: number
  labelWidth: number
  rightRoom: number
}): EndLabelAnchor {
  const { endX, previousStepX, plotWidth, labelWidth, rightRoom } = input
  const keep: EndLabelAnchor = { anchor: 'end', dx: 0 }
  if (previousStepX === undefined || !Number.isFinite(previousStepX)) return keep
  const hit =
    previousStepX >= endX - labelWidth - LABEL_STEP_GAP_PX &&
    previousStepX <= endX + LABEL_STEP_GAP_PX
  if (!hit) return keep

  const rightStart = previousStepX + LABEL_STEP_GAP_PX
  if (rightStart + labelWidth <= endX + rightRoom) {
    return { anchor: 'start', dx: rightStart - endX }
  }
  const leftEnd = previousStepX - LABEL_STEP_GAP_PX
  if (leftEnd - labelWidth >= endX - plotWidth) {
    return { anchor: 'end', dx: leftEnd - endX }
  }
  return keep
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
      maximumFractionDigits: 1,
    })
    compactFormats.set(currency, format)
  }
  return format.format(value === 0 ? 0 : value)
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
