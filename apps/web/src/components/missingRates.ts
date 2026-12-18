import type { ConvertedTotal, CurrencyTotals } from '../lib/money'

/**
 * A total that is one foreign currency which could not be converted: the shape
 * `CurrencyStat` prints as "Valor em USD, não em BRL". Taken from the API's own
 * grouping, never recomputed.
 */
function isForeignUnconverted(totals: CurrencyTotals): boolean {
  if (totals.baseComplete) return false
  const converted = totals.converted ?? null
  if (converted?.status === 'COMPLETE' && converted.amount !== null) return false
  return totals.homogeneous && Boolean(totals.homogeneousCurrency)
}

/**
 * The one explanation a block of figures owes when several of them are a foreign
 * currency without a quotation: the gaps of all of them, each pair once, under
 * the status of the first. `null` when none is in that situation, so a block
 * says it once instead of once per figure.
 */
export function sharedMissingRate(...totals: CurrencyTotals[]): ConvertedTotal | null {
  const gaps = totals
    .filter(isForeignUnconverted)
    .map((entry) => entry.converted ?? null)
    .filter((converted): converted is ConvertedTotal => converted !== null)
  if (gaps.length === 0) return null
  const seen = new Set<string>()
  const missing = gaps
    .flatMap((converted) => converted.missing)
    .filter((gap) => {
      const key = `${gap.from}|${gap.to}|${gap.fromDate}|${gap.toDate}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  return { ...gaps[0], missing }
}
