import type { CurrencyCode } from '../../lib/money'
import type { ForecastCurrencySummary, ForecastEvent } from '../forecast/types'

/** The first slice of the statement: this many days back and ahead of today. */
export const SPAN_DAYS = 30

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado']

const utc = (iso: string) => new Date(`${iso}T00:00:00Z`)

/** Calendar arithmetic on ISO days; never money. */
export function addDays(iso: string, days: number): string {
  const date = utc(iso)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export const dayMonth = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
export const monthShort = (iso: string) => MONTHS[Number(iso.slice(5, 7)) - 1]
export const weekday = (iso: string) => WEEKDAYS[utc(iso).getUTCDay()]

/** Identity of the bill behind a line, whatever day the line is on. */
export function billKey(event: ForecastEvent): string {
  return event.source === 'CARD_INVOICE'
    ? `invoice-${event.invoiceId}`
    : `occurrence-${event.commitmentId}-${event.scheduledDate ?? event.date}`
}

/**
 * Whether a line waits for an answer. Everything here is the API's word: an
 * offline copy saved before these fields existed simply asks nothing.
 */
export function isWaiting(event: ForecastEvent): boolean {
  if (event.source === 'ACTUAL_TRANSACTION') return false
  const identified =
    event.source === 'CARD_INVOICE'
      ? event.invoiceId != null && event.creditCardId != null
      : event.commitmentId != null && !!event.scheduledDate
  if (!identified) return false
  return event.dueStatus === 'LATE' || event.dueStatus === 'DUE_TODAY' || event.likelyRecorded === true
}

/** The waiting bills, one per bill (installments of one purchase ask once). */
export function waitingBills(events: ForecastEvent[]): Map<string, ForecastEvent> {
  const bills = new Map<string, ForecastEvent>()
  for (const event of events) {
    if (isWaiting(event) && !bills.has(billKey(event))) bills.set(billKey(event), event)
  }
  return bills
}

/**
 * The closing balance the API gave for a day: the one after the last event up
 * to it, or the opening balance when nothing moves. It is read, never summed.
 */
export function balanceOn(
  summary: ForecastCurrencySummary,
  events: ForecastEvent[],
  day: string,
): number {
  let balance = summary.openingBalance
  for (const event of events) {
    if (event.date > day) break
    if (event.currency === summary.currency && event.balanceAfter != null) balance = event.balanceAfter
  }
  return balance
}

export interface BalanceStretch {
  from: string
  to: string
  balance: number
}

/**
 * The days from `from` to `to` cut where the closing balance changes. Every
 * value is one the API gave; only the days are walked here.
 */
export function balanceStretches(
  summary: ForecastCurrencySummary,
  events: ForecastEvent[],
  from: string,
  to: string,
): BalanceStretch[] {
  const stretches: BalanceStretch[] = [{ from, to, balance: balanceOn(summary, events, from) }]
  const days = events.filter((event) => event.date > from && event.date <= to).map((event) => event.date)
  for (const day of new Set(days)) {
    const balance = balanceOn(summary, events, day)
    const last = stretches[stretches.length - 1]
    if (balance === last.balance) continue
    last.to = addDays(day, -1)
    stretches.push({ from: day, to, balance })
  }
  return stretches
}

export function isProvisionalOn(summary: ForecastCurrencySummary, day: string): boolean {
  return summary.provisionalFrom != null && day >= summary.provisionalFrom
}

/** "da libra", "do euro": the currency as it reads after "a cotação". */
export const CURRENCY_OF: Record<CurrencyCode, string> = {
  BRL: 'do real',
  USD: 'do dólar',
  EUR: 'do euro',
  GBP: 'da libra',
  CAD: 'do dólar canadense',
  AUD: 'do dólar australiano',
  CHF: 'do franco suíço',
  JPY: 'do iene',
}

export const IN_CURRENCY: Record<CurrencyCode, string> = {
  BRL: 'em reais',
  USD: 'em dólares',
  EUR: 'em euros',
  GBP: 'em libras',
  CAD: 'em dólares canadenses',
  AUD: 'em dólares australianos',
  CHF: 'em francos suíços',
  JPY: 'em ienes',
}
