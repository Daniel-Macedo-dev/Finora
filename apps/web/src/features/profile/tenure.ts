/** The account's opening day on the person's own calendar, as YYYY-MM-DD. */
export function localIsoDate(timestamp: string): string {
  const date = new Date(timestamp)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

/**
 * How long the account has existed, in whole calendar months. A month closes
 * on the same day number, or on the last day of a month too short to have it.
 */
export function timeAsMember(createdAt: string, now: Date): string {
  const start = new Date(createdAt)
  const startDay = new Date(start.getFullYear(), start.getMonth(), start.getDate())
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  if (today <= startDay) return 'Começou hoje'

  const lastDayOfMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate()
  const monthStillOpen = today.getDate() < startDay.getDate() && today.getDate() < lastDayOfMonth
  const total =
    (today.getFullYear() - startDay.getFullYear()) * 12 +
    (today.getMonth() - startDay.getMonth()) -
    (monthStillOpen ? 1 : 0)
  if (total < 1) return 'Menos de 1 mês'

  const years = Math.floor(total / 12)
  const months = total % 12
  return [years > 0 && plural(years, 'ano', 'anos'), months > 0 && plural(months, 'mês', 'meses')]
    .filter(Boolean)
    .join(' e ')
}
