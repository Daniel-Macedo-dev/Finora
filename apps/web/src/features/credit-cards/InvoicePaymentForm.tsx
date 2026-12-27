import { useState, type FormEvent } from 'react'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { ApiError } from '../../lib/api'
import {
  currencyFractionDigits,
  formatMoney,
  isBlankAmount,
  readMoneyInput,
  type MoneyReading,
} from '../../lib/money'
import { todayIso } from '../../lib/month'
import { useAccounts } from '../shared/api'
import { dateHint } from './date-hint'
import type { InvoiceSummary, PaymentRequest } from './types'

interface InvoicePaymentFormProps {
  invoice: InvoiceSummary
  defaultAccountId: number | null
  busy: boolean
  submitError: unknown
  onSubmit: (request: PaymentRequest) => void
  onCancel: () => void
}

interface FieldErrors {
  accountId?: string
  amount?: string
  paidOn?: string
}

export default function InvoicePaymentForm({
  invoice,
  defaultAccountId,
  busy,
  submitError,
  onSubmit,
  onCancel,
}: InvoicePaymentFormProps) {
  // null = the user has not chosen yet, so the card's default account applies.
  const [chosenAccountId, setChosenAccountId] = useState<string | null>(null)
  const [mode, setMode] = useState<'full' | 'partial'>('full')
  const [amount, setAmount] = useState('')
  const [paidOn, setPaidOn] = useState(todayIso())
  const [notes, setNotes] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})

  const accounts = useAccounts()
  const openAccounts = (accounts.data ?? []).filter((account) => !account.archived)

  // An account is only a valid payer in the invoice's own currency: the server
  // refuses cross-currency settlement. Such accounts stay in the list, disabled
  // and explained, and are never selected — not even as the card's default.
  const candidateId = chosenAccountId ?? (defaultAccountId ? String(defaultAccountId) : '')
  const candidate = openAccounts.find((account) => String(account.id) === candidateId)
  const accountId = candidate && candidate.currency === invoice.currency ? candidateId : ''

  const noCents = currencyFractionDigits(invoice.currency) === 0

  // An amount error belongs to the mode it was raised in.
  function changeMode(next: 'full' | 'partial') {
    setMode(next)
    setErrors((state) => ({ ...state, amount: undefined }))
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const invalidAmount = 'Informe um valor maior que zero.'
    // The full amount is the server's figure: it is sent as it is, never re-read.
    const reading: MoneyReading =
      mode === 'full'
        ? { value: invoice.outstandingAmount }
        : isBlankAmount(amount)
          ? { error: invalidAmount }
          : readMoneyInput(amount, invoice.currency)
    const nextErrors: FieldErrors = {}
    if (!accountId) {
      nextErrors.accountId = 'Selecione a conta que pagará a fatura.'
    }
    if (reading.error !== undefined || reading.value <= 0) {
      nextErrors.amount = reading.error ?? invalidAmount
    } else if (reading.value > invoice.outstandingAmount) {
      nextErrors.amount = `O pagamento não pode exceder o valor em aberto (${formatMoney(invoice.outstandingAmount, invoice.currency)}).`
    }
    if (!paidOn) {
      nextErrors.paidOn = 'Informe a data do pagamento.'
    }
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) {
      return
    }
    onSubmit({
      accountId: Number(accountId),
      amount: reading.value!,
      paidOn,
      notes: notes.trim() || null,
    })
  }

  const serverFieldErrors = submitError instanceof ApiError ? submitError.fieldErrors : []

  return (
    <form onSubmit={handleSubmit} noValidate className="cc-form">
      <div className="form-grid">
        <div className="cc-pay-amount">
          <div className="field">
            <span className="cc-mode-label" id="payment-mode-label">
              Valor do pagamento
            </span>
            <div role="group" aria-labelledby="payment-mode-label" className="cc-amount-options">
              <button
                type="button"
                aria-pressed={mode === 'full'}
                className={`btn ${mode === 'full' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => changeMode('full')}
              >
                {/* One flex item: the button's gap must not split the sentence. */}
                <span>
                  Total em aberto (
                  <span className="cc-amount-figure">
                    {formatMoney(invoice.outstandingAmount, invoice.currency)}
                  </span>
                  )
                </span>
              </button>
              <button
                type="button"
                aria-pressed={mode === 'partial'}
                className={`btn ${mode === 'partial' ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => changeMode('partial')}
              >
                Valor parcial
              </button>
            </div>
          </div>

          {/* A typed amount stays, out of sight, under "Total em aberto": closing
              the dialog then still asks. No class when hidden: `.field` would show it. */}
          {(mode === 'partial' || amount !== '') && (
            <div className={mode === 'partial' ? 'field' : undefined} hidden={mode !== 'partial'}>
              <FormField
                label={`Valor parcial (${invoice.currency})`}
                error={mode === 'partial' ? errors.amount : undefined}
              >
                <input
                  className="input cc-amount-input"
                  inputMode={noCents ? 'numeric' : 'decimal'}
                  placeholder={noCents ? '0' : '0,00'}
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                />
              </FormField>
            </div>
          )}
        </div>
        {mode === 'full' && errors.amount && (
          <div role="alert" className="field-error">
            {errors.amount}
          </div>
        )}

        <div className="form-columns cc-pay-account">
          {/* The closed select may cut a long name and the balance after it, so the
              chosen account's balance is repeated in full under the field. */}
          <FormField
            label="Conta"
            error={errors.accountId}
            hint={
              accountId
                ? `Saldo da conta: ${formatMoney(candidate!.currentBalance, candidate!.currency)}`
                : undefined
            }
          >
            <select
              className="select"
              value={accountId}
              onChange={(event) => {
                setChosenAccountId(event.target.value)
                setErrors((state) => ({ ...state, accountId: undefined }))
              }}
            >
              <option value="">Selecione…</option>
              {openAccounts.map((account) => {
                const balance = `${account.name} — saldo ${formatMoney(account.currentBalance, account.currency)}`
                const refused = account.currency !== invoice.currency
                return (
                  <option key={account.id} value={account.id} disabled={refused}>
                    {refused
                      ? `${balance} (conta em ${account.currency}; a fatura é em ${invoice.currency})`
                      : balance}
                  </option>
                )
              })}
            </select>
          </FormField>

          <FormField
            label="Data do pagamento"
            error={errors.paidOn}
            hint={dateHint(paidOn)}
          >
            <input
              className="input"
              type="date"
              value={paidOn}
              onChange={(event) => setPaidOn(event.target.value)}
            />
          </FormField>
        </div>

        <FormField label="Observações (opcional)">
          <textarea
            className="textarea cc-notes"
            rows={2}
            maxLength={2000}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
          />
        </FormField>
      </div>

      {/* Held at the bottom of the dialog: it stays in view when errors make the
          form taller than the window. Outside the grid, so it can stick. */}
      <div className="cc-form-foot">
        <p className="cc-payment-note">
          O pagamento reduz o saldo da conta na data escolhida, mas não registra uma nova
          despesa: as parcelas da fatura já contam como despesa nos seus meses.
        </p>

        {submitError != null && (
          <div role="alert" className="field-error">
            {serverFieldErrors.length > 0
              ? serverFieldErrors.map((fieldError) => fieldError.message).join(' ')
              : errorMessage(submitError)}
          </div>
        )}

        <FormActions busy={busy} submitLabel="Confirmar pagamento" onCancel={onCancel} />
      </div>
    </form>
  )
}
