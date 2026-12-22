import { useQuery } from '@tanstack/react-query'
import { useRef, useState, type FormEvent } from 'react'
import { useParams } from 'react-router-dom'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { api } from '../../lib/api'
import {
  currencyFractionDigits,
  isBlankAmount,
  isCurrencyCode,
  moneyInputText,
  readMoneyInput,
  type CurrencyCode,
  type MoneyReading,
} from '../../lib/money'
import { useOptionalVault } from '../../offline/VaultProvider'
import { useCreditCards } from '../credit-cards/api'
import { useWishlistItem } from './api'
import { findLocalItemEntry, queuedItemCurrency } from './offlineDetail'
import type { PurchaseOption, PurchaseOptionKind, PurchaseOptionRequest } from './types'

interface PurchaseOptionFormProps {
  initial?: PurchaseOption
  /**
   * The currency of the item this option belongs to. The API derives it from the
   * parent, so it is only used to label and parse; it is never sent. When absent,
   * the form resolves it from the item on the route.
   */
  currency?: CurrencyCode
  busy: boolean
  submitError: unknown
  onSubmit: (request: PurchaseOptionRequest) => void
  onCancel: () => void
}

type AmountField = 'basePrice' | 'shipping' | 'fees' | 'installmentAmount'

/** One message per field, shown under that field; absent means the field is fine. */
type FieldErrors = Partial<Record<'merchant' | 'installmentCount' | AmountField, string>>

/** The fields in the order the form shows them: the first wrong one takes the focus. */
const FIELD_ORDER = [
  'merchant',
  'basePrice',
  'installmentCount',
  'installmentAmount',
  'shipping',
  'fees',
] as const

const NO_CURRENCY_MESSAGE = 'Moeda do item indisponível. Tente novamente.'

