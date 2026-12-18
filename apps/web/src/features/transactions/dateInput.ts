/**
 * The transaction form shows its date as dd/mm/aaaa, the way a Brazilian user
 * writes it, while the request keeps the ISO form (yyyy-MM-dd) the API reads.
 * The native date control follows the browser's locale instead of the page's,
 * so it can show mm/dd/yyyy inside a pt-BR interface.
 */

/** "2026-12-09" -> "09/12/2026"; anything that is not an ISO date yields "". */
export function isoToDisplay(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  return match ? `${match[3]}/${match[2]}/${match[1]}` : ''
}

/** Keeps only digits and inserts the slashes while typing: "09122026" -> "09/12/2026". */
export function maskDateInput(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8)
  if (digits.length <= 2) {
    return digits
  }
  if (digits.length <= 4) {
    return `${digits.slice(0, 2)}/${digits.slice(2)}`
  }
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`
}

/**
 * "09/12/2026" -> "2026-12-09". Returns null for an incomplete text or a day
 * that does not exist ("31/02/2026"): the calendar round trip rejects it.
 */
export function displayToIso(display: string): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(display.trim())
  if (!match) {
    return null
  }
  const day = Number(match[1])
  const month = Number(match[2])
  const year = Number(match[3])
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    year < 1900 ||
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null
  }
  return `${match[3]}-${match[2]}-${match[1]}`
}
