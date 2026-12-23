/** What the answer line, the chart and the ledger share. No money is computed here. */

import type { ForecastCurrencySummary, ForecastEvent } from './types'

/**
 * The words for the rows where the balance is lowest and where it first goes
 * below zero: in each case the first event, in the API's order, that matches the
 * summary's date and balance. No match, no mark. An opening balance already below
 * zero did not turn negative on a row.
 */
export function balanceMarks(
  events: ForecastEvent[],
  summary?: ForecastCurrencySummary,
): ReadonlyMap<ForecastEvent, string> {
  const marks = new Map<ForecastEvent, string>()
  if (!summary) return marks
  const turns =
    summary.openingBalance < 0
      ? undefined
      : events.find(
          (event) =>
            event.date === summary.firstNegativeDate && event.balanceAfter !== null && event.balanceAfter < 0,
        )
  const lowest = events.find(
    (event) => event.date === summary.lowestBalanceDate && event.balanceAfter === summary.lowestBalance,
  )
  if (turns) marks.set(turns, 'primeiro saldo negativo')
  if (lowest) marks.set(lowest, lowest === turns ? 'menor saldo, primeiro negativo' : 'menor saldo')
  return marks
}

/** The id of a month's heading, where the chart sends the person. */
export function monthHeadingId(month: string): string {
  return `forecast-month-${month || 'sem-data'}`
}

/** Balances from `provisionalFrom` on are provisional; older offline copies lack it. ISO dates sort as text. */
export function isProvisionalOn(provisionalFrom: string | null | undefined, date: string): boolean {
  return provisionalFrom != null && date >= provisionalFrom
}
