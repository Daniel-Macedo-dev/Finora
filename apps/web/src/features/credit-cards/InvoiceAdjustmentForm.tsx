import { useState, type FormEvent } from 'react'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { ApiError } from '../../lib/api'
import { currencyFractionDigits, parseMoneyInput, type CurrencyCode } from '../../lib/money'
import { ADJUSTMENT_KIND_LABELS, type AdjustmentKind, type AdjustmentRequest } from './types'

const MAX_DESCRIPTION_LENGTH = 200

const KINDS = Object.keys(ADJUSTMENT_KIND_LABELS) as AdjustmentKind[]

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
}

/**
 * Yen is shown as "JP¥ 1.500", so that is how people type it. `parseMoneyInput`
 * reads a lone dot as a decimal point, which would turn 1.500 into 1,5 and
 * refuse it; for a currency with no centavos a dot followed by exactly three
 * digits can only be a thousands separator.
 */
function normalizeAmountInput(raw: string, currency: CurrencyCode): string {
  const trimmed = raw.trim()
  if (currencyFractionDigits(currency) === 0 && /^\d{1,3}(\.\d{3})+$/.test(trimmed)) {
    return trimmed.replace(/\./g, '')
  }
  return trimmed
}

function validateAmount(raw: string, currency: CurrencyCode): { value?: number; error?: string } {
  const digits = currencyFractionDigits(currency)
  const value = parseMoneyInput(normalizeAmountInput(raw, currency), currency)
  if (value === null) {
    if (!raw.trim()) {
      return { error: 'Informe um valor maior que zero.' }
    }
    // Would it parse as an ordinary two-decimal amount? Then only the centavos
    // are wrong for this currency.
    if (digits === 0 && parseMoneyInput(raw, 'BRL') !== null) {
      return { error: `${currency} não tem centavos: informe um valor inteiro.` }
    }
    return { error: 'Informe um valor numérico válido.' }
  }
  if (value <= 0) {
    return { error: 'Informe um valor maior que zero.' }
  }
  if (digits > 0 && Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) {
    return { error: 'Use no máximo duas casas decimais.' }
  }
  return { value }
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
  const [errors, setErrors] = useState<FieldErrors>({})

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
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) {
      return
    }
    onSubmit({ kind, description: trimmed, amount: parsed.value! })
  }

  const serverFieldErrors = submitError instanceof ApiError ? submitError.fieldErrors : []

  return (
    <form onSubmit={handleSubmit} noValidate>
      <div className="form-grid">
        <p className="cc-payment-note">
          Tarifas, juros e outros débitos aumentam o total da fatura; créditos e estornos da loja
          o reduzem. O ajuste pode ser estornado depois, e o registro permanece no histórico.
        </p>

        <div className="form-columns">
          <FormField label="Tipo">
            <select
              className="select"
              value={kind}
              onChange={(event) => setKind(event.target.value as AdjustmentKind)}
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
              className="input"
              inputMode={currencyFractionDigits(currency) === 0 ? 'numeric' : 'decimal'}
              placeholder={currencyFractionDigits(currency) === 0 ? '0' : '0,00'}
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </FormField>
        </div>

        <FormField label="Descrição" error={errors.description}>
          <input
            className="input"
            autoComplete="off"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </FormField>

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
