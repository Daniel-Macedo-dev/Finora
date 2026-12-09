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
 */
export function zeroLabelPosition(opening: number, closing: number): ZeroLabelPosition {
  const atRight = Math.abs(closing) > Math.abs(opening)
  const balance = atRight ? closing : opening
  const vertical = balance < 0 ? 'Top' : 'Bottom'
  return `inside${vertical}${atRight ? 'Right' : 'Left'}`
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
