/** What the answer line, the chart and the ledger share. No money is computed here. */

/** The id of a month's heading, where the chart sends the person. */
export function monthHeadingId(month: string): string {
  return `forecast-month-${month || 'sem-data'}`
}

/** Balances from `provisionalFrom` on are provisional; older offline copies lack it. ISO dates sort as text. */
export function isProvisionalOn(provisionalFrom: string | null | undefined, date: string): boolean {
  return provisionalFrom != null && date >= provisionalFrom
}
