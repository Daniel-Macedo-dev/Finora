import { formatMonth } from '../../lib/format'

/** "2026-03" for month 3 of 2026, the key `formatMonth` reads. */
export function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`
}

/** "março", without the year, for running text. */
export function monthName(year: number, month: number): string {
  return formatMonth(monthKey(year, month)).replace(/ de \d{4}$/, '')
}
