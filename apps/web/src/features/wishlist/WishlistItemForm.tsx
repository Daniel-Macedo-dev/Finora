import { useQuery } from '@tanstack/react-query'
import { useRef, useState, type FormEvent } from 'react'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { api } from '../../lib/api'
import {
  currencyFractionDigits,
  currencyLabel,
  currencyOptions,
  isBlankAmount,
  isCurrencyCode,
  moneyInputText,
  readMoneyInput,
  type CurrencyCode,
} from '../../lib/money'
import { useCategories } from '../shared/api'
import {
  PRIORITY_LABELS,
  STATUS_LABELS,
  type WishlistItemDetail,
  type WishlistItemRequest,
  type WishlistPriority,
  type WishlistStatus,
} from './types'

/**
 * The create request also names the item's currency. Only a new item can: the
 * currency of an existing one never changes, so an update leaves it out.
 */
export type WishlistItemFormRequest = WishlistItemRequest & { currency?: CurrencyCode }

/** One message per field, shown under that field; absent means the field is fine. */
interface FieldErrors {
  name?: string
  currency?: string
  reference?: string
  target?: string
}

interface WishlistItemFormProps {
  initial?: WishlistItemDetail
  busy: boolean
  submitError: unknown
  onSubmit: (request: WishlistItemFormRequest) => void
  onCancel: () => void
}

/** A blank price is no price; a negative one is refused in the field's own words. */
function readOptionalPrice(
  raw: string,
  currency: CurrencyCode,
  invalid: string,
): { value: number | null; error?: string } {
  if (isBlankAmount(raw)) return { value: null }
  const reading = readMoneyInput(raw, currency)
  if (reading.error !== undefined) return { value: null, error: reading.error }
  return reading.value < 0 ? { value: null, error: invalid } : reading
}

