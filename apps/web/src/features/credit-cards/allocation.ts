import { currencyFractionDigits, type CurrencyCode } from '../../lib/money'

/**
 * Frontend mirror of the backend's deterministic installment allocation, used
 * only for the live preview in the purchase form. The backend remains the
 * authority — after submission the UI always shows the server-generated
 * schedule.
 *
 * Rule (identical to the API): normalize to the currency's smallest unit (a
 * centavo for two-decimal currencies, a whole yen for JPY), give every
 * installment the integer base, and add the remainder one unit each to the
 * LAST installments.
 */
export function previewInstallments(
  total: number,
  count: number,
  currency: CurrencyCode,
): number[] | null {
  if (!Number.isFinite(total) || total <= 0 || !Number.isInteger(count) || count < 1) {
    return null
  }
  const factor = 10 ** currencyFractionDigits(currency)
  const units = Math.round(total * factor)
  if (units < count) {
    return null
  }
  const base = Math.floor(units / count)
  const remainder = units % count
  return Array.from({ length: count }, (_, index) =>
    (index >= count - remainder ? base + 1 : base) / factor,
  )
}
