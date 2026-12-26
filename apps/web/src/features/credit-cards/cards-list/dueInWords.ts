/** ISO dates are split as text: a due date is a day on the wall calendar, not an instant. */
function dayNumber(iso: string): number {
  const [year, month, day] = iso.split('-').map(Number)
  return Date.UTC(year, month - 1, day) / 86_400_000
}

/** How far a due date is from today, in words said beside the calendar date. */
export function dueInWords(dueDate: string, today: string): string {
  const days = dayNumber(dueDate) - dayNumber(today)
  if (days === 0) return 'Vence hoje'
  if (days === 1) return 'Vence amanhã'
  if (days > 1) return `Vence em ${days} dias`
  return days === -1 ? 'Venceu há 1 dia' : `Venceu há ${-days} dias`
}
