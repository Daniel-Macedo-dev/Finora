/**
 * Text-only helpers for an exchange rate.
 *
 * A rate is a decimal string with up to ten places ("5.4321000000"). Turning it
 * into a JavaScript number would round the digits the ledger exists to keep, so
 * nothing here ever does: the helpers move characters around and nothing else.
 */

const DECIMAL = /^\d+(\.\d+)?$/
/** Plain digits or a correct dot grouping, a comma, then only digits. */
const COMMA_RATE = /^(\d+|[1-9]\d{0,2}(\.\d{3})+),\d+$/

/** "USD → BRL": 1 unit of the first currency, expressed in the second. */
export function pairLabel(from: string, to: string): string {
  return `${from} → ${to}`
}

/**
 * Reads a rate the way a pt-BR user types it and returns the plain decimal the
 * API reads, or null when it is not a positive decimal number.
 *
 * <p>With a comma, the comma is the decimal separator and the dots before it, if
 * any, must be a correct thousands grouping ("1.234,5" is 1234.5; "1,500.00" is
 * refused). "5,432" is 5.432: a rate normally has many places. Without a comma,
 * a dot is the decimal point ("5.4321"). Every typed digit is kept, even past
 * ten places: the API owns the rule and answers EXCHANGE_RATE_INVALID, so the
 * web never rounds for it.
 */
export function parseRateInput(raw: string): string | null {
  const text = raw.trim()
  if (text.includes(',')) {
    return COMMA_RATE.test(text) ? text.replace(/\./g, '').replace(',', '.') : null
  }
  return DECIMAL.test(text) ? text : null
}

/** Places every rate in a list column is shown with, so the digits line up. */
export const RATE_PLACES = 4

/**
 * Shows a stored rate for a column of rates: decimal comma, thousands dots and
 * FIXED four places ("5,4300", "6,1234"), so a list of rates reads as a table.
 *
 * <p>Text only, like `formatRate`: the stored digits are padded with zeros up to
 * four places and nothing is ever rounded. A rate the ledger holds with MORE than
 * four significant places ("0.0067890123", a yen quote) keeps every stored digit
 * instead of being cut to "0,0067": a rate that reads lower than it is would be a
 * worse fault than one column that is longer than its neighbours.
 */
export function formatRateFixed(rate: string): string {
  if (!DECIMAL.test(rate)) {
    return '—'
  }
  const [whole, fraction = ''] = rate.split('.')
  const significant = fraction.replace(/0+$/, '')
  const places = significant.length > RATE_PLACES ? significant : significant.padEnd(RATE_PLACES, '0')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  return `${grouped},${places}`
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
