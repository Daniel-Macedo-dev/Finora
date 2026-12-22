import { formatMoneyParts, type CurrencyCode } from '../lib/money'

interface MoneyProps {
  /**
   * `list` (default) is the inline tier, for rows, figures and running text
   * (14px and below): the prefix and the cents recede a little, the integer
   * carries the amount. `hero` is the display tier, for a headline figure (20px
   * and up): a heavier integer, a much smaller prefix and cents.
   */
  variant?: 'list' | 'hero'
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
 * One amount, typeset in parts: a prefix (the sign and the currency symbol in
 * one span), the integer and the cents. The text content is exactly what
 * `formatMoney` prints. `data-money` and `data-currency` let tests and tools find
 * every displayed amount; `data-tier` names the typographic tier and the tone is
 * `data-tone`, a semantic mark and not a surface.
 */
export default function Money({
  value,
  currency,
  signed = false,
  plus = false,
  tone: forcedTone,
  variant = 'list',
  className = '',
}: MoneyProps) {
  const known = value !== null && value !== undefined && !Number.isNaN(value)
  const tone =
    forcedTone ??
    (signed && known ? (value > 0 ? 'positive' : value < 0 ? 'negative' : undefined) : undefined)
  const plusSign = plus && known && value > 0 ? '+' : ''
  const parts = formatMoneyParts(value, currency)
  const classes = ['money', variant === 'hero' ? 'money-hero' : '', className].filter(Boolean).join(' ')
  return (
    <span
      className={classes}
      data-money=""
      data-currency={currency}
      data-tier={variant === 'hero' ? 'display' : 'inline'}
      data-tone={tone}
    >
      {parts === null ? (
        '—'
      ) : (
        <>
          <span className="money-prefix">
            {(plusSign || parts.sign) && <span className="money-sign">{plusSign || parts.sign}</span>}
            <span className="money-sym">{`${parts.symbol}\u00a0`}</span>
          </span>
          <span className="money-int">{parts.integer}</span>
          {parts.decimals && <span className="money-dec">{parts.decimals}</span>}
        </>
      )}
    </span>
  )
}
