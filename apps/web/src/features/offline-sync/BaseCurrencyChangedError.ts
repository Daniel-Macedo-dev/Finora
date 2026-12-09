import type { CurrencyCode } from '../../lib/money'

/**
 * Raised by `reviseAndRetry` when the base currency read at save time is not
 * the one the form was drawn and validated in.
 *
 * Nothing was saved. It carries the fresh base so the form can redraw in it and
 * ask the person to review the amounts, instead of stamping values typed in one
 * currency with another.
 */
export class BaseCurrencyChangedError extends Error {
  readonly baseCurrency: CurrencyCode

  constructor(baseCurrency: CurrencyCode) {
    super(`A moeda base agora é ${baseCurrency}.`)
    this.name = 'BaseCurrencyChangedError'
    this.baseCurrency = baseCurrency
  }
}
