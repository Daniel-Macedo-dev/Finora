import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import Money from '../../components/Money'
import { formatDate, formatMonth } from '../../lib/format'
import EventAmount from './EventAmount'
import { groupEventsByMonth, type MonthGroup, type SeriesRow } from './eventGroups'
import { FORECAST_SOURCE_LABELS, type ForecastEvent } from './types'

const dayMonth = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  timeZone: 'UTC',
})

/** "05/08": the month and the year are already in the heading above the row. */
function formatDayMonth(isoDate: string): string {
  const parsed = new Date(`${isoDate}T00:00:00Z`)
  return Number.isNaN(parsed.getTime()) ? formatDate(isoDate) : dayMonth.format(parsed)
}

function eventRoute(event: ForecastEvent): string | null {
  if (event.invoiceId !== null && event.creditCardId !== null) {
    return `/credit-cards/${event.creditCardId}/invoices/${event.invoiceId}`
  }
  if (event.creditCardId !== null) {
    return `/credit-cards/${event.creditCardId}`
  }
  if (event.commitmentId !== null) {
    return '/commitments'
  }
  if (event.transactionId !== null) {
    return '/transactions'
  }
  return null
}

/** Where the money comes from: source, account and whether it is outside every balance. */
function sourceText(event: ForecastEvent): string {
  return [
    FORECAST_SOURCE_LABELS[event.source],
    event.accountName,
    event.unassigned ? 'sem conta definida' : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

function monthLabel(group: MonthGroup): string {
  if (!group.month) return 'Sem data'
  const label = formatMonth(group.month)
  return label.charAt(0).toUpperCase() + label.slice(1)
}

function EventRow({ event }: { event: ForecastEvent }) {
  const route = eventRoute(event)
  const source = sourceText(event)
  return (
    <li className="forecast-event">
      <span className="forecast-event-title">
        {route ? (
          <Link to={route} className="forecast-event-link">
            {event.description}
          </Link>
        ) : (
          <span className="forecast-event-text">{event.description}</span>
        )}
      </span>
      <span className="forecast-event-meta">
        <time className="forecast-event-date" dateTime={event.date}>
          {formatDayMonth(event.date)}
        </time>
        <span className="forecast-event-source" title={source}>
          {source}
        </span>
      </span>
      <span className="forecast-event-amount">
        <EventAmount amount={event.amount} currency={event.currency} />
      </span>
      {event.balanceAfter !== null && (
        <span className="forecast-event-balance">
          saldo <Money value={event.balanceAfter} currency={event.currency} />
        </span>
      )}
    </li>
  )
}

function SeriesItem({
  series,
  open,
  onToggle,
}: {
  series: SeriesRow
  open: boolean
  onToggle: () => void
}) {
  const listId = useId()
  const { first, last, events } = series
  const count = events.length
  const source = sourceText(first)
  const range =
    first.date === last.date
      ? formatDayMonth(first.date)
      : `${formatDayMonth(first.date)} – ${formatDayMonth(last.date)}`
  return (
    <li className="forecast-series">
      <div className="forecast-event forecast-event-series">
        <span className="forecast-event-title">
          <button
            type="button"
            className="forecast-series-toggle"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            onClick={onToggle}
          >
            <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" className="forecast-chevron" />
            <span className="forecast-series-name">{first.description}</span>
            {/* The count and the dates are part of the name ("Faxina semanal ×4, 4 ocorrências, 04/12 – 25/12"). */}{' '}
            <span className="forecast-series-count">×{count}</span>
            <span className="visually-hidden">
              , {count} ocorrências, {range}
            </span>
          </button>
        </span>
        <span className="forecast-event-meta">
          <span className="forecast-event-date">{range}</span>
          <span className="forecast-event-source" title={source}>
            {source}
          </span>
        </span>
        <span className="forecast-event-amount">
          <EventAmount amount={first.amount} currency={first.currency} />
          <span className="forecast-event-each">cada</span>
        </span>
      </div>
      {open && (
        <ul id={listId} className="forecast-series-events" aria-label={`${first.description}: ocorrências, ${range}`}>
          {events.map((event, index) => (
            <EventRow key={`${event.date}-${index}`} event={event} />
          ))}
        </ul>
      )}
    </li>
  )
}

/**
 * The projected events, month by month. A month heading stays at the top while its
 * rows scroll. A recurring event that repeats inside a month is one row with a
 * count that opens into its occurrences. Nothing here adds amounts together: a
 * count is a number of rows, and every amount is one the API sent for one event.
 */
export default function EventTimeline({ events }: { events: ForecastEvent[] }) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const groups = groupEventsByMonth(events)

  function toggle(key: string) {
    setOpen((current) => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }

  return (
    <div className="forecast-timeline">
      {groups.map((group) => {
        const headingId = `forecast-month-${group.month || 'sem-data'}`
        return (
          <div key={group.month || 'sem-data'} className="forecast-month">
            <h3 id={headingId} className="forecast-month-heading">
              <span>{monthLabel(group)}</span>
              <span className="forecast-month-count">
                {group.eventCount} {group.eventCount === 1 ? 'evento' : 'eventos'}
              </span>
            </h3>
            <ul className="forecast-month-rows" aria-labelledby={headingId}>
              {group.rows.map((row) =>
                row.kind === 'series' ? (
                  <SeriesItem
                    key={row.key}
                    series={row}
                    open={open.has(row.key)}
                    onToggle={() => toggle(row.key)}
                  />
                ) : (
                  <EventRow key={row.key} event={row.event} />
                ),
              )}
            </ul>
          </div>
        )
      })}
    </div>
  )
}
