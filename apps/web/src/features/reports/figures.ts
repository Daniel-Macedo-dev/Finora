import {
  currencyLabel,
  type AppliedRate,
  type ConvertedTotal,
  type CurrencyCode,
  type CurrencyTotals,
} from '../../lib/money'

/**
 * Display helpers for the annual report. Nothing here is a financial rule: they
 * pick which of the API's figures to show, de-duplicate what the API repeated and
 * format what it sent. Every amount, rate, stale flag and age comes from the server.
 */

/** A figure in the base currency, exactly as the API gave it. */
export interface BaseFigure {
  amount: number
  currency: CurrencyCode
}

/**
 * The base-currency figure of a total, or null when the API has none: either the
 * total was already in the base currency, or it converted completely. Same
 * reading as `CurrencyStat`, so the strip, the summary and the month agree.
 */
export function baseFigure(totals: CurrencyTotals): BaseFigure | null {
  if (totals.baseComplete) {
    return { amount: totals.baseTotal ?? 0, currency: totals.baseCurrency }
  }
  const converted = totals.converted
  if (converted && converted.status === 'COMPLETE' && converted.amount !== null) {
    return { amount: converted.amount, currency: converted.currency }
  }
  return null
}

/** "Dólar americano" for "USD": the catalogue's own name, without the code. */
export function currencyName(currency: CurrencyCode): string {
  return currencyLabel(currency).split(' — ')[1] ?? currency
}

/**
 * The currency lines of a total worth showing next to its base figure: none when
 * the whole total is a single line in the base currency (that line would only
 * repeat the figure).
 */
export function foreignLines(totals: CurrencyTotals): CurrencyTotals['byCurrency'] {
  const only = totals.byCurrency.length === 1 ? totals.byCurrency[0] : undefined
  if (totals.byCurrency.length === 0 || (only && only.currency === totals.baseCurrency)) {
    return []
  }
  return totals.byCurrency
}

/** "2026-12-08" as "08/12/2026", without going through a Date (and its time zone). */
export function formatIsoDate(iso: string): string {
  const [year, month, day] = iso.split('-')
  return year && month && day ? `${day}/${month}/${year}` : iso
}

/** A quotation as the user reads it: pt-BR separators, at least two decimals. */
export function formatRate(rate: string): string {
  const value = Number(rate)
  if (!Number.isFinite(value)) return rate
  return value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
}

function dayCount(days: number): string {
  return `${days} ${days === 1 ? 'dia' : 'dias'}`
}

/** The chip text of one stale quotation, from the API's `ageDays`. */
export function staleText(rate: Pick<AppliedRate, 'ageDays'>): string {
  return `Cotação defasada, ${dayCount(rate.ageDays)}`
}

/** The chip text of several stale quotations in one place. */
export function staleSummaryText(stale: ReadonlyArray<Pick<AppliedRate, 'ageDays'>>): string {
  const [first] = stale
  if (stale.length === 1 && first) {
    return staleText(first)
  }
  const oldest = Math.max(...stale.map((rate) => rate.ageDays))
  return `${stale.length} cotações defasadas, a mais antiga com ${dayCount(oldest)}`
}

/** Every quotation the given conversions used, each listed once. */
export function collectRates(
  conversions: ReadonlyArray<ConvertedTotal | null | undefined>,
): AppliedRate[] {
  const seen = new Map<string, AppliedRate>()
  for (const conversion of conversions) {
    for (const rate of conversion?.appliedRates ?? []) {
      const key = `${rate.from}>${rate.to}|${rate.rateDate}|${rate.rate}`
      // Listed once; if any copy of it is flagged stale by the API, that is the one kept.
      if (!seen.has(key) || (rate.stale && !seen.get(key)?.stale)) {
        seen.set(key, rate)
      }
    }
  }
  return [...seen.values()].sort(
    (a, b) =>
      a.from.localeCompare(b.from) ||
      a.to.localeCompare(b.to) ||
      a.rateDate.localeCompare(b.rateDate),
  )
}

/**
 * One notice for several totals: the missing pairs of every total that has no
 * base figure, each pair once, behind a single status. Null when every total
 * converted, or when the ones that did not carry no `converted` (an old payload).
 */
export function mergeMissing(totals: ReadonlyArray<CurrencyTotals>): ConvertedTotal | null {
  const conversions = totals
    .filter((entry) => baseFigure(entry) === null)
    .map((entry) => entry.converted)
    .filter((entry): entry is ConvertedTotal => Boolean(entry))
  const [first] = conversions
  if (!first) {
    return null
  }
  const missing = new Map<string, ConvertedTotal['missing'][number]>()
  for (const conversion of conversions) {
    for (const gap of conversion.missing) {
      missing.set(`${gap.from}>${gap.to}|${gap.fromDate}|${gap.toDate}`, gap)
    }
  }
  return {
    currency: first.currency,
    amount: null,
    status: conversions.some((entry) => entry.status === 'PARTIAL') ? 'PARTIAL' : 'RATE_MISSING',
    appliedRates: [],
    missing: [...missing.values()],
  }
}

/** True when a total has no base figure and no conversion to explain why (a cached payload). */
export function lacksConversion(totals: ReadonlyArray<CurrencyTotals>): boolean {
  return totals.some((entry) => baseFigure(entry) === null && !entry.converted)
}
