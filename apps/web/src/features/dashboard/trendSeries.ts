import type { CurrencyCode } from '../../lib/money'
import type { MonthTrendPoint, MonthTrendSeries } from './types'

/**
 * The months worth drawing: from the first one that holds any income or expense
 * onward. Leading months with nothing in them are dropped rather than drawn as a
 * flat run of zeros; a quiet month after the first one with data stays, because
 * there it is information.
 */
export function fromFirstMonthWithData(points: MonthTrendPoint[]): MonthTrendPoint[] {
  const first = points.findIndex((point) => point.income !== 0 || point.expense !== 0)
  return first === -1 ? [] : points.slice(first)
}

/** Tops of the value axis: whole steps whose half is also a round figure. */
const AXIS_STEPS = [1, 1.2, 2, 2.4, 3, 4, 5, 6, 8, 10]

/**
 * The top of the value axis: the smallest round figure (1, 1,2, 2, 2,4, 3, 4, 5,
 * 6 or 8 times a power of ten) that holds the highest plotted value, so the axis
 * reads zero, half and top as three clean numbers. Where the axis stops, not a
 * financial figure: every plotted value still comes from the API.
 */
export function roundAxisTop(max: number): number {
  if (!(max > 0)) return 1
  const base = 10 ** Math.floor(Math.log10(max))
  const step = AXIS_STEPS.find((candidate) => candidate * base >= max - base * 1e-9)
  return (step ?? 10) * base
}

/** The series the chart shows: the chosen currency, else the base one, else the first. */
export function pickSeries(
  series: MonthTrendSeries[],
  baseCurrency: CurrencyCode,
  chosen: CurrencyCode | null,
): { withData: MonthTrendSeries[]; current: MonthTrendSeries | null } {
  const withData = series.filter((entry) => fromFirstMonthWithData(entry.points).length > 0)
  const current =
    withData.find((entry) => entry.currency === chosen) ??
    withData.find((entry) => entry.currency === baseCurrency) ??
    withData[0] ??
    null
  return { withData, current }
}
