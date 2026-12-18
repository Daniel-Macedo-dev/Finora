import type { ForecastEvent, ForecastSource } from './types'

/** Sources that come from a recurring definition: the only ones that repeat in a month. */
const RECURRING_SOURCES: ReadonlySet<ForecastSource> = new Set<ForecastSource>([
  'RECURRING_ACCOUNT_OCCURRENCE',
  'PROJECTED_RECURRING_CARD_PURCHASE',
])

/** One event of the API, shown on a row of its own. */
export interface SingleRow {
  kind: 'event'
  key: string
  event: ForecastEvent
}

/**
 * The same recurring event repeated inside one month: same title, same source,
 * same recurring definition, same account and the same amount. It is shown as one
 * row with a count that opens into the individual events. No amount is added up:
 * every number on screen is one the API sent for one event.
 */
export interface SeriesRow {
  kind: 'series'
  key: string
  /** The first occurrence: its title, source and amount stand for the series. */
  first: ForecastEvent
  /** The last occurrence. */
  last: ForecastEvent
  /** Every occurrence, in the order the API sent them (at least two). */
  events: ForecastEvent[]
}

export type TimelineRow = SingleRow | SeriesRow

export interface MonthGroup {
  /** `yyyy-MM`, or `''` for events whose date is not a date. */
  month: string
  /** How many events the month holds (a series counts every occurrence). */
  eventCount: number
  rows: TimelineRow[]
}

const MONTH_KEY = /^(\d{4}-\d{2})-\d{2}/

/** The month an event belongs to; `''` when its date cannot be read. */
export function monthOf(event: ForecastEvent): string {
  return event.date.match(MONTH_KEY)?.[1] ?? ''
}

/** Events that read as the same repetition share this key. */
function seriesKey(event: ForecastEvent): string | null {
  if (!RECURRING_SOURCES.has(event.source)) return null
  return [
    event.source,
    event.commitmentId ?? '',
    event.description,
    event.currency,
    event.accountId ?? '',
    event.unassigned ? 'u' : 'a',
    event.amount,
  ].join('|')
}

/**
 * The events grouped by month, in calendar order, with repeated recurring events of
 * a month collapsed into one series row placed where its first occurrence was.
 * Inside a month the API's order is kept.
 */
export function groupEventsByMonth(events: ForecastEvent[]): MonthGroup[] {
  const byMonth = new Map<string, ForecastEvent[]>()
  for (const event of events) {
    const month = monthOf(event)
    const list = byMonth.get(month)
    if (list) list.push(event)
    else byMonth.set(month, [event])
  }

  // `yyyy-MM` sorts as text; the unreadable ones go last.
  const months = [...byMonth.keys()].sort((a, b) => {
    if (a === b) return 0
    if (a === '') return 1
    if (b === '') return -1
    return a < b ? -1 : 1
  })

  return months.map((month) => {
    const inMonth = byMonth.get(month) ?? []
    const repeats = new Map<string, ForecastEvent[]>()
    for (const event of inMonth) {
      const key = seriesKey(event)
      if (key === null) continue
      const list = repeats.get(key)
      if (list) list.push(event)
      else repeats.set(key, [event])
    }

    const rows: TimelineRow[] = []
    const emitted = new Set<string>()
    inMonth.forEach((event, index) => {
      const key = seriesKey(event)
      const same = key === null ? undefined : repeats.get(key)
      if (key !== null && same && same.length > 1) {
        if (emitted.has(key)) return
        emitted.add(key)
        rows.push({
          kind: 'series',
          key: `${month}|${key}`,
          first: same[0],
          last: same[same.length - 1],
          events: same,
        })
        return
      }
      rows.push({ kind: 'event', key: `${month}|${index}|${event.date}|${event.description}`, event })
    })

    return { month, eventCount: inMonth.length, rows }
  })
}
