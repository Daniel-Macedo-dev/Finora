import { formatDate } from '../../lib/format'

const longDate = new Intl.DateTimeFormat('pt-BR', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

/**
 * Hint under a native date field. `<input type="date">` shows the browser's own
 * order (mm/dd/yyyy outside pt-BR), so the hint states the pt-BR order and
 * spells the chosen day out, which no order can misread.
 */
export function dateHint(isoDate: string): string {
  const parsed = new Date(`${isoDate}T00:00:00Z`)
  if (!isoDate || Number.isNaN(parsed.getTime())) {
    return 'Formato dd/mm/aaaa'
  }
  return `Formato dd/mm/aaaa: ${formatDate(isoDate)} (${longDate.format(parsed)})`
}