export default function WishlistItemForm({
  initial,
  busy,
  submitError,
  onSubmit,
  onCancel,
}: WishlistItemFormProps) {
  const [name, setName] = useState(initial?.name ?? '')
  const [priority, setPriority] = useState<WishlistPriority>(initial?.priority ?? 'MEDIUM')
  const [status, setStatus] = useState<WishlistStatus>(initial?.status ?? 'PLANNING')
  const [categoryId, setCategoryId] = useState(
    initial?.category ? String(initial.category.id) : '',
  )
  const [referencePrice, setReferencePrice] = useState(
    moneyInputText(initial?.referencePrice, initial?.currency),
  )
  const [targetPrice, setTargetPrice] = useState(
    moneyInputText(initial?.targetPrice, initial?.currency),
  )
  const [desiredDate, setDesiredDate] = useState(initial?.desiredDate ?? '')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [chosenCurrency, setChosenCurrency] = useState<CurrencyCode | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const currencyRef = useRef<HTMLSelectElement>(null)
  const referenceRef = useRef<HTMLInputElement>(null)
  const targetRef = useRef<HTMLInputElement>(null)

  const categories = useCategories('EXPENSE')
  // Same cache entry as the settings screen; only the denomination is read here.
  // An existing item already has its currency, so there is nothing to ask for.
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<{ baseCurrency?: CurrencyCode }>('/settings'),
    enabled: !initial,
  })
  const settingsCurrency = settings.data?.baseCurrency
  const baseCurrency = isCurrencyCode(settingsCurrency) ? settingsCurrency : undefined

  // A new item defaults to the user's base currency once it is known, and never
  // to a guess before that. An existing item keeps the one it was created with.
  const currency: CurrencyCode | undefined = initial
    ? initial.currency
    : (chosenCurrency ?? baseCurrency)
  // A new item cannot be submitted while its currency is still unknown because
  // the settings are loading: holding the button stores no message that would
  // outlive the answer. A failed read is not pending, so the message stays.
  const awaitingCurrency = !initial && !currency && settings.isPending
  const currencySuffix = currency ? ` (${currency})` : ''
  const wholeUnits = currency !== undefined && currencyFractionDigits(currency) === 0
  const amountPlaceholder = wholeUnits ? '0' : '0,00'

  /** Typing in a field withdraws that field's message; the others stay until submit. */
  function clearErrors(...keys: (keyof FieldErrors)[]) {
    setErrors((current) => {
      if (!keys.some((key) => current[key])) return current
      const next = { ...current }
      for (const key of keys) delete next[key]
      return next
    })
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const found: FieldErrors = {}
    let reference: number | null = null
    let target: number | null = null
    if (!name.trim()) {
      found.name = 'Informe o nome do item.'
    }
    if (!currency) {
      found.currency = 'Escolha a moeda do item.'
    } else {
      const typedReference = readOptionalPrice(
        referencePrice,
        currency,
        'Preço de referência inválido.',
      )
      const typedTarget = readOptionalPrice(targetPrice, currency, 'Preço alvo inválido.')
      reference = typedReference.value
      target = typedTarget.value
      found.reference = typedReference.error
      found.target = typedTarget.error
    }
    if (found.name || found.currency || found.reference || found.target) {
      setErrors(found)
      // The first wrong field, in the order the person reads the form: the
      // message sits under it, so focus and message are in the same place.
      const first = found.name
        ? nameRef.current
        : found.currency
          ? currencyRef.current
          : found.reference
            ? referenceRef.current
            : targetRef.current
      first?.focus({ preventScroll: true })
      // Not every environment lays out (jsdom does not): bring it into view when it can.
      first?.scrollIntoView?.({ block: 'center' })
      return
    }
    setErrors({})
    onSubmit({
      name: name.trim(),
      priority,
      status,
      categoryId: categoryId ? Number(categoryId) : null,
      referencePrice: reference,
      targetPrice: target,
      desiredDate: desiredDate || null,
      notes: notes.trim() || null,
      // Only a new item names its currency; an update leaves it as it is.
      ...(initial ? {} : { currency }),
    })
  }

  return (
    // lang="pt-BR": what we can control for the date field below. A native
    // <input type="date"> paints dd/mm/aaaa or mm/dd/aaaa from the browser's own
    // UI locale, which no attribute overrides: `lang` is only a hint that Safari
    // and Firefox may honour. What we cannot control is a browser set to another
    // language. The value sent to the API is always the ISO yyyy-MM-dd.
    <form lang="pt-BR" className="wishlist-form" onSubmit={handleSubmit} noValidate>
      <div className="form-grid">
        <FormField label="Nome do item" error={errors.name}>
          <input
            ref={nameRef}
            className="input"
            maxLength={150}
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              clearErrors('name')
            }}
          />
        </FormField>
        <div className="wishlist-form-pair">
          <FormField label="Prioridade">
            <select
              className="select"
              value={priority}
              onChange={(event) => setPriority(event.target.value as WishlistPriority)}
            >
              {Object.entries(PRIORITY_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Status">
            <select
              className="select"
              value={status}
              onChange={(event) => setStatus(event.target.value as WishlistStatus)}
            >
              {Object.entries(STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </FormField>
        </div>
        <div className="wishlist-form-pair">
          <FormField label="Categoria (opcional)">
            <select
              className="select"
              value={categoryId}
              onChange={(event) => setCategoryId(event.target.value)}
            >
              <option value="">Sem categoria</option>
              {(categories.data ?? [])
                .filter((category) => category.active)
                .map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
            </select>
          </FormField>
          <FormField label="Data desejada (opcional)">
            <input
              className="input"
              type="date"
              value={desiredDate}
              onChange={(event) => setDesiredDate(event.target.value)}
            />
          </FormField>
        </div>
        {initial ? (
          <FormField
            label="Moeda"
            hint="A moeda não pode ser alterada depois que o item é criado."
          >
            <input className="input" readOnly value={currencyLabel(initial.currency)} />
          </FormField>
        ) : (
          <FormField label="Moeda" error={errors.currency}>
            <select
              ref={currencyRef}
              className="select"
              value={currency ?? ''}
              onChange={(event) => {
                if (isCurrencyCode(event.target.value)) {
                  setChosenCurrency(event.target.value)
                  // The amounts are read in this currency: their messages are stale.
                  clearErrors('currency', 'reference', 'target')
                }
              }}
            >
              {!currency && <option value="">Selecione a moeda</option>}
              {currencyOptions.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.label}
                </option>
              ))}
            </select>
          </FormField>
        )}
        <div className="wishlist-form-pair">
          <FormField
            label={`Preço de referência${currencySuffix}`}
            hint="Preço típico observado."
            error={errors.reference}
          >
            <input
              ref={referenceRef}
              className="input"
              inputMode={wholeUnits ? 'numeric' : 'decimal'}
              placeholder={amountPlaceholder}
              value={referencePrice}
              onChange={(event) => {
                setReferencePrice(event.target.value)
                clearErrors('reference')
              }}
            />
          </FormField>
          <FormField
            label={`Preço alvo${currencySuffix}`}
            hint="Quanto você quer pagar."
            error={errors.target}
          >
            <input
              ref={targetRef}
              className="input"
              inputMode={wholeUnits ? 'numeric' : 'decimal'}
              placeholder={amountPlaceholder}
              value={targetPrice}
              onChange={(event) => {
                setTargetPrice(event.target.value)
                clearErrors('target')
              }}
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
        {/* The actions stay in view while the fields scroll (wishlist.css), so a
            server error that arrives after the click is shown here, beside them. */}
        <div className="wishlist-form-foot">
          {submitError != null && (
            <div role="alert" className="field-error">
              {errorMessage(submitError)}
            </div>
          )}
          <FormActions
            busy={busy || awaitingCurrency}
            busyLabel={busy ? 'Salvando…' : 'Adicionar item'}
            submitLabel={initial ? 'Salvar' : 'Adicionar item'}
            onCancel={onCancel}
          />
        </div>
      </div>
    </form>
  )
}