export default function PurchaseOptionForm({
  initial,
  currency: currencyProp,
  busy,
  submitError,
  onSubmit,
  onCancel,
}: PurchaseOptionFormProps) {
  // The item currency, in order: the prop; then the item on the route. An item
  // that is on the server owns its currency, so until it answers there is none:
  // borrowing the user's base currency would label, pre-fill and validate in a
  // currency the item may not have. Only an item that exists solely in the
  // offline queue (its route id is not a positive server id) has no record to
  // read, and takes the base currency, which is what the server will give it.
  const { id } = useParams()
  const routeItemId = Number(id)
  const hasServerItem = Number.isInteger(routeItemId) && routeItemId > 0
  const item = useWishlistItem(hasServerItem ? routeItemId : 0, hasServerItem && !currencyProp)
  // An item queued offline carries the currency it was created with; the option
  // is stamped with it on replay, so it is also what the form must parse in.
  const queuedEntry = findLocalItemEntry(useOptionalVault()?.entries ?? [], routeItemId)
  const queuedChosen = (queuedEntry?.payload as { currency?: unknown } | undefined)?.currency
  const queuedCurrency = isCurrencyCode(queuedChosen) ? queuedChosen : undefined
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<{ baseCurrency?: CurrencyCode }>('/settings'),
    enabled: !currencyProp && !hasServerItem && !queuedCurrency,
  })
  const itemCurrency = item.data?.currency
  const settingsCurrency = settings.data?.baseCurrency
  const fallbackCurrency = isCurrencyCode(settingsCurrency)
    ? queuedItemCurrency(queuedEntry, settingsCurrency)
    : queuedCurrency
  const currency: CurrencyCode | undefined =
    currencyProp ??
    (hasServerItem ? (isCurrencyCode(itemCurrency) ? itemCurrency : undefined) : fallbackCurrency)
  const currencySuffix = currency ? ` (${currency})` : ''
  const wholeUnits = currency !== undefined && currencyFractionDigits(currency) === 0
  const amountPlaceholder = wholeUnits ? '0' : '0,00'

  const [merchant, setMerchant] = useState(initial?.merchant ?? '')
  const [kind, setKind] = useState<PurchaseOptionKind>(initial?.kind ?? 'CASH')
  // What the user typed, per amount field. Until a field is touched it shows the
  // stored value in the currency's own digits, so the pre-fill follows the
  // currency even when the item only arrives after the form is open.
  const [typed, setTyped] = useState<Partial<Record<AmountField, string>>>({})
  const stored: Record<AmountField, number | null> = {
    basePrice: initial?.basePrice ?? null,
    shipping: initial && initial.shipping > 0 ? initial.shipping : null,
    fees: initial && initial.fees > 0 ? initial.fees : null,
    installmentAmount: initial?.installmentAmount ?? null,
  }
  function amountValue(field: AmountField): string {
    return typed[field] ?? moneyInputText(stored[field], currency)
  }
  function setAmount(field: AmountField, value: string) {
    setTyped((current) => ({ ...current, [field]: value }))
    clearError(field)
  }
  const basePrice = amountValue('basePrice')
  const shipping = amountValue('shipping')
  const fees = amountValue('fees')
  const installmentAmount = amountValue('installmentAmount')
  const [installmentCount, setInstallmentCount] = useState(
    initial?.installmentCount != null ? String(initial.installmentCount) : '',
  )
  const [creditCardId, setCreditCardId] = useState(
    initial?.creditCardId ? String(initial.creditCardId) : '',
  )
  const [notes, setNotes] = useState(initial?.notes ?? '')
  // What cannot be pinned to one field (the item's currency is unknown): it sits
  // in the footer, beside the actions.
  const [formError, setFormError] = useState<string | null>(null)
  const [errors, setErrors] = useState<FieldErrors>({})
  const fields = useRef<Partial<Record<(typeof FIELD_ORDER)[number], HTMLInputElement | null>>>({})

  /** Typing in a field withdraws that field's message; the others stay until submit. */
  function clearError(field: keyof FieldErrors) {
    setErrors((current) => {
      if (!current[field]) return current
      const next = { ...current }
      delete next[field]
      return next
    })
  }

  const cards = useCreditCards()
  const activeCards = (cards.data ?? []).filter(
    (card) => !card.archived || String(card.id) === creditCardId,
  )

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const found: FieldErrors = {}
    if (!merchant.trim()) {
      found.merchant = 'Informe a loja ou vendedor.'
    }
    let price: number | null = null
    let shippingValue: number | null = 0
    let feesValue: number | null = 0
    let count: number | null = null
    let amount: number | null = null
    if (currency) {
      const invalidPrice =
        kind === 'CASH'
          ? 'Informe o preço à vista.'
          : 'Informe o preço total parcelado (soma de todas as parcelas).'
      const typedPrice: MoneyReading = isBlankAmount(basePrice)
        ? { error: invalidPrice }
        : readMoneyInput(basePrice, currency)
      price = typedPrice.value ?? null
      if (price === null || price <= 0) {
        found.basePrice = typedPrice.error ?? invalidPrice
      }
      // No shipping or no fees is nothing to add.
      const readExtra = (raw: string): MoneyReading =>
        isBlankAmount(raw) ? { value: 0 } : readMoneyInput(raw, currency)
      const typedShipping = readExtra(shipping)
      const typedFees = readExtra(fees)
      shippingValue = typedShipping.value ?? null
      feesValue = typedFees.value ?? null
      if (shippingValue === null || shippingValue < 0) {
        found.shipping = typedShipping.error ?? 'Frete e taxas não podem ser negativos.'
      }
      if (feesValue === null || feesValue < 0) {
        found.fees = typedFees.error ?? 'Frete e taxas não podem ser negativos.'
      }
      if (kind === 'INSTALLMENT') {
        count = installmentCount ? Number(installmentCount) : null
        const invalidAmount = 'Informe o valor de cada parcela.'
        const typedAmount: MoneyReading = isBlankAmount(installmentAmount)
          ? { error: invalidAmount }
          : readMoneyInput(installmentAmount, currency)
        amount = typedAmount.value ?? null
        if (!count || count < 1 || !Number.isInteger(count)) {
          found.installmentCount = 'Informe o número de parcelas.'
        }
        if (amount === null || amount <= 0) {
          found.installmentAmount = typedAmount.error ?? invalidAmount
        }
      }
    }
    setFormError(currency ? null : NO_CURRENCY_MESSAGE)
    setErrors(found)
    const first = FIELD_ORDER.find((field) => found[field])
    if (first || !currency || price === null) {
      // The message sits under the field, so focus and message are in the same place.
      if (first) {
        const element = fields.current[first]
        element?.focus({ preventScroll: true })
        // Not every environment lays out (jsdom does not): bring it into view when it can.
        element?.scrollIntoView?.({ block: 'center' })
      }
      return
    }
    onSubmit({
      merchant: merchant.trim(),
      kind,
      basePrice: price,
      shipping: shippingValue ?? 0,
      fees: feesValue ?? 0,
      installmentCount: count,
      installmentAmount: amount,
      creditCardId: kind === 'INSTALLMENT' && creditCardId ? Number(creditCardId) : null,
      notes: notes.trim() || null,
    })
  }

  return (
    <form className="wishlist-form" onSubmit={handleSubmit} noValidate>
      <div className="form-grid">
        <FormField label="Loja / vendedor" error={errors.merchant}>
          <input
            ref={(element) => {
              fields.current.merchant = element
            }}
            className="input"
            maxLength={150}
            value={merchant}
            onChange={(event) => {
              setMerchant(event.target.value)
              clearError('merchant')
            }}
          />
        </FormField>

        <div className="field">
          <span id="option-kind-label" className="option-kind-label">
            Forma de pagamento
          </span>
          <div role="group" aria-labelledby="option-kind-label" className="option-kind-group">
            <button
              type="button"
              aria-pressed={kind === 'CASH'}
              className={`btn ${kind === 'CASH' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setKind('CASH')}
            >
              À vista
            </button>
            <button
              type="button"
              aria-pressed={kind === 'INSTALLMENT'}
              className={`btn ${kind === 'INSTALLMENT' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setKind('INSTALLMENT')}
            >
              Parcelado
            </button>
          </div>
        </div>

        <div className="form-columns">
          <FormField
            label={`${kind === 'CASH' ? 'Preço à vista' : 'Preço total parcelado'}${currencySuffix}`}
            hint={kind === 'INSTALLMENT' ? 'Soma de todas as parcelas.' : undefined}
            error={errors.basePrice}
          >
            <input
              ref={(element) => {
                fields.current.basePrice = element
              }}
              className="input"
              inputMode={wholeUnits ? 'numeric' : 'decimal'}
              placeholder={amountPlaceholder}
              value={basePrice}
              onChange={(event) => setAmount('basePrice', event.target.value)}
            />
          </FormField>
          {kind === 'INSTALLMENT' && (
            <>
              <FormField label="Nº de parcelas" error={errors.installmentCount}>
                <input
                  ref={(element) => {
                    fields.current.installmentCount = element
                  }}
                  className="input"
                  type="number"
                  min={1}
                  max={120}
                  value={installmentCount}
                  onChange={(event) => {
                    setInstallmentCount(event.target.value)
                    clearError('installmentCount')
                  }}
                />
              </FormField>
              <FormField
                label={`Valor da parcela${currencySuffix}`}
                error={errors.installmentAmount}
              >
                <input
                  ref={(element) => {
                    fields.current.installmentAmount = element
                  }}
                  className="input"
                  inputMode={wholeUnits ? 'numeric' : 'decimal'}
                  placeholder={amountPlaceholder}
                  value={installmentAmount}
                  onChange={(event) => setAmount('installmentAmount', event.target.value)}
                />
              </FormField>
            </>
          )}
          {kind === 'INSTALLMENT' && (
            <FormField
              label="Cartão de crédito (opcional)"
              hint="Permite analisar limite e faturas e executar a compra direto no cartão."
            >
              <select
                className="select"
                value={creditCardId}
                onChange={(event) => setCreditCardId(event.target.value)}
              >
                <option value="">Sem cartão</option>
                {activeCards.map((card) => (
                  <option key={card.id} value={card.id}>
                    {card.name}
                  </option>
                ))}
              </select>
            </FormField>
          )}
          <FormField label={`Frete${currencySuffix}`} error={errors.shipping}>
            <input
              ref={(element) => {
                fields.current.shipping = element
              }}
              className="input"
              inputMode={wholeUnits ? 'numeric' : 'decimal'}
              placeholder={amountPlaceholder}
              value={shipping}
              onChange={(event) => setAmount('shipping', event.target.value)}
            />
          </FormField>
          <FormField label={`Taxas${currencySuffix}`} error={errors.fees}>
            <input
              ref={(element) => {
                fields.current.fees = element
              }}
              className="input"
              inputMode={wholeUnits ? 'numeric' : 'decimal'}
              placeholder={amountPlaceholder}
              value={fees}
              onChange={(event) => setAmount('fees', event.target.value)}
            />
          </FormField>
        </div>

        <FormField label="Observações (opcional)">
          <textarea
            className="textarea"
            maxLength={2000}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
          />
        </FormField>

        {/* The actions stay in view while the fields scroll (wishlist.css), so what
            is not about one field (no currency, a refusal from the server) is
            shown here, beside them. */}
        <div className="wishlist-form-foot">
          {(formError || submitError != null) && (
            <div role="alert" className="field-error">
              {formError ?? errorMessage(submitError)}
            </div>
          )}
          <FormActions
            busy={busy}
            submitLabel={initial ? 'Salvar opção' : 'Adicionar opção'}
            onCancel={onCancel}
          />
        </div>
      </div>
    </form>
  )
}
