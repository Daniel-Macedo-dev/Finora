import { Link } from 'react-router-dom'
import {
  formatMoney,
  type AppliedRate,
  type ConvertedTotal,
  type CurrencyTotals,
} from '../lib/money'

interface CurrencyStatProps {
  totals: CurrencyTotals
  /** Colors the value by sign, for figures that can legitimately go negative. */
  signed?: boolean
}

function tone(value: number, signed: boolean): string {
  if (!signed) return ''
  return value > 0 ? 'money-positive' : value < 0 ? 'money-negative' : ''
}

/** "2026-12-08" as "08/12/2026", without going through a Date (and its time zone). */
function formatIsoDate(iso: string): string {
  const [year, month, day] = iso.split('-')
  return year && month && day ? `${day}/${month}/${year}` : iso
}

/** A quotation as the user reads it: pt-BR separators, at least two decimals. */
function formatRate(rate: string): string {
  const value = Number(rate)
  if (!Number.isFinite(value)) return rate
  return value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
}

function rateLine(applied: AppliedRate): string {
  const base = `${applied.from} para ${applied.to}: convertido à taxa ${formatRate(applied.rate)} de ${formatIsoDate(applied.rateDate)}`
  return applied.stale ? `${base}. Cotação defasada, com ${applied.ageDays} dias.` : base
}

/**
 * The quotation(s) behind a converted figure, one line per currency pair.
 * A conversion that needed no rate (everything already in the base currency)
 * has nothing to say, so it renders nothing.
 */
export function ConvertedRateNote({ converted }: { converted: ConvertedTotal }) {
  if (converted.appliedRates.length === 0) return null
  return (
    <ul className="currency-stat-list">
      {converted.appliedRates.map((applied) => (
        <li
          key={`${applied.from}-${applied.to}-${applied.rateDate}`}
          className="currency-stat-note"
        >
          {rateLine(applied)}
        </li>
      ))}
    </ul>
  )
}

function missingSpan(from: string, to: string): string {
  return from === to ? `em ${formatIsoDate(from)}` : `de ${formatIsoDate(from)} a ${formatIsoDate(to)}`
}

/**
 * Why a total could not be converted, and the way out: the quotations page.
 * The native amounts stay on screen; this only explains what is missing.
 */
export function MissingRateNotice({ converted }: { converted: ConvertedTotal }) {
  const pairs = converted.missing.map((gap) => `${gap.from} para ${gap.to}`)
  const unique = [...new Set(pairs)]
  const lead =
    converted.status === 'PARTIAL'
      ? 'Total convertido incompleto'
      : 'Sem total convertido'
  // One wrapper owns the spacing between the explanation and the way out, so the
  // link never runs into the sentence and never inherits the figure's type.
  return (
    <span className="currency-missing">
      <span className="currency-stat-note" role="note">
        {lead}: falta cotação de{' '}
        {converted.missing
          .map((gap) => `${gap.from} para ${gap.to} ${missingSpan(gap.fromDate, gap.toDate)}`)
          .join('; ')}
        .
      </span>{' '}
      <Link
        to="/exchange-rates"
        className="currency-missing-link"
        aria-label={`Cadastrar cotações de ${unique.join(', ')}`}
      >
        Cadastrar cotações
      </Link>
    </span>
  )
}

/**
 * A headline figure that may not exist.
 *
 * <p>Four situations have to stay distinguishable, and the failure mode of
 * collapsing them is a number somebody acts on:
 *
 * <ul>
 *   <li>base-complete — one figure in the user's own currency, exactly as before;
 *   <li>converted — the figure in the base currency, with the quotation used;
 *   <li>homogeneous but foreign, not convertible — one real figure, said out
 *       loud to be in that other currency;
 *   <li>mixed, not convertible — each currency listed, with no consolidated
 *       figure at all.
 * </ul>
 *
 * <p>When the payload carries no `converted` (cached before exchange rates) the
 * native presentation is all there is. An unavailable total is never rendered
 * as zero, and never as a bare dash: the reason is written out.
 */
export default function CurrencyStat({ totals, signed = false }: CurrencyStatProps) {
  const converted = totals.converted ?? null

  if (totals.baseComplete) {
    const value = totals.baseTotal ?? 0
    return (
      <span className={`money ${tone(value, signed)}`.trim()}>
        {formatMoney(value, totals.baseCurrency)}
      </span>
    )
  }

  if (converted?.status === 'COMPLETE' && converted.amount !== null) {
    return (
      <span className="currency-stat-native">
        <span className={`money ${tone(converted.amount, signed)}`.trim()}>
          {formatMoney(converted.amount, converted.currency)}
        </span>
        <ConvertedRateNote converted={converted} />
      </span>
    )
  }

  if (totals.homogeneous && totals.homogeneousCurrency) {
    const currency = totals.homogeneousCurrency
    const value = totals.nativeTotal ?? 0
    return (
      <span className="currency-stat-native">
        <span className={`money ${tone(value, signed)}`.trim()}>
          {formatMoney(value, currency)}
        </span>
        <span className="currency-stat-note">
          Valor em {currency}, não em {totals.baseCurrency}
        </span>
        {converted && <MissingRateNotice converted={converted} />}
      </span>
    )
  }

  return (
    <span className="currency-stat-grouped">
      <ul className="currency-stat-list">
        {totals.byCurrency.map((entry) => (
          <li key={entry.currency}>
            <span className="currency-total-code">{entry.currency}</span>{' '}
            <span className={`money ${tone(entry.amount, signed)}`.trim()}>
              {formatMoney(entry.amount, entry.currency)}
            </span>
          </li>
        ))}
      </ul>
      {converted ? (
        <MissingRateNotice converted={converted} />
      ) : (
        <span className="currency-stat-note" role="note">
          Sem total consolidado: converter {totals.unconvertedCurrencies.join(', ')} para{' '}
          {totals.baseCurrency} exige cotações, que ainda não existem no Finora.
        </span>
      )}
    </span>
  )
}
