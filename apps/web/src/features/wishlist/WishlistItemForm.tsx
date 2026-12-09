import { useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { api } from '../../lib/api'
import {
  currencyFractionDigits,
  currencyLabel,
  currencyOptions,
  isCurrencyCode,
  parseMoneyInput,
  type CurrencyCode,
} from '../../lib/money'
import { useCategories } from '../shared/api'
import { amountInput, isFractionOfWholeCurrency, NO_CENTS_MESSAGE } from './api'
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

interface WishlistItemFormProps {
  initial?: WishlistItemDetail
  busy: boolean
  submitError: unknown
  onSubmit: (request: WishlistItemFormRequest) => void
  onCancel: () => void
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
    initial ? amountInput(initial.referencePrice, initial.currency) : '',
  )
  const [targetPrice, setTargetPrice] = useState(
    initial ? amountInput(initial.targetPrice, initial.currency) : '',
  )
  const [desiredDate, setDesiredDate] = useState(initial?.desiredDate ?? '')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [formError, setFormError] = useState<string | null>(null)
  const [chosenCurrency, setChosenCurrency] = useState<CurrencyCode | null>(null)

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
  const currencySuffix = currency ? ` (${currency})` : ''
  const wholeUnits = currency !== undefined && currencyFractionDigits(currency) === 0
  const amountPlaceholder = wholeUnits ? '0' : '0,00'

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!name.trim()) {
      setFormError('Informe o nome do item.')
      return
    }
    if (!currency) {
      setFormError('Escolha a moeda do item.')
      return
    }
    const reference = referencePrice ? parseMoneyInput(referencePrice, currency) : null
    const target = targetPrice ? parseMoneyInput(targetPrice, currency) : null
    if (referencePrice && (reference === null || reference < 0)) {
      setFormError(
        isFractionOfWholeCurrency(referencePrice, currency)
          ? NO_CENTS_MESSAGE
          : 'Preço de referência inválido.',
      )
      return
    }
    if (targetPrice && (target === null || target < 0)) {
      setFormError(
        isFractionOfWholeCurrency(targetPrice, currency)
          ? NO_CENTS_MESSAGE
          : 'Preço alvo inválido.',
      )
      return
    }
    setFormError(null)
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
    <form onSubmit={handleSubmit} noValidate>
      <div className="form-grid">
        <FormField label="Nome do item">
          <input
            className="input"
            maxLength={150}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </FormField>
        <div className="form-columns">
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
          {initial ? (
            <FormField
              label="Moeda"
              hint="A moeda não pode ser alterada depois que o item é criado."
            >
              <input className="input" readOnly value={currencyLabel(initial.currency)} />
            </FormField>
          ) : (
            <FormField label="Moeda">
              <select
                className="select"
                value={currency ?? ''}
                onChange={(event) => {
                  if (isCurrencyCode(event.target.value)) {
                    setChosenCurrency(event.target.value)
                    setFormError(null)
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
          <FormField
            label={`Preço de referência${currencySuffix}`}
            hint="Preço típico observado."
          >
            <input
              className="input"
              inputMode={wholeUnits ? 'numeric' : 'decimal'}
              placeholder={amountPlaceholder}
              value={referencePrice}
              onChange={(event) => setReferencePrice(event.target.value)}
            />
          </FormField>
          <FormField label={`Preço alvo${currencySuffix}`} hint="Quanto você quer pagar.">
            <input
              className="input"
              inputMode={wholeUnits ? 'numeric' : 'decimal'}
              placeholder={amountPlaceholder}
              value={targetPrice}
              onChange={(event) => setTargetPrice(event.target.value)}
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
          submitLabel={initial ? 'Salvar' : 'Adicionar item'}
          onCancel={onCancel}
        />
      </div>
    </form>
  )
}
