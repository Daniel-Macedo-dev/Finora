/**
 * Centralized pt-BR formatting of dates, months and percentages. Components
 * never build date strings by hand. Money is not formatted here: an amount
 * always carries its currency, so use `formatMoney` from `./money` (or the
 * `<Money>` component).
 */

const decimal = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 1,
})

const dateFormat = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'UTC' })

const monthFormat = new Intl.DateTimeFormat('pt-BR', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

/** Formats an ISO date string (yyyy-MM-dd) as dd/mm/yyyy. */
export function formatDate(isoDate: string | null | undefined): string {
  if (!isoDate) {
    return '—'
  }
  const parsed = new Date(`${isoDate}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) {
    return '—'
  }
  return dateFormat.format(parsed)
}

/** Formats a month key (yyyy-MM) as "julho de 2026". */
export function formatMonth(month: string | null | undefined): string {
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    return '—'
  }
  return monthFormat.format(new Date(`${month}-01T00:00:00Z`))
}

/** Formats a percentage value (already 0-100 scaled) with pt-BR separators. */
export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return '—'
  }
  return `${decimal.format(value)}%`
}

/**
 * Parses a typed percentage. A percentage has no thousands grouping, so one
 * comma or one dot is always the decimal separator ("1,5" and "1.5" are 1.5,
 * "1.500" is 1.5). Two separators, an exponent, hex or any other text give null.
 */
export function parsePercentInput(raw: string): number | null {
  const trimmed = raw.trim()
  if (!/^-?(\d+([.,]\d*)?|[.,]\d+)$/.test(trimmed)) {
    return null
  }
  const value = Number(trimmed.replace(',', '.'))
  return Number.isFinite(value) ? value : null
}
