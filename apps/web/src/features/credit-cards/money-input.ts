import { currencyFractionDigits, parseMoneyInput, type CurrencyCode } from '../../lib/money'

/** An amount as it is typed: the currency's own fraction digits, with a comma. */
export function amountInputValue(value: number, currency: CurrencyCode): string {
  return value.toFixed(currencyFractionDigits(currency)).replace('.', ',')
}

/**
 * The message for an amount the form refused. A number that reads fine in a
 * currency with centavos but was refused in yen can only be centavos in yen:
 * that gets the specific message; anything else keeps the form's own.
 */
export function refusedAmountMessage(
  raw: string,
  currency: CurrencyCode,
  fallback: string,
): string {
  return currencyFractionDigits(currency) === 0 && parseMoneyInput(raw, 'BRL') !== null
    ? 'O iene não tem centavos: informe um valor inteiro.'
    : fallback
}
