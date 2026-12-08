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
  /** Colors the value by sign: positive green, negative red. */
  signed?: boolean
  className?: string
}

export default function Money({
  value,
  currency,
  signed = false,
  className = '',
}: MoneyProps) {
  const tone =
    signed && value !== null && value !== undefined
      ? value > 0
        ? 'money-positive'
        : value < 0
          ? 'money-negative'
          : ''
      : ''
  return (
    <span className={`money ${tone} ${className}`.trim()}>{formatMoney(value, currency)}</span>
  )
}
