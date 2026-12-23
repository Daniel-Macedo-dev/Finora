/** What the answer line, the chart and the ledger share. No money is computed here. */

import type { ForecastEvent } from './types'

export interface UsualAccount {
  id: number
  name: string
}

/**
 * The account of strictly more than half of the events that have one; `null` when
 * there is none, as in a tie. It counts events (each occurrence of a series is
 * one), never money.
 */
export function usualAccount(events: ForecastEvent[]): UsualAccount | null {
  const counts = new Map<number, number>()
  let withAccount = 0
  for (const event of events) {
    if (event.accountId === null) continue
    withAccount += 1
    counts.set(event.accountId, (counts.get(event.accountId) ?? 0) + 1)
  }
  for (const [id, count] of counts) {
    if (count * 2 <= withAccount) continue
    const name = events.find((event) => event.accountId === id)?.accountName
    return name ? { id, name } : null
  }
  return null
}

/** The id of a month's heading, where the chart sends the person. */
export function monthHeadingId(month: string): string {
  return `forecast-month-${month || 'sem-data'}`
}

/** Balances from `provisionalFrom` on are provisional; older offline copies lack it. ISO dates sort as text. */
export function isProvisionalOn(provisionalFrom: string | null | undefined, date: string): boolean {
  return provisionalFrom != null && date >= provisionalFrom
}
