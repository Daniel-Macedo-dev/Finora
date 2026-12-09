import { useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useParams } from 'react-router-dom'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { api } from '../../lib/api'
import {
  currencyFractionDigits,
  isCurrencyCode,
  parseMoneyInput,
  type CurrencyCode,
} from '../../lib/money'
import { useCreditCards } from '../credit-cards/api'
import { useWishlistItem } from './api'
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

const NO_CENTS_MESSAGE = 'O iene não tem centavos: informe um valor inteiro.'
const NO_CURRENCY_MESSAGE = 'Moeda do item indisponível. Tente novamente.'

/**
 * A stored amount as the user types it: the currency's own digits, decimal comma.
 * A zero-decimal currency holding a fractional value (legacy data) keeps its two
 * digits, so the value stays visibly wrong and is refused on save instead of being
 * rounded behind the user's back.
 */
function amountInput(value: number, currency: CurrencyCode | undefined): string {
  const digits = currency === undefined ? 2 : currencyFractionDigits(currency)
  const shown = digits === 0 && !Number.isInteger(value) ? 2 : digits
  return value.toFixed(shown).replace('.', ',')
}

/**
 * Parses what the user typed in the item's currency.
 *
 * `parseMoneyInput` reads a bare dot as a decimal point ("1.500" is 1,5). A
 * zero-decimal currency has no decimals to mistake it for, so there a dot
 * followed by exactly three digits is the pt-BR thousands separator: "1.500" is
 * 1500 yen. Anything else is left to `parseMoneyInput`, which refuses a
 * fractional yen amount rather than rounding it.
 */
function parseAmount(raw: string, currency: CurrencyCode): number | null {
  const text = raw.trim()
  // A thousands group never starts with a zero: "0.500" is half a yen, not 500.
  const grouped = currencyFractionDigits(currency) === 0 && /^-?[1-9]\d{0,2}(\.\d{3})+$/.test(text)
  return parseMoneyInput(grouped ? text.replace(/\./g, '') : text, currency)
}

/** True when `raw` is a valid number that only fails because the currency has no centavos. */
function isFractionOfWholeCurrency(raw: string, currency: CurrencyCode): boolean {
  return (
    currencyFractionDigits(currency) === 0 &&
    parseAmount(raw, currency) === null &&
    parseMoneyInput(raw, 'USD') !== null
  )
}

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
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<{ baseCurrency?: CurrencyCode }>('/settings'),
    enabled: !currencyProp && !hasServerItem,
  })
  const itemCurrency = item.data?.currency
  const settingsCurrency = settings.data?.baseCurrency
  const fallbackCurrency = isCurrencyCode(settingsCurrency) ? settingsCurrency : undefined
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
    const value = stored[field]
    return typed[field] ?? (value === null ? '' : amountInput(value, currency))
  }
  function setAmount(field: AmountField, value: string) {
    setTyped((current) => ({ ...current, [field]: value }))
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
  const [formError, setFormError] = useState<string | null>(null)

  const cards = useCreditCards()
  const activeCards = (cards.data ?? []).filter(
    (card) => !card.archived || String(card.id) === creditCardId,
  )

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!merchant.trim()) {
      setFormError('Informe a loja ou vendedor.')
      return
    }
    if (!currency) {
      setFormError(NO_CURRENCY_MESSAGE)
      return
    }
    const price = parseAmount(basePrice, currency)
    if (price === null || price <= 0) {
      setFormError(
        isFractionOfWholeCurrency(basePrice, currency)
          ? NO_CENTS_MESSAGE
          : kind === 'CASH'
            ? 'Informe o preço à vista.'
            : 'Informe o preço total parcelado (soma de todas as parcelas).',
      )
      return
    }
    const shippingValue = shipping ? parseAmount(shipping, currency) : 0
    const feesValue = fees ? parseAmount(fees, currency) : 0
    if (shippingValue === null || shippingValue < 0 || feesValue === null || feesValue < 0) {
      setFormError(
        (shipping && isFractionOfWholeCurrency(shipping, currency)) ||
          (fees && isFractionOfWholeCurrency(fees, currency))
          ? NO_CENTS_MESSAGE
          : 'Frete e taxas não podem ser negativos.',
      )
      return
    }
    let count: number | null = null
    let amount: number | null = null
    if (kind === 'INSTALLMENT') {
      count = installmentCount ? Number(installmentCount) : null
      amount = installmentAmount ? parseAmount(installmentAmount, currency) : null
      if (!count || count < 1 || !Number.isInteger(count)) {
        setFormError('Informe o número de parcelas.')
        return
      }
      if (amount === null || amount <= 0) {
        setFormError(
          isFractionOfWholeCurrency(installmentAmount, currency)
            ? NO_CENTS_MESSAGE
            : 'Informe o valor de cada parcela.',
        )
        return
      }
    }
    setFormError(null)
    onSubmit({
      merchant: merchant.trim(),
      kind,
      basePrice: price,
      shipping: shippingValue,
      fees: feesValue,
      installmentCount: count,
      installmentAmount: amount,
      creditCardId: kind === 'INSTALLMENT' && creditCardId ? Number(creditCardId) : null,
      notes: notes.trim() || null,
    })
  }

  return (
    <form onSubmit={handleSubmit} noValidate>
      <div className="form-grid">
        <FormField label="Loja / vendedor">
          <input
            className="input"
            maxLength={150}
            value={merchant}
            onChange={(event) => setMerchant(event.target.value)}
          />
        </FormField>

        <div className="field">
          <span
            id="option-kind-label"
            style={{
              fontSize: 'var(--text-sm)',
              fontWeight: 550,
              color: 'var(--ink-secondary)',
            }}
          >
            Forma de pagamento
          </span>
          <div
            role="group"
            aria-labelledby="option-kind-label"
            style={{ display: 'flex', gap: 'var(--space-2)' }}
          >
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
          >
            <input
              className="input"
              inputMode={wholeUnits ? 'numeric' : 'decimal'}
              placeholder={amountPlaceholder}
              value={basePrice}
              onChange={(event) => setAmount('basePrice', event.target.value)}
            />
          </FormField>
          {kind === 'INSTALLMENT' && (
            <>
              <FormField label="Nº de parcelas">
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={120}
                  value={installmentCount}
                  onChange={(event) => setInstallmentCount(event.target.value)}
                />
              </FormField>
              <FormField label={`Valor da parcela${currencySuffix}`}>
                <input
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
          <FormField label={`Frete${currencySuffix}`}>
            <input
              className="input"
              inputMode={wholeUnits ? 'numeric' : 'decimal'}
              placeholder={amountPlaceholder}
              value={shipping}
              onChange={(event) => setAmount('shipping', event.target.value)}
            />
          </FormField>
          <FormField label={`Taxas${currencySuffix}`}>
            <input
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
    </form>
  )
}
