import type { ExchangeRate } from './types'

/**
 * What "Cotações mais recentes" shows for one pair, taken from the newest rows of
 * the ledger. It picks and orders; it never computes: no conversion, no difference
 * between two rates, and the age and state of a quote are the API's.
 */
export interface PairSummary {
  /** "USD>BRL": the identity of the pair. */
  key: string
  from: ExchangeRate['from']
  to: ExchangeRate['to']
  /** The row with the newest `rateDate` of the pair. */
  latest: ExchangeRate
  /** The rates of the pair, as the API wrote them, oldest date first. */
  series: string[]
  /** The `rateDate` of the first point of `series`. */
  firstRateDate: string
}

/**
 * One summary per from→to pair present in `rows`, in the order the pairs first
 * appear (the list arrives newest first, so the pair with the newest quote leads).
 * `rateDate` is an ISO yyyy-MM-dd string, so comparing the strings is comparing
 * the dates.
 */
export function summarizePairs(rows: readonly ExchangeRate[]): PairSummary[] {
  const groups = new Map<string, ExchangeRate[]>()
  for (const row of rows) {
    const key = `${row.from}>${row.to}`
    const group = groups.get(key)
    if (group) {
      group.push(row)
    } else {
      groups.set(key, [row])
    }
  }
  return Array.from(groups, ([key, group]) => {
    const byDate = [...group].sort((a, b) => a.rateDate.localeCompare(b.rateDate))
    const latest = byDate[byDate.length - 1]
    return {
      key,
      from: latest.from,
      to: latest.to,
      latest,
      series: byDate.map((row) => row.rate),
      firstRateDate: byDate[0].rateDate,
    }
  })
}
