export type ProgressTone = 'ok' | 'warn' | 'over'

/**
 * Presentation thresholds for a limit-style bar: amber from 80 %, red above
 * 100 %. The percentage itself always comes from the API; this only picks the
 * colour, and every colour is paired with a status sentence on the page.
 */
export function limitTone(percent: number | null): ProgressTone {
  if (percent === null) return 'ok'
  if (percent > 100) return 'over'
  if (percent >= 80) return 'warn'
  return 'ok'
}
