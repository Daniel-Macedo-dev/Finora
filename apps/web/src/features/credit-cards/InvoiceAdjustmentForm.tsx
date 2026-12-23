import { useState, type FormEvent } from 'react'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { ApiError } from '../../lib/api'
import {
  currencyFractionDigits,
  isBlankAmount,
  readMoneyInput,
  type CurrencyCode,
  type MoneyReading,
} from '../../lib/money'
import { useCategories } from '../shared/api'
import { ADJUSTMENT_KIND_LABELS, type AdjustmentKind, type AdjustmentRequest } from './types'

const MAX_DESCRIPTION_LENGTH = 200

const KINDS = Object.keys(ADJUSTMENT_KIND_LABELS) as AdjustmentKind[]

/** Debits are expenses, so the API files them under an expense category. */
const KINDS_WITH_CATEGORY: ReadonlySet<AdjustmentKind> = new Set([
  'FEE',
  'INTEREST',
  'OTHER_DEBIT',
])

interface InvoiceAdjustmentFormProps {
  /** The invoice's currency: the adjustment is entered, and stored, in it. */
  currency: CurrencyCode
  busy: boolean
  submitError: unknown
  onSubmit: (request: AdjustmentRequest) => void
  onCancel: () => void
}

interface FieldErrors {
  description?: string
  amount?: string
  categoryId?: string
}

function validateAmount(raw: string, currency: CurrencyCode): MoneyReading {
  const notPositive = 'Informe um valor maior que zero.'
  if (isBlankAmount(raw)) {
    return { error: notPositive }
  }
  const reading = readMoneyInput(raw, currency)
  if (reading.error === undefined && reading.value <= 0) {
    return { error: notPositive }
  }
  return reading
}

export default function InvoiceAdjustmentForm({
  currency,
  busy,
  submitError,
  onSubmit,
  onCancel,
}: InvoiceAdjustmentFormProps) {
  const [kind, setKind] = useState<AdjustmentKind>('FEE')
  const [description, setDescription] = useState('')
  const [amount, setAmount] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})

  const categories = useCategories('EXPENSE')
  const activeCategories = (categories.data ?? []).filter(
    (category) => category.active || String(category.id) === categoryId,
  )
  const needsCategory = KINDS_WITH_CATEGORY.has(kind)

  function handleKindChange(next: AdjustmentKind) {
    setKind(next)
    // A "pick a category" error belongs to the previous kind's rules.
    setErrors((current) => ({ ...current, categoryId: undefined }))
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const nextErrors: FieldErrors = {}
    const trimmed = description.trim()
    if (!trimmed) {
      nextErrors.description = 'Informe a descrição do ajuste.'
    } else if (trimmed.length > MAX_DESCRIPTION_LENGTH) {
      nextErrors.description = `A descrição pode ter no máximo ${MAX_DESCRIPTION_LENGTH} caracteres.`
    }
    const parsed = validateAmount(amount, currency)
    if (parsed.error) {
      nextErrors.amount = parsed.error
    }
    if (needsCategory && !categoryId) {
      nextErrors.categoryId = 'Selecione a categoria do ajuste.'
    }
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) {
      return
    }
    onSubmit({
      kind,
      description: trimmed,
      amount: parsed.value!,
      // Credits and store refunds take no category: never send a stale pick.
      ...(needsCategory ? { categoryId: Number(categoryId) } : {}),
    })
  }

  const serverFieldErrors = submitError instanceof ApiError ? submitError.fieldErrors : []

  return (
    <form onSubmit={handleSubmit} noValidate className="cc-form">
      <div className="form-grid">
        <div className="form-columns">
          <FormField label="Tipo">
            <select
              className="select"
              value={kind}
              onChange={(event) => handleKindChange(event.target.value as AdjustmentKind)}
            >
              {KINDS.map((option) => (
                <option key={option} value={option}>
                  {ADJUSTMENT_KIND_LABELS[option]}
                </option>
              ))}
            </select>
          </FormField>

          <FormField label={`Valor (${currency})`} error={errors.amount}>
            <input
              className="input cc-amount-input"
              inputMode={currencyFractionDigits(currency) === 0 ? 'numeric' : 'decimal'}
              placeholder={currencyFractionDigits(currency) === 0 ? '0' : '0,00'}
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </FormField>
        </div>

        {needsCategory && (
          <FormField label="Categoria" error={errors.categoryId}>
            <select
              className="select"
              value={categoryId}
              onChange={(event) => {
                setCategoryId(event.target.value)
                setErrors((current) => ({ ...current, categoryId: undefined }))
              }}
            >
              <option value="">Selecione…</option>
              {activeCategories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
          </FormField>
        )}

        <FormField label="Descrição" error={errors.description}>
          <input
            className="input"
            autoComplete="off"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </FormField>
      </div>

      {/* Held at the bottom of the dialog, outside the grid so it can stick. */}
      <div className="cc-form-foot">
        <p className="cc-payment-note">
          Tarifas, juros e outros débitos aumentam o total da fatura; créditos e estornos da loja
          o reduzem. O ajuste pode ser estornado depois, e o registro permanece no histórico.
        </p>

        {submitError != null && (
          <div role="alert" className="field-error">
            {serverFieldErrors.length > 0
              ? serverFieldErrors.map((fieldError) => fieldError.message).join(' ')
              : errorMessage(submitError)}
          </div>
        )}

        <FormActions busy={busy} submitLabel="Registrar ajuste" onCancel={onCancel} />
      </div>
    </form>
  )
}
