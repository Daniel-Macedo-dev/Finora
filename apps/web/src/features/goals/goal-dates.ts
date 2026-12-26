/**
 * Calendar helpers of the goals page. Dates travel as ISO text (yyyy-MM-dd) and
 * are split as text, never through a time zone: a target date is a day on the
 * wall calendar, not an instant.
 */

/** A target this many days away, or fewer, is near. */
const NEAR_DAYS = 60

/**
 * How far the target date is, in plain words: days while it is near, complete
 * months beyond that. Calendar arithmetic on two dates and nothing else:
 * whether the goal is on pace is not said here, because the API sends no pace.
 */
export function untilTargetDate(targetIso: string, today: string): string | null {
  const [ty, tm, td] = targetIso.split('-').map(Number)
  const [cy, cm, cd] = today.split('-').map(Number)
  if ([ty, tm, td, cy, cm, cd].some((part) => !Number.isFinite(part))) {
    return null
  }
  if (targetIso < today) {
    return 'prazo encerrado'
  }
  const days = Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(cy, cm - 1, cd)) / 86_400_000)
  if (days > NEAR_DAYS) {
    const months = (ty - cy) * 12 + (tm - cm) - (td < cd ? 1 : 0)
    return months === 1 ? 'falta 1 mês' : `faltam ${months} meses`
  }
  if (days <= 0) {
    return 'vence hoje'
  }
  return days === 1 ? 'falta 1 dia' : `faltam ${days} dias`
}

/**
 * Over how many months the monthly amount is spread: calendar months from this
 * one to the target's, at least one. Mirrors the divisor of
 * `GoalService.suggestedMonthlyContribution` in the API; only the words use it,
 * the amount itself always comes from the server.
 */
export function contributionMonths(targetIso: string, today: string): number {
  const [ty, tm] = targetIso.split('-').map(Number)
  const [cy, cm] = today.split('-').map(Number)
  return Math.max((ty - cy) * 12 + (tm - cm), 1)
}

/**
 * Whether the calendar already calls for attention: the target date is gone, or
 * it is at most 60 days away. Says nothing about pace.
 */
export function targetUrgency(targetIso: string, today: string): 'past' | 'near' | null {
  if (targetIso < today) {
    return 'past'
  }
  const [ty, tm, td] = targetIso.split('-').map(Number)
  const [cy, cm, cd] = today.split('-').map(Number)
  const days = (Date.UTC(ty, tm - 1, td) - Date.UTC(cy, cm - 1, cd)) / 86_400_000
  return days <= NEAR_DAYS ? 'near' : null
}

/** Earliest target date first; no date goes last. */
export function compareTargetDates(a: string | null, b: string | null): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a < b ? -1 : 1
}

/** Keeps only digits and lays them out as dd/mm/aaaa while the person types. */
export function maskDate(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8)
  if (digits.length <= 2) {
    return digits
  }
  if (digits.length <= 4) {
    return `${digits.slice(0, 2)}/${digits.slice(2)}`
  }
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`
}

/** "2029-06-15" as "15/06/2029"; empty when there is no date. */
export function isoToBr(iso: string | null): string {
  const match = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null
  return match ? `${match[3]}/${match[2]}/${match[1]}` : ''
}

/** "15/06/2029" as "2029-06-15", or null when it is not a real calendar day. */
export function brToIso(text: string): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text.trim())
  if (!match) {
    return null
  }
  const day = Number(match[1])
  const month = Number(match[2])
  const year = Number(match[3])
  if (year < 1900 || month < 1 || month > 12) {
    return null
  }
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  if (day < 1 || day > daysInMonth) {
    return null
  }
  return `${match[3]}-${match[2]}-${match[1]}`
}
