import { formatMoney, isCurrencyCode, type CurrencyCode } from '../../lib/money'
import type { CreditCard } from './types'

interface CardSelectProps extends Omit<React.ComponentProps<'select'>, 'value' | 'onChange'> {
  cards: CreditCard[]
  value: string
  onChange: (cardId: string) => void
  /**
   * Currency the operation needs the card to be in (a purchase in USD can only
   * go on a USD card). A card in another currency stays in the list but is
   * disabled, with the reason in its text, so the user sees why it is out
   * rather than wondering where it went. Unset: every card is selectable.
   */
  requiredCurrency?: CurrencyCode
}

/**
 * The card's currency, or null when the object does not say.
 *
 * <p>Callers outside this folder (commitments, legacy conversions) still pass
 * card objects that predate the currency field, and `formatMoney` throws on an
 * unknown currency. Never guess one — least of all reais.
 */
function currencyOf(card: CreditCard): CurrencyCode | null {
  const candidate: unknown = card.currency ?? card.limit?.currency
  return isCurrencyCode(candidate) ? candidate : null
}

function optionText(card: CreditCard, requiredCurrency: CurrencyCode | undefined): string {
  const currency = currencyOf(card)
  if (currency === null) {
    return card.name
  }
  const available = card.limit?.availableLimit
  const base =
    typeof available === 'number'
      ? `${card.name} — limite disponível ${formatMoney(available, currency)}`
      : card.name
  return requiredCurrency && currency !== requiredCurrency
    ? `${base} (cartão em ${currency}; a compra é em ${requiredCurrency})`
    : base
}

/**
 * Card dropdown used by every flow that targets a real card: shows each
 * active card with its available limit, in the card's own currency, so the
 * user can judge fit before any preview runs. Archived cards never appear.
 * Extra select props (id, aria-*) are forwarded so FormField's label wiring
 * keeps working.
 */
export default function CardSelect({
  cards,
  value,
  onChange,
  requiredCurrency,
  ...selectProps
}: CardSelectProps) {
  return (
    <select
      className="select"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      {...selectProps}
    >
      <option value="">Escolha um cartão…</option>
      {cards
        .filter((card) => !card.archived)
        .map((card) => {
          const currency = currencyOf(card)
          const refused =
            requiredCurrency !== undefined && currency !== null && currency !== requiredCurrency
          return (
            <option key={card.id} value={card.id} disabled={refused}>
              {optionText(card, requiredCurrency)}
            </option>
          )
        })}
    </select>
  )
}
