import { useState, type FormEvent } from 'react'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { ApiError } from '../../lib/api'
import {
  currencyFractionDigits,
  formatMoney,
  isBlankAmount,
  moneyInputText,
  readMoneyInput,
  type MoneyReading,
} from '../../lib/money'
import { todayIso } from '../../lib/month'
import { useCategories } from '../shared/api'
import { dateHint } from './date-hint'
import InstallmentPreview from './InstallmentPreview'
import type { CardPurchase, CreditCard, PurchaseRequest } from './types'

interface CreditPurchaseFormProps {
  card: CreditCard
  initial?: CardPurchase
  busy: boolean
  submitError: unknown
  onSubmit: (request: PurchaseRequest) => void
  onCancel: () => void
}

interface FieldErrors {
  description?: string
  totalAmount?: string
  purchaseDate?: string
  categoryId?: string
  installmentCount?: string
}

export default function CreditPurchaseForm({
  card,
  initial,
  busy,
  submitError,
  onSubmit,
  onCancel,
}: CreditPurchaseFormProps) {
  const [description, setDescription] = useState(initial?.description ?? '')
  const [merchant, setMerchant] = useState(initial?.merchant ?? '')
  const [categoryId, setCategoryId] = useState(initial ? String(initial.category.id) : '')
  const [purchaseDate, setPurchaseDate] = useState(initial?.purchaseDate ?? todayIso())
  const [totalAmount, setTotalAmount] = useState(
    moneyInputText(initial?.totalAmount, card.currency),
  )
  const [installmentCount, setInstallmentCount] = useState(
    initial ? String(initial.installmentCount) : '1',
  )
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [errors, setErrors] = useState<FieldErrors>({})

  const categories = useCategories('EXPENSE')
  const activeCategories = (categories.data ?? []).filter(
    (category) => category.active || String(category.id) === categoryId,
  )

  // A purchase is always in its card's currency; there is nothing to choose.
  const invalidAmount = 'Informe um valor maior que zero.'
  const reading: MoneyReading = isBlankAmount(totalAmount)
    ? { error: invalidAmount }
    : readMoneyInput(totalAmount, card.currency)
  const parsedAmount = reading.value ?? null
  const noCents = currencyFractionDigits(card.currency) === 0
  const parsedCount = Number(installmentCount)

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const nextErrors: FieldErrors = {}
    if (!description.trim()) {
      nextErrors.description = 'Informe a descrição.'
    }
    if (parsedAmount === null || parsedAmount <= 0) {
      nextErrors.totalAmount = reading.error ?? invalidAmount
    }
    if (!purchaseDate) {
      nextErrors.purchaseDate = 'Informe a data da compra.'
    }
    if (!categoryId) {
      nextErrors.categoryId = 'Selecione a categoria.'
    }
    if (!Number.isInteger(parsedCount) || parsedCount < 1 || parsedCount > 120) {
      nextErrors.installmentCount = 'Entre 1 e 120 parcelas.'
    }
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) {
      return
    }
    onSubmit({
      description: description.trim(),
      merchant: merchant.trim() || null,
      categoryId: Number(categoryId),
      purchaseDate,
      totalAmount: parsedAmount!,
      installmentCount: parsedCount,
      notes: notes.trim() || null,
    })
  }

  const serverFieldErrors = submitError instanceof ApiError ? submitError.fieldErrors : []
  const exceedsLimit =
    !initial && parsedAmount !== null && parsedAmount > card.limit.availableLimit

  return (
    <form onSubmit={handleSubmit} noValidate className="cc-form">
      <div className="form-grid">
        <FormField label="Descrição" error={errors.description}>
          <input
            className="input"
            maxLength={200}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Ex.: Notebook"
          />
        </FormField>

        <div className="form-columns">
          <FormField label="Loja (opcional)">
            <input
              className="input"
              maxLength={150}
              value={merchant}
              onChange={(event) => setMerchant(event.target.value)}
            />
          </FormField>

          <FormField label="Categoria" error={errors.categoryId}>
            <select
              className="select"
              value={categoryId}
              onChange={(event) => setCategoryId(event.target.value)}
            >
              <option value="">Selecione…</option>
              {activeCategories.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </select>
          </FormField>

          <FormField
            label="Data da compra"
            error={errors.purchaseDate}
            hint={dateHint(purchaseDate)}
          >
            <input
              className="input"
              type="date"
              value={purchaseDate}
              onChange={(event) => setPurchaseDate(event.target.value)}
            />
          </FormField>

          <FormField label={`Valor total (${card.currency})`} error={errors.totalAmount}>
            <input
              className="input"
              inputMode={noCents ? 'numeric' : 'decimal'}
              placeholder={noCents ? '0' : '0,00'}
              value={totalAmount}
              onChange={(event) => setTotalAmount(event.target.value)}
            />
          </FormField>

          <FormField label="Parcelas" error={errors.installmentCount}>
            <input
              className="input"
              type="number"
              min={1}
              max={120}
              value={installmentCount}
              onChange={(event) => setInstallmentCount(event.target.value)}
            />
          </FormField>
        </div>

        {exceedsLimit && (
          <div role="alert" className="field-error">
            O valor excede o limite disponível de{' '}
            {formatMoney(card.limit.availableLimit, card.currency)}. O Finora rejeitará a
            compra.
          </div>
        )}

        <InstallmentPreview
          total={parsedAmount}
          count={Number.isInteger(parsedCount) ? parsedCount : 0}
          currency={card.currency}
        />

        <FormField label="Observações (opcional)">
          <textarea
            className="textarea"
            maxLength={2000}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
          />
        </FormField>
      </div>

      {/* Held at the bottom of the dialog, outside the grid so it can stick. */}
      <div className="cc-form-foot cc-form-foot-plain">
        {submitError != null && (
          <div role="alert" className="field-error">
            {serverFieldErrors.length > 0
              ? serverFieldErrors.map((fieldError) => fieldError.message).join(' ')
              : errorMessage(submitError)}
          </div>
        )}

        <FormActions
          busy={busy}
          submitLabel={initial ? 'Salvar alterações' : 'Registrar compra'}
          onCancel={onCancel}
        />
      </div>
    </form>
  )
}
