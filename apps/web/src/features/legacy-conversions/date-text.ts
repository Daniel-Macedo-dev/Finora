/**
 * pt-BR reading and writing of dates and months typed as text (`dd/mm/aaaa`,
 * `mm/aaaa`). A native `type="date"` or `type="month"` shows `mm/dd/yyyy` in a
 * browser that is not set to pt-BR, so the filters and the wizard use a text
 * field. The value exchanged with the page and the API stays ISO (`yyyy-MM-dd`,
 * `yyyy-MM`).
 */

export type DateTextKind = 'date' | 'month'

export const DATE_TEXT_PLACEHOLDERS: Record<DateTextKind, string> = {
  date: 'dd/mm/aaaa',
  month: 'mm/aaaa',
}

export const DATE_TEXT_ERRORS: Record<DateTextKind, string> = {
  date: 'Use dd/mm/aaaa.',
  month: 'Use mm/aaaa.',
}

function pad(value: number, size: number): string {
  return String(value).padStart(size, '0')
}

function parseDate(raw: string): string | null {
  const text = raw.trim()
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text)
  const br = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text)
  let year: number
  let month: number
  let day: number
  if (iso) {
    year = Number(iso[1])
    month = Number(iso[2])
    day = Number(iso[3])
  } else if (br) {
    day = Number(br[1])
    month = Number(br[2])
    year = Number(br[3])
  } else {
    return null
  }
  const date = new Date(Date.UTC(year, month - 1, day))
  const real =
    year >= 1000 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  return real ? `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}` : null
}

function parseMonth(raw: string): string | null {
  const text = raw.trim()
  const iso = /^(\d{4})-(\d{1,2})$/.exec(text)
  const br = /^(\d{1,2})[/.-](\d{4})$/.exec(text)
  let year: number
  let month: number
  if (iso) {
    year = Number(iso[1])
    month = Number(iso[2])
  } else if (br) {
    month = Number(br[1])
    year = Number(br[2])
  } else {
    return null
  }
  return year >= 1000 && month >= 1 && month <= 12 ? `${pad(year, 4)}-${pad(month, 2)}` : null
}

/** Reads what a person typed into an ISO value; null when it is not a real date or month. */
export function parseDateText(kind: DateTextKind, raw: string): string | null {
  return kind === 'date' ? parseDate(raw) : parseMonth(raw)
}

/** Writes an ISO value the pt-BR way; an empty or malformed value reads as an empty field. */
export function formatDateText(kind: DateTextKind, iso: string): string {
  if (kind === 'date') {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
    return match ? `${match[3]}/${match[2]}/${match[1]}` : ''
  }
  const match = /^(\d{4})-(\d{2})$/.exec(iso)
  return match ? `${match[2]}/${match[1]}` : ''
}
