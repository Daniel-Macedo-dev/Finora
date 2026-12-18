import { formatMoney, type CurrencyCode } from '../lib/money'

interface MoneyProps {
  value: number | null | undefined
  /**
   * Currency the value is denominated in.
   *
   * <p>Required, with no default: an amount without its currency is ambiguous,
   * and assuming BRL would silently mislabel any foreign amount as reais.
   */
  currency: CurrencyCode
  /** Tints the value by sign: a positive amount reads as a gain, a negative as a loss. */
  signed?: boolean
  /** Prefixes a positive amount with "+", so an income never rests on colour alone. */
  plus?: boolean
  /** Forces the tone, for an amount whose meaning is not its sign (a credit is negative and good). */
  tone?: 'positive' | 'negative'
  className?: string
}

/**
 * One amount: symbol, integer and cents are a single run of one size and one
 * weight. `data-money` and `data-currency` let tests and tools find every
 * displayed amount; the tone is `data-tone`, a semantic mark and not a surface.
 */
export default function Money({
  value,
  currency,
  signed = false,
  plus = false,
  tone: forcedTone,
  className = '',
}: MoneyProps) {
  const known = value !== null && value !== undefined && !Number.isNaN(value)
  const tone =
    forcedTone ??
    (signed && known ? (value > 0 ? 'positive' : value < 0 ? 'negative' : undefined) : undefined)
  const sign = plus && known && value > 0 ? '+' : ''
  return (
    <span
      className={`money ${className}`.trim()}
      data-money=""
      data-currency={currency}
      data-tone={tone}
    >
      {sign}
      {formatMoney(value, currency)}
    </span>
  )
}
