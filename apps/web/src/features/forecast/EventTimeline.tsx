import { useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import Money from '../../components/Money'
import { formatDate, formatMonth } from '../../lib/format'
import EventAmount from './EventAmount'
import { groupEventsByMonth, type SeriesRow, type TimelineRow } from './eventGroups'
import { balanceMarks, isProvisionalOn, monthHeadingId } from './ledger'
import {
  FORECAST_SOURCE_LABELS,
  type ForecastCurrencySummary,
  type ForecastEvent,
  type ForecastMonth,
  type ForecastSource,
} from './types'
import type { Account } from '../shared/types'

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

/** A projected recurring entry is what this page is made of: its rows write no source. */
const SILENT_SOURCE: ForecastSource = 'RECURRING_ACCOUNT_OCCURRENCE'

/** What a row has to say about where the money comes from. */
function sourceText(event: ForecastEvent, namesAccount: boolean): string {
  return [
    event.source === SILENT_SOURCE ? null : FORECAST_SOURCE_LABELS[event.source],
    namesAccount ? event.accountName : null,
    event.unassigned ? 'sem conta definida' : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * How the list says whose money it is. With two accounts or more in it, each row
 * names its own. With one, no row does: the line at the top names it, unless the
 * person has no other open account to mistake it for. A filtered account is
 * named by the filter. That line also says what a row without a source is.
 */
function listNaming(events: ForecastEvent[], filteredAccountId: number | null, openAccounts?: Account[]) {
  const accounts = new Map<number, string | null>()
  for (const event of events) {
    if (event.accountId !== null) accounts.set(event.accountId, event.accountName)
  }
  const unfiltered = filteredAccountId === null
  const [only] = accounts.size === 1 ? accounts : []
  // Without the accounts list there is no telling, so the name is said.
  const named = unfiltered && only && (openAccounts?.some((account) => account.id !== only[0]) ?? true)
  const note = [
    named && `Tudo em ${only[1]}${events.some((event) => event.unassigned) ? ', salvo o que está sem conta definida' : ''}.`,
    events.some((event) => event.source === SILENT_SOURCE) &&
      'Linha sem origem escrita é a previsão de um recorrente, não um lançamento.',
  ]
    .filter(Boolean)
    .join(' ')
  return { namesAccount: unfiltered && accounts.size > 1, note }
}

function monthLabel(month: string): string {
  if (!month) return 'Sem data'
  const label = formatMonth(month)
  return label.charAt(0).toUpperCase() + label.slice(1)
}

/** The late rows listed above that fall in one month. */
interface LateRows {
  count: number
  /** Money coming in is not a late bill: the rows are then worded as entries. */
  income: boolean
}

function lateAbove({ count, income }: LateRows): string {
  const one = count === 1
  if (income) return `${count} ${one ? 'lançamento atrasado' : 'lançamentos atrasados'} acima`
  return `${count} ${one ? 'atrasada' : 'atrasadas'} acima`
}

/**
 * "6 eventos, mais 3 atrasadas acima": the rows under a month and, apart, the
 * late ones listed above that the month's sums also include. Counts of rows only.
 */
function monthCount(rows = 0, above?: LateRows): string | null {
  const late = above ? lateAbove(above) : null
  if (!rows) return late
  const own = `${rows} ${rows === 1 ? 'evento' : 'eventos'}`
  return late ? `${own}, mais ${late}` : own
}

/** The word on a row or month heading: the ledger's one line says it to the eye. */
function ProvisionalWord() {
  return (
    <>
      {' '}
      <span className="visually-hidden">provisório</span>
    </>
  )
}

/** Said once, where the provisional balances start: from when, and why. */
function ProvisionalLine({ as: Tag, from }: { as: 'p' | 'li'; from: string }) {
  return (
    <Tag className="forecast-provisional-note">
      Saldos provisórios a partir de {formatDayMonth(from)}: um item com <span>“já lançado?”</span> pode estar
      contado duas vezes.
    </Tag>
  )
}

/** An equal entry may already record the bill: the reason a balance is provisional. */
function AlreadyRecorded() {
  return <span className="forecast-event-ask forecast-provisional">já lançado?</span>
}

/**
 * The same words inside a link or button, so its box (and focus ring) spans the
 * whole name column. They describe the control and stay out of its name.
 */
function AlreadyRecordedInside({ id }: { id: string }) {
  return (
    <span id={id} className="forecast-event-askbox" aria-hidden="true">
      <AlreadyRecorded />
    </span>
  )
}

function EventRow({
  event,
  provisionalFrom,
  namesAccount,
  mark,
}: {
  event: ForecastEvent
  provisionalFrom?: string | null
  namesAccount: boolean
  /** Takes the place of the word "saldo" on the row of the lowest or first negative balance. */
  mark?: string
}) {
  const route = eventRoute(event)
  const source = sourceText(event, namesAccount)
  const balance = event.balanceAfter
  const negative = balance !== null && balance < 0
  const provisional = balance !== null && isProvisionalOn(provisionalFrom, event.date)
  const askId = useId()
  return (
    <li className="forecast-event" data-single={!source && balance === null ? '' : undefined}>
      <span className="forecast-event-title" data-fill={route ? '' : undefined}>
        {route ? (
          <Link
            to={route}
            className="forecast-event-link"
            aria-describedby={event.likelyRecorded ? askId : undefined}
          >
            {event.description}
            {event.likelyRecorded && <AlreadyRecordedInside id={askId} />}
          </Link>
        ) : (
          <>
            <span className="forecast-event-text">{event.description}</span>
            {event.likelyRecorded && <AlreadyRecorded />}
          </>
        )}
      </span>
      <span className="forecast-event-meta">
        {/* A late bill counts today, but the date on its row is the one it was due. */}
        {event.dueStatus === 'LATE' && event.dueDate ? (
          <time className="forecast-event-date forecast-event-late" dateTime={event.dueDate}>
            venceu {formatDayMonth(event.dueDate)}
          </time>
        ) : (
          <time className="forecast-event-date" dateTime={event.date}>
            {formatDayMonth(event.date)}
          </time>
        )}
        {source && <span className="forecast-event-source">{source}</span>}
      </span>
      <span className="forecast-event-amount">
        <EventAmount amount={event.amount} currency={event.currency} />
      </span>
      {balance !== null && (
        <span className={`forecast-event-balance${negative ? ' forecast-negative' : ''}`}>
          <span>
            {mark ? <span className="forecast-event-mark">{mark}</span> : 'saldo'}{' '}
            <Money value={balance} currency={event.currency} />
          </span>
          {/* A mark that says "negativo" is not followed by the word again. */}
          {negative && !mark?.includes('negativo') && (
            <span className="forecast-balance-words">
              <span className="forecast-negative">negativo</span>
            </span>
          )}
          {provisional && <ProvisionalWord />}
        </span>
      )}
    </li>
  )
}

function SeriesItem({
  series,
  open,
  onToggle,
  provisionalFrom,
  namesAccount,
  marks,
}: {
  series: SeriesRow
  open: boolean
  onToggle: () => void
  provisionalFrom?: string | null
  namesAccount: boolean
  marks: ReadonlyMap<ForecastEvent, string>
}) {
  const listId = useId()
  const { first, last, events } = series
  const source = sourceText(first, namesAccount)
  const count = events.length
  const askId = useId()
  const asks = events.some((event) => event.likelyRecorded)
  const range =
    first.date === last.date
      ? formatDayMonth(first.date)
      : `${formatDayMonth(first.date)} – ${formatDayMonth(last.date)}`
  // Closed, the row carries its occurrences' marks; open, each is on its own row.
  const marked = open ? [] : events.filter((event) => marks.has(event))
  const negativeMark = marked.some((event) => event.balanceAfter !== null && event.balanceAfter < 0)
  return (
    <li className="forecast-series">
      {/* It has no balance: without a source or a mark there is nothing for a second line. */}
      <div className="forecast-event forecast-event-series" data-single={source || marked.length ? undefined : ''}>
        <span className="forecast-event-title" data-fill="">
          <button
            type="button"
            className="forecast-series-toggle"
            data-ask={asks ? '' : undefined}
            aria-describedby={asks ? askId : undefined}
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            onClick={onToggle}
          >
            <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" className="forecast-chevron" />
            <span className="forecast-series-name">{first.description}</span>{' '}
            {/* Until when it goes: the month closes after its last date, which may be below other rows. */}
            <span className="forecast-series-count">
              {count} vezes, até {formatDayMonth(last.date)}
            </span>
            {asks && <AlreadyRecordedInside id={askId} />}
          </button>
        </span>
        <span className="forecast-event-meta">
          <span className="forecast-event-date">{range}</span>
          {source && <span className="forecast-event-source">{source}</span>}
        </span>
        <span className="forecast-event-amount">
          <EventAmount amount={first.amount} currency={first.currency} />
          <span className="forecast-event-each">cada</span>
        </span>
        {marked.length > 0 && (
          <span className={`forecast-event-balance${negativeMark ? ' forecast-negative' : ''}`}>
            {marked.map((event, index) => (
              <span key={index} className="forecast-event-mark">
                {index > 0 && '· '}
                {marks.get(event)} em {formatDayMonth(event.date)}
              </span>
            ))}
          </span>
        )}
      </div>
      {open && (
        <ul id={listId} className="forecast-series-events" aria-label={`${first.description}: ocorrências, ${range}`}>
          {events.map((event, index) => (
            <EventRow
              key={`${event.date}-${index}`}
              event={event}
              provisionalFrom={provisionalFrom}
              namesAccount={namesAccount}
              mark={marks.get(event)}
            />
          ))}
        </ul>
      )}
    </li>
  )
}

/** The month's own figures, as the API sent them, in the columns of the rows below. */
function MonthFigures({ figures, summary }: { figures: ForecastMonth; summary: ForecastCurrencySummary }) {
  const { currency, provisionalFrom } = summary
  const negative = figures.endBalance < 0
  // The month closes on or after the first provisional date.
  const provisional = provisionalFrom != null && figures.month >= provisionalFrom.slice(0, 7)
  return (
    <>
      <span className="forecast-month-figure" data-col="in">
        <span>
          entradas <Money value={figures.inflows} currency={currency} />
        </span>
      </span>
      <span className="forecast-month-figure" data-col="out">
        <span>
          saídas <Money value={figures.outflows} currency={currency} />
        </span>
      </span>
      <span className={`forecast-month-figure${negative ? ' forecast-negative' : ''}`} data-col="end">
        <span>
          saldo ao fim <Money value={figures.endBalance} currency={currency} />
        </span>
        {negative && (
          <span className="forecast-balance-words">
            <span className="forecast-negative">negativo</span>
          </span>
        )}
        {provisional && <ProvisionalWord />}
      </span>
    </>
  )
}

/**
 * A group's rows with the provisional line before the one at `at`. Before the
 * first one it is not a list item: it goes above the group's heading.
 */
function withLine(rows: ReactNode[], at: number | undefined, from: string | null | undefined): ReactNode[] {
  if (!at || !from) return rows
  return [...rows.slice(0, at), <ProvisionalLine key="provisional" as="li" from={from} />, ...rows.slice(at)]
}

/**
 * The late events, first and apart. The count and the total are the API's, and
 * they cover only money going out: without them the heading claims no bill.
 */
function LateGroup({
  events,
  summary,
  namesAccount,
  marks,
  lineAt,
}: {
  events: ForecastEvent[]
  summary?: ForecastCurrencySummary
  namesAccount: boolean
  marks: ReadonlyMap<ForecastEvent, string>
  /** The row the provisional line goes before, when it falls in this group. */
  lineAt?: number
}) {
  const count = summary?.lateCount
  const total = summary?.lateTotal
  const from = summary?.provisionalFrom
  const rows = events.map((event, index) => (
    <EventRow
      key={`${event.dueDate}|${index}|${event.description}`}
      event={event}
      provisionalFrom={from}
      namesAccount={namesAccount}
      mark={marks.get(event)}
    />
  ))
  return (
    <div className="forecast-month forecast-late">
      {lineAt === 0 && from && <ProvisionalLine as="p" from={from} />}
      <div className="forecast-month-heading forecast-late-heading">
        <h3 id="forecast-late-heading">
          {summary && count && total !== undefined ? (
            <>
              Atrasadas listadas: {count} · <Money value={Math.abs(total)} currency={summary.currency} />
            </>
          ) : (
            'Em atraso'
          )}
        </h3>
      </div>
      <ul className="forecast-month-rows" aria-labelledby="forecast-late-heading">
        {withLine(rows, lineAt, from)}
      </ul>
    </div>
  )
}

/**
 * The ledger of one currency: what is late, then month by month. A month heading
 * carries the month's figures and stays at the top while its rows scroll. A
 * recurring event that repeats inside a month is one row with a count that opens
 * into its occurrences. Nothing here adds amounts together: a count is a number
 * of rows, and every amount is one the API sent.
 */
export default function EventTimeline({
  events,
  summary,
  filteredAccountId,
  openAccounts,
}: {
  /** The events of one currency, in the order the API sent them. */
  events: ForecastEvent[]
  summary?: ForecastCurrencySummary
  filteredAccountId: number | null
  /** `undefined` while the accounts list is loading or could not be loaded. */
  openAccounts?: Account[]
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const { namesAccount, note } = listNaming(events, filteredAccountId, openAccounts)
  const marks = balanceMarks(events, summary)
  const late = events.filter((event) => event.dueStatus === 'LATE')
  // A late bill counts on `date`, so that month's figures include what is listed above.
  const lateByMonth = new Map<string, LateRows>()
  for (const event of late) {
    const month = event.date.slice(0, 7)
    const rows = lateByMonth.get(month)
    lateByMonth.set(month, {
      count: (rows?.count ?? 0) + 1,
      income: (rows?.income ?? false) || event.amount > 0,
    })
  }
  const groups = new Map(
    groupEventsByMonth(events.filter((event) => event.dueStatus !== 'LATE')).map((group) => [group.month, group]),
  )
  const figures = new Map((summary?.months ?? []).map((month) => [month.month, month]))
  // `yyyy-MM` sorts as text; events without a readable month go last.
  const months = [...new Set([...figures.keys(), ...groups.keys()])].sort((a, b) =>
    a === '' ? 1 : b === '' ? -1 : a.localeCompare(b),
  )

  // In the order on screen, the first row with an event (of a series, any of its
  // occurrences) on or after the date the balances become provisional.
  const from = summary?.provisionalFrom
  const starts = (event: ForecastEvent) => isProvisionalOn(from, event.date)
  const onScreen = [
    { group: 'late', rows: late.map((event) => [event]) },
    ...months.map((month) => ({
      group: month,
      rows: (groups.get(month)?.rows ?? []).map((item) => (item.kind === 'series' ? item.events : [item.event])),
    })),
  ]
  const startGroup = onScreen.find(({ rows }) => rows.some((row) => row.some(starts)))
  const lineAtIn = (group: string) =>
    startGroup?.group === group ? startGroup.rows.findIndex((row) => row.some(starts)) : undefined

  function toggle(key: string) {
    setOpen((current) => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }

  function row(item: TimelineRow) {
    return item.kind === 'series' ? (
      <SeriesItem
        key={item.key}
        series={item}
        open={open.has(item.key)}
        onToggle={() => toggle(item.key)}
        provisionalFrom={summary?.provisionalFrom}
        namesAccount={namesAccount}
        marks={marks}
      />
    ) : (
      <EventRow
        key={item.key}
        event={item.event}
        provisionalFrom={summary?.provisionalFrom}
        namesAccount={namesAccount}
        mark={marks.get(item.event)}
      />
    )
  }

  return (
    <div className="forecast-timeline">
      {note && <p className="forecast-list-note">{note}</p>}
      {late.length > 0 && (
        <LateGroup
          events={late}
          summary={summary}
          namesAccount={namesAccount}
          marks={marks}
          lineAt={lineAtIn('late')}
        />
      )}
      {months.map((month) => {
        const group = groups.get(month)
        const sums = figures.get(month)
        const headingId = monthHeadingId(month)
        const counted = monthCount(group?.eventCount, lateByMonth.get(month))
        const lineAt = lineAtIn(month)
        return (
          <div key={month || 'sem-data'} className="forecast-month">
            {/* Above the heading, not under it: the pinned heading never covers it. */}
            {lineAt === 0 && from && <ProvisionalLine as="p" from={from} />}
            {/* A heading with no rows under it is not pinned. */}
            <div className="forecast-month-heading" data-bare={group ? undefined : ''}>
              <h3 id={headingId} className="forecast-month-name" tabIndex={-1}>
                {monthLabel(month)}{' '}
                {counted && <span className="forecast-month-count">{counted}</span>}
              </h3>
              {sums && summary && <MonthFigures figures={sums} summary={summary} />}
            </div>
            {group && (
              <ul className="forecast-month-rows" aria-labelledby={headingId}>
                {withLine(group.rows.map(row), lineAt, from)}
              </ul>
            )}
          </div>
        )
      })}
    </div>
  )
}
