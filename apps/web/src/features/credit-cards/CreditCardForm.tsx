import { useState, type FormEvent } from 'react'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { ApiError } from '../../lib/api'
import {
  currencyFractionDigits,
  currencyLabel,
  currencyOptions,
  isBlankAmount,
  isCurrencyCode,
  moneyInputText,
  readMoneyInput,
  type CurrencyCode,
  type MoneyReading,
} from '../../lib/money'
import { useBaseCurrency } from '../commitments/api'
import { useAccounts } from '../shared/api'
import { CARD_BRAND_LABELS, type CreditCard, type CreditCardBrand, type CreditCardRequest } from './types'

interface CreditCardFormProps {
  initial?: CreditCard
  busy: boolean
  submitError: unknown
  onSubmit: (request: CreditCardRequest) => void
  onCancel: () => void
}

interface FieldErrors {
  name?: string
  creditLimit?: string
  closingDay?: string
  dueDay?: string
  lastFourDigits?: string
}

export default function CreditCardForm({
  initial,
  busy,
  submitError,
  onSubmit,
  onCancel,
}: CreditCardFormProps) {
  const [name, setName] = useState(initial?.name ?? '')
  const [issuer, setIssuer] = useState(initial?.issuer ?? '')
  const [brand, setBrand] = useState<CreditCardBrand>(initial?.brand ?? 'VISA')
  const [lastFourDigits, setLastFourDigits] = useState(initial?.lastFourDigits ?? '')
  const [creditLimit, setCreditLimit] = useState(
    moneyInputText(initial?.limit.creditLimit, initial?.currency),
  )
  // null = the user has not chosen yet, so the base currency applies.
  const [currencyChoice, setCurrencyChoice] = useState<CurrencyCode | null>(null)
  const settings = useBaseCurrency()
  const [closingDay, setClosingDay] = useState(initial ? String(initial.closingDay) : '')
  const [dueDay, setDueDay] = useState(initial ? String(initial.dueDay) : '')
  const [accountId, setAccountId] = useState(
    initial?.defaultPaymentAccountId ? String(initial.defaultPaymentAccountId) : '',
  )
  const [errors, setErrors] = useState<FieldErrors>({})

  const accounts = useAccounts()

  // What is sent on create: the user's choice, else the base currency, else
  // nothing (undefined while /settings is pending or failed) so the API decides.
  // An immutable card must never be created in a currency nobody picked.
  const resolvedCurrency: CurrencyCode | undefined =
    currencyChoice ?? settings.data?.baseCurrency
  // The card's own currency on edit (immutable). On create, BRL (the first
  // catalogue entry) only stands in for the label and parsing while it is unknown.
  const currency: CurrencyCode = initial
    ? initial.currency
    : (resolvedCurrency ?? currencyOptions[0].code)
  const noCents = currencyFractionDigits(currency) === 0

  // The API refuses a default account in another currency than the card's. The
  // currency that counts is the one that will really be sent, never the display
  // fallback: while it is unknown no account is offered.
  const accountCurrency: CurrencyCode | undefined = initial ? initial.currency : resolvedCurrency
  const openAccounts =
    accountCurrency === undefined
      ? []
      : (accounts.data ?? []).filter(
          (account) =>
            account.currency === accountCurrency &&
            (!account.archived || String(account.id) === accountId),
        )
  // Derived, not stored: what the select shows is what is submitted. On edit
  // the card's default is kept until /accounts has loaded.
  const effectiveAccountId =
    openAccounts.some((account) => String(account.id) === accountId) ||
    (initial !== undefined && accounts.data === undefined)
      ? accountId
      : ''

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const invalidLimit = 'Informe um limite maior que zero.'
    const parsedLimit: MoneyReading = isBlankAmount(creditLimit)
      ? { error: invalidLimit }
      : readMoneyInput(creditLimit, currency)
    const closing = Number(closingDay)
    const due = Number(dueDay)
    const nextErrors: FieldErrors = {}
    if (!name.trim()) {
      nextErrors.name = 'Informe o nome do cartão.'
    }
    if (parsedLimit.error !== undefined || parsedLimit.value <= 0) {
      nextErrors.creditLimit = parsedLimit.error ?? invalidLimit
    }
    if (!Number.isInteger(closing) || closing < 1 || closing > 31) {
      nextErrors.closingDay = 'Dia de fechamento entre 1 e 31.'
    }
    if (!Number.isInteger(due) || due < 1 || due > 31) {
      nextErrors.dueDay = 'Dia de vencimento entre 1 e 31.'
    }
    if (lastFourDigits && !/^\d{4}$/.test(lastFourDigits)) {
      nextErrors.lastFourDigits = 'Use exatamente 4 dígitos.'
    }
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) {
      return
    }
    onSubmit({
      name: name.trim(),
      issuer: issuer.trim() || null,
      brand,
      lastFourDigits: lastFourDigits || null,
      // The currency is chosen once, on create; an update leaves it out.
      ...(initial || !resolvedCurrency ? {} : { currency: resolvedCurrency }),
      creditLimit: parsedLimit.value!,
      closingDay: closing,
      dueDay: due,
      defaultPaymentAccountId: effectiveAccountId ? Number(effectiveAccountId) : null,
    })
  }

  const serverFieldErrors = submitError instanceof ApiError ? submitError.fieldErrors : []

  return (
    <form onSubmit={handleSubmit} noValidate>
      <div className="form-grid">
        <FormField label="Nome do cartão" error={errors.name}>
          <input
            className="input"
            maxLength={100}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Ex.: Nubank Roxinho"
          />
        </FormField>

        <div className="form-columns">
          <FormField label="Bandeira">
            <select
              className="select"
              value={brand}
              onChange={(event) => setBrand(event.target.value as CreditCardBrand)}
            >
              {Object.entries(CARD_BRAND_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </FormField>

          <FormField label="Emissor (opcional)">
            <input
              className="input"
              maxLength={100}
              value={issuer}
              onChange={(event) => setIssuer(event.target.value)}
              placeholder="Ex.: Nu Pagamentos"
            />
          </FormField>

          <FormField label="4 últimos dígitos (opcional)" error={errors.lastFourDigits}>
            <input
              className="input"
              inputMode="numeric"
              maxLength={4}
              value={lastFourDigits}
              onChange={(event) => setLastFourDigits(event.target.value.replace(/\D/g, ''))}
              placeholder="0000"
            />
          </FormField>

          {initial ? (
            <FormField
              label="Moeda"
              hint="A moeda não pode ser alterada depois que o cartão é criado."
            >
              <input className="input" readOnly value={currencyLabel(initial.currency)} />
            </FormField>
          ) : (
            <FormField label="Moeda">
              <select
                className="select"
                value={currency}
                onChange={(event) => {
                  const next = event.target.value
                  if (isCurrencyCode(next)) {
                    setCurrencyChoice(next)
                    setErrors((state) => ({ ...state, creditLimit: undefined }))
                  }
                }}
              >
                {currencyOptions.map((option) => (
                  <option key={option.code} value={option.code}>
                    {option.label}
                  </option>
                ))}
              </select>
            </FormField>
          )}

          <FormField label={`Limite (${currency})`} error={errors.creditLimit}>
            <input
              className="input"
              inputMode={noCents ? 'numeric' : 'decimal'}
              placeholder={noCents ? '0' : '0,00'}
              value={creditLimit}
              onChange={(event) => setCreditLimit(event.target.value)}
            />
          </FormField>

          <FormField label="Dia de fechamento" error={errors.closingDay}>
            <input
              className="input"
              type="number"
              min={1}
              max={31}
              value={closingDay}
              onChange={(event) => setClosingDay(event.target.value)}
            />
          </FormField>

          <FormField label="Dia de vencimento" error={errors.dueDay}>
            <input
              className="input"
              type="number"
              min={1}
              max={31}
              value={dueDay}
              onChange={(event) => setDueDay(event.target.value)}
            />
          </FormField>
        </div>

        <FormField label="Conta padrão de pagamento (opcional)">
          <select
            className="select"
            value={effectiveAccountId}
            onChange={(event) => setAccountId(event.target.value)}
          >
            <option value="">Sem conta padrão</option>
            {openAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </FormField>

        {initial && (
          <p className="cc-form-hint">
            Alterar os dias de fechamento e vencimento afeta apenas as próximas faturas; as
            faturas já criadas mantêm suas datas.
          </p>
        )}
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
          submitLabel={initial ? 'Salvar alterações' : 'Adicionar cartão'}
          onCancel={onCancel}
        />
      </div>
    </form>
  )
}
