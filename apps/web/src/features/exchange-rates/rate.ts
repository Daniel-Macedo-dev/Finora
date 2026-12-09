/**
 * Text-only helpers for an exchange rate.
 *
 * A rate is a decimal string with up to ten places ("5.4321000000"). Turning it
 * into a JavaScript number would round the digits the ledger exists to keep, so
 * nothing here ever does: both helpers move characters around and nothing else.
 */

const DECIMAL = /^\d+(\.\d+)?$/

/** "USD → BRL": 1 unit of the first currency, expressed in the second. */
export function pairLabel(from: string, to: string): string {
  return `${from} → ${to}`
}

/**
 * Reads a rate the way a pt-BR user types it and returns the plain decimal the
 * API reads, or null when it is not a positive decimal number.
 *
 * <p>With a comma, the comma is the decimal separator and any dots are thousands
 * grouping ("1.234,5" is 1234.5). Without one, a dot is the decimal point
 * ("5.4321"). Every typed digit is kept, even past ten places: the API owns the
 * rule and answers EXCHANGE_RATE_INVALID, so the web never rounds for it.
 */
export function parseRateInput(raw: string): string | null {
  const text = raw.trim()
  let normalized = text
  if (text.includes(',')) {
    if (text.split(',').length !== 2) {
      return null
    }
    normalized = text.replace(/\./g, '').replace(',', '.')
  }
  return DECIMAL.test(normalized) ? normalized : null
}

/**
 * Shows a stored rate with a decimal comma and thousands dots. Trailing zeros of
 * the ten-place storage are dropped, but at least two places stay so a whole
 * rate still reads as a rate ("5,00").
 */
export function formatRate(rate: string): string {
  if (!DECIMAL.test(rate)) {
    return '—'
  }
  const [whole, fraction = ''] = rate.split('.')
  const places = fraction.replace(/0+$/, '').padEnd(2, '0')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  return `${grouped},${places}`
}
