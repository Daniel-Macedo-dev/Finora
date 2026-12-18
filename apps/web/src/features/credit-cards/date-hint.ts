const longDate = new Intl.DateTimeFormat('pt-BR', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
})

/**
 * Hint under a native date field. `<input type="date">` shows the browser's own
 * order, so the hint spells the chosen day out, which no order can misread. It
 * never names a field order.
 */
export function dateHint(isoDate: string): string {
  const parsed = new Date(`${isoDate}T00:00:00Z`)
  if (!isoDate || Number.isNaN(parsed.getTime())) {
    return 'Escolha o dia'
  }
  return `Dia escolhido: ${longDate.format(parsed)}`
}
