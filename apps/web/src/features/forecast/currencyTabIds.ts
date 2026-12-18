import type { CurrencyCode } from '../../lib/money'

/** Id of a tab; the panel it controls points back to it with `aria-labelledby`. */
export function tabId(idPrefix: string, currency: CurrencyCode): string {
  return `${idPrefix}-tab-${currency}`
}

/** Id of the one panel every tab controls. */
export function panelId(idPrefix: string): string {
  return `${idPrefix}-panel`
}
