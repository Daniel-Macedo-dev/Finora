/**
 * Dates and months typed as text, the way a pt-BR reader writes them
 * (`dd/mm/aaaa`, `mm/aaaa`). The native date controls follow the browser's
 * locale instead of the page's, so they can show `mm/dd/yyyy`. What travels to
 * the API stays ISO (`yyyy-MM-dd`, `yyyy-MM`).
 */

export type DateTextKind = 'date' | 'month'

/** Before this year it is a typo, not a date. */
const FIRST_YEAR = 1900

/**
 * A slash right after a one-digit day or month: the person writes the date
 * their own way (`5/3/2025`, `5/06/2029`).
 */
const SHORT_PART: Record<DateTextKind, RegExp> = {
  date: /^(\d|\d{1,2}\/\d)\//,
  month: /^\d\//,
}

/**
 * What the field holds after a keystroke or a paste. A text with `-`, `.` or a
 * one-digit part is left as written; any other keeps its digits, with the
 * slashes laid again.
 */
export function maskDateText(raw: string, kind: DateTextKind = 'date'): string {
  const text = raw.trim()
  if (/[-.]/.test(text) || SHORT_PART[kind].test(text)) return text
  const digits = text.replace(/\D/g, '').slice(0, kind === 'date' ? 8 : 6)
  const parts =
    kind === 'date'
      ? [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)]
      : [digits.slice(0, 2), digits.slice(2)]
  return parts.filter(Boolean).join('/')
}

/** Writes an ISO value the pt-BR way; anything else reads as an empty field. */
export function isoToDateText(iso: string, kind: DateTextKind = 'date'): string {
  if (kind === 'month') {
    const match = /^(\d{4})-(\d{2})$/.exec(iso)
    return match ? `${match[2]}/${match[1]}` : ''
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return match ? `${match[3]}/${match[2]}/${match[1]}` : ''
}

const pad = (value: number) => String(value).padStart(2, '0')

/**
 * Reads a typed text into an ISO value: day first with `/`, `-` or `.`, or ISO
 * itself. Null when it is incomplete, not a real day or month, or before 1900.
 */
export function dateTextToIso(text: string, kind: DateTextKind = 'date'): string | null {
  const typed = text.trim()
  let parts: [year: string, month: string, day: string]
  if (kind === 'month') {
    const iso = /^(\d{4})-(\d{1,2})$/.exec(typed)
    const br = /^(\d{1,2})[/.-](\d{4})$/.exec(typed)
    if (iso) parts = [iso[1], iso[2], '1']
    else if (br) parts = [br[2], br[1], '1']
    else return null
  } else {
    const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(typed)
    const br = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(typed)
    if (iso) parts = [iso[1], iso[2], iso[3]]
    else if (br) parts = [br[3], br[2], br[1]]
    else return null
  }
  const [year, month, day] = parts.map(Number)
  // A day or month that does not exist rolls over into another one.
  const probe = new Date(Date.UTC(year, month - 1, day))
  const real =
    year >= FIRST_YEAR &&
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  if (!real) return null
  return kind === 'month' ? `${year}-${pad(month)}` : `${year}-${pad(month)}-${pad(day)}`
}
