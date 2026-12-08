import { useState, type FormEvent } from 'react'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { formatMoney, isCurrencyCode, type CurrencyCode } from '../../lib/money'
import { todayIso } from '../../lib/month'
import { useCreditCards } from '../credit-cards/api'
import CardSelect from '../credit-cards/CardSelect'
import type { CreditCard } from '../credit-cards/types'
import { useAccounts } from '../shared/api'
import type { Account } from '../shared/types'
import type { ExecutePurchaseRequest, PurchaseOption } from './types'

interface ExecutePurchaseFormProps {
  option: PurchaseOption
  /** The item's currency: the option's amounts and the paying account/card must match it. */
  currency: CurrencyCode
  busy: boolean
  submitError: unknown
  onSubmit: (request: ExecutePurchaseRequest) => void
  onCancel: () => void
}

/** The card's currency, or null when the object does not say (never guessed). */
function cardCurrency(card: CreditCard): CurrencyCode | null {
  const candidate: unknown = card.currency ?? card.limit?.currency
  return isCurrencyCode(candidate) ? candidate : null
}

function accountOptionText(account: Account, currency: CurrencyCode): string {
  const own: unknown = account.currency
  if (!isCurrencyCode(own)) {
    return account.name
  }
  const base = `${account.name} — saldo ${formatMoney(account.currentBalance, own)}`
  return own === currency ? base : `${base} (conta em ${own}; a compra é em ${currency})`
}

/**
 * Converts the selected wishlist option into a real financial event: a CASH
 * option becomes an expense transaction, an INSTALLMENT option becomes a card
 * purchase with its full invoice schedule. The backend guarantees this can
 * only happen once per item.
 */
export default function ExecutePurchaseForm({
  option,
  currency,
  busy,
  submitError,
  onSubmit,
  onCancel,
}: ExecutePurchaseFormProps) {
  const isCash = option.kind === 'CASH'
  const [accountId, setAccountId] = useState('')
  const [pickedCardId, setCardId] = useState(
    option.creditCardId ? String(option.creditCardId) : '',
  )
  const [purchasedOn, setPurchasedOn] = useState(todayIso())
  const [formError, setFormError] = useState<string | null>(null)

  const accounts = useAccounts()
  const cards = useCreditCards()
  const openAccounts = (accounts.data ?? []).filter((account) => !account.archived)
  const activeCards = (cards.data ?? []).filter((card) => !card.archived)

  // Only an active card in the item's currency can stay selected: a card in
  // another currency is shown disabled and an archived one is not listed at all.
  // The option's pre-selected card may be either, and the list may load after
  // the form does, so the pre-selection is kept while the list is still loading
  // and cleared as soon as it says the card is not selectable.
  const pickedCard = activeCards.find((card) => String(card.id) === pickedCardId)
  const pickedCardCurrency = pickedCard ? cardCurrency(pickedCard) : null
  const pickedCardRefused =
    cards.data !== undefined &&
    (pickedCard === undefined ||
      (pickedCardCurrency !== null && pickedCardCurrency !== currency))
  const cardId = pickedCardRefused ? '' : pickedCardId

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!isCash && !cardId) {
      setFormError('Escolha o cartão que receberá a compra parcelada.')
      return
    }
    setFormError(null)
    onSubmit({
      optionId: option.id,
      accountId: isCash && accountId ? Number(accountId) : null,
      creditCardId: !isCash && cardId ? Number(cardId) : null,
      purchasedOn,
    })
  }

  return (
    <form onSubmit={handleSubmit} noValidate>
      <div className="form-grid">
        <p className="option-execute-summary">
          {isCash
            ? `Compra à vista em ${option.merchant} por ${formatMoney(option.nominalCost, currency)}. Será registrada como despesa na data escolhida.`
            : `Compra parcelada em ${option.merchant}: ${option.installmentCount}× · total ${formatMoney(option.nominalCost, currency)}. As parcelas entram nas próximas faturas do cartão.`}
        </p>

        <div className="form-columns">
          {isCash ? (
            <FormField label="Conta que paga (opcional)">
              <select
                className="select"
                value={accountId}
                onChange={(event) => setAccountId(event.target.value)}
              >
                <option value="">Sem conta</option>
                {openAccounts.map((account) => (
                  <option
                    key={account.id}
                    value={account.id}
                    disabled={isCurrencyCode(account.currency) && account.currency !== currency}
                  >
                    {accountOptionText(account, currency)}
                  </option>
                ))}
              </select>
            </FormField>
          ) : (
            <FormField label="Cartão de crédito">
              <CardSelect
                cards={activeCards}
                value={cardId}
                onChange={setCardId}
                requiredCurrency={currency}
              />
            </FormField>
          )}

          <FormField label="Data da compra">
            <input
              className="input"
              type="date"
              value={purchasedOn}
              onChange={(event) => setPurchasedOn(event.target.value)}
            />
          </FormField>
        </div>

        {(formError || submitError != null) && (
          <div role="alert" className="field-error">
            {formError ?? errorMessage(submitError)}
          </div>
        )}

        <FormActions busy={busy} submitLabel="Confirmar compra" onCancel={onCancel} />
      </div>
    </form>
  )
}
