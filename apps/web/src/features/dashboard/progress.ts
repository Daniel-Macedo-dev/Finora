export type ProgressTone = 'ok' | 'warn' | 'over'

/**
 * Colour of the budget summary bar, read only from what the API says.
 *
 * The backend decides when a budget is exceeded (spent reached its limit) and
 * when it is near it (the user's own alert threshold), so the client holds no
 * percentage cut-off of its own. Exceeded outranks near-the-limit; with neither,
 * the bar is neutral. Every colour is paired with a status sentence on the page.
 */
export function budgetTone(counts: { exceededCount: number; warningCount: number }): ProgressTone {
  if (counts.exceededCount > 0) return 'over'
  if (counts.warningCount > 0) return 'warn'
  return 'ok'
}
