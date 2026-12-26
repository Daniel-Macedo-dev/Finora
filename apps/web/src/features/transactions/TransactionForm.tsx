import { useId, useRef, useState, type CSSProperties, type FormEvent, type Ref } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import { Regua } from '../../components/signature'
import { errorMessage } from '../../components/states'
import { api, ApiError, NetworkError, OfflineMutationError, UnconfirmedSaveError } from '../../lib/api'
import { isDesktopApp } from '../../lib/desktop'
import {
  currencyFractionDigits,
  currencyOptions,
  formatMoneyParts,
  isBlankAmount,
  isCurrencyCode,
  moneyInputText,
  readMoneyInput,
  type CurrencyCode,
  type MoneyReading,
} from '../../lib/money'
import { dotColor } from './categoryDot'
import { todayIso } from '../../lib/month'
import { useCategories } from '../shared/api'
import { useAccounts } from '../shared/api'
import { PAYMENT_METHOD_LABELS, type PaymentMethod, type TransactionType } from '../shared/types'
import { displayToIso, isoToDisplay, maskDateInput } from './dateInput'
import type { Transaction, TransactionRequest } from './types'

interface TransactionFormProps {
  initial?: Transaction
  busy: boolean
  submitError: unknown
  /** Why a save cannot be sent or queued right now; nothing is submitted while set. */
  offlineRefusal?: string | null
  /** The amount field, where whoever shows the form puts the cursor. */
  amountRef?: Ref<HTMLInputElement>
  /** A save of this record got no answer: it may have been recorded. */
  lostSave?: boolean
  onSubmit: (request: TransactionRequest) => void
  onCancel: () => void
}

interface FieldErrors {
  amount?: string
  description?: string
  date?: string
  categoryId?: string
}

/** Currency used only while the user's settings have not arrived. */
const FALLBACK_CURRENCY: CurrencyCode = currencyOptions[0].code

/** What the Windows app says of a save that was never sent. */
const NOT_ANSWERED = 'O Finora não respondeu: nada foi salvo.'

const NO_LIST = 'As categorias não carregaram porque o Finora não respondeu.'

export default function TransactionForm({
  initial,
  busy,
  submitError,
  offlineRefusal,
  amountRef,
  lostSave,
  onSubmit,
  onCancel,
}: TransactionFormProps) {
  const [type, setType] = useState<TransactionType>(initial?.type ?? 'EXPENSE')
  const [amount, setAmount] = useState(moneyInputText(initial?.amount, initial?.currency))
  const [description, setDescription] = useState(initial?.description ?? '')
  // Typed and shown as dd/mm/aaaa; converted to ISO only when the request is built.
  const [dateText, setDateText] = useState(isoToDisplay(initial?.date ?? todayIso()))
  const [categoryId, setCategoryId] = useState<string>(
    initial ? String(initial.category.id) : '',
  )
  const [accountId, setAccountId] = useState<string>(
    initial?.account ? String(initial.account.id) : '',
  )
  const [paymentMethod, setPaymentMethod] = useState<string>(initial?.paymentMethod ?? '')
  const [notes, setNotes] = useState(initial?.notes ?? '')
  // Only set once the user picks a currency themselves, so a late-arriving
  // settings response never overrides their choice.
  const [chosenCurrency, setChosenCurrency] = useState<CurrencyCode | null>(null)
  const [errors, setErrors] = useState<FieldErrors>({})
  const formRef = useRef<HTMLFormElement>(null)

  const categories = useCategories(type)
  const accounts = useAccounts()
  // Same cache entry as the settings screen; only the base currency is read here.
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<{ baseCurrency?: CurrencyCode }>('/settings'),
  })

  // The record's currency: fixed on edit, the account's when one is chosen, and
  // the user's pick (default: their base currency) for an account-less create.
  const selectedAccount = initial
    ? undefined
    : (accounts.data ?? []).find((account) => String(account.id) === accountId)
  const settingsCurrency = settings.data?.baseCurrency
  const baseCurrency = isCurrencyCode(settingsCurrency) ? settingsCurrency : FALLBACK_CURRENCY
  const currency: CurrencyCode =
    initial?.currency ?? selectedAccount?.currency ?? chosenCurrency ?? baseCurrency
  const chooseCurrency = !initial && !selectedAccount
  const wholeUnits = currencyFractionDigits(currency) === 0
  const amountId = useId()
  const categoryLabelId = useId()
  // The symbol is formatting only: what Intl prints in front of an amount.
  const currencySymbol = formatMoneyParts(0, currency)?.symbol ?? currency

  // New credit purchases belong to the card flow (invoices, installments,
  // limit); the generic CREDIT method survives only on legacy entries.
  const paymentMethodOptions = Object.entries(PAYMENT_METHOD_LABELS).filter(
    ([value]) => value !== 'CREDIT' || (initial?.legacyCredit && initial.paymentMethod === 'CREDIT'),
  )

  const activeCategories = (categories.data ?? []).filter(
    (category) => category.active || String(category.id) === categoryId,
  )
  const chosenCategory = activeCategories.find((category) => String(category.id) === categoryId)
  const openAccounts = (accounts.data ?? []).filter(
    (account) => !account.archived || String(account.id) === accountId,
  )

  function handleTypeChange(next: TransactionType) {
    setType(next)
    setCategoryId('')
  }

  // Windows app only; the web build words these cases by itself.
  const windowsApp = isDesktopApp()
  // With no answer there is no category to choose, so that is what stops the save.
  const noList = windowsApp && !categories.data && categories.error instanceof NetworkError
  // Only what was never sent may be told that nothing was saved.
  const unsent =
    (noList && !lostSave) || (windowsApp && submitError instanceof OfflineMutationError)
  // A save still out, or one that may have been recorded, is not told it cannot
  // be sent, whatever the connection is now.
  const refusal =
    busy || submitError instanceof UnconfirmedSaveError
      ? null
      : offlineRefusal || (unsent ? NOT_ANSWERED : null)

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    // The reason is already on screen, and the fields keep what was typed.
    if (offlineRefusal || noList) {
      setErrors({})
      // Asking again is how the list arrives once the API answers.
      if (noList) void categories.refetch()
      return
    }
    const invalidAmount = 'Informe um valor maior que zero.'
    const parsedAmount: MoneyReading = isBlankAmount(amount)
      ? { error: invalidAmount }
      : readMoneyInput(amount, currency)
    const nextErrors: FieldErrors = {}
    if (parsedAmount.error !== undefined || parsedAmount.value <= 0) {
      nextErrors.amount = parsedAmount.error ?? invalidAmount
    }
    if (!description.trim()) {
      nextErrors.description = 'Conte brevemente o que foi essa transação.'
    }
    const isoDate = displayToIso(dateText)
    if (!dateText.trim()) {
      nextErrors.date = 'Informe a data.'
    } else if (!isoDate) {
      nextErrors.date = 'Use uma data válida, como 09/12/2026.'
    }
    if (!categoryId) {
      nextErrors.categoryId =
        type === 'INCOME'
          ? 'Escolha uma categoria para organizar o ganho.'
          : 'Escolha uma categoria para organizar o gasto.'
    }
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) {
      // The sheet scrolls under a pinned header and footer: bring the first
      // field that needs attention into view instead of leaving it off screen.
      requestAnimationFrame(() => {
        formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
      })
      return
    }
    onSubmit({
      type,
      amount: parsedAmount.value!,
      ...(chooseCurrency ? { currency } : {}),
      description: description.trim(),
      date: isoDate!,
      categoryId: Number(categoryId),
      accountId: accountId ? Number(accountId) : null,
      paymentMethod: (paymentMethod || null) as PaymentMethod | null,
      notes: notes.trim() || null,
    })
  }

  const serverFieldErrors =
    submitError instanceof ApiError ? submitError.fieldErrors : []

  return (
    <form
      ref={formRef}
      className="tx-form"
      onSubmit={handleSubmit}
      noValidate
      data-type={type === 'INCOME' ? 'income' : 'expense'}
    >
      {/* Only this block scrolls: the dialog header above and the actions below
          stay pinned, so the buttons are never cut by the sheet edge. */}
      <div className="tx-form-body">
        <div className="tx-form-grid">
          <div className="field tx-col-mode">
            <span className="tx-type-label" id="tx-type-label">
              Tipo
            </span>
            <div role="group" aria-labelledby="tx-type-label" className="tx-segment">
              <button
                type="button"
                aria-pressed={type === 'EXPENSE'}
                className="tx-segment-option"
                onClick={() => handleTypeChange('EXPENSE')}
              >
                <span className="tx-segment-dot" data-tone="negative" aria-hidden="true" />
                Despesa
              </button>
              <button
                type="button"
                aria-pressed={type === 'INCOME'}
                className="tx-segment-option"
                onClick={() => handleTypeChange('INCOME')}
              >
                <span className="tx-segment-dot" data-tone="positive" aria-hidden="true" />
                Receita
              </button>
            </div>
          </div>

          {/* The date: dd/mm/aaaa typed as text, because the native control
              follows the browser's locale and can show mm/dd/yyyy on a pt-BR page. */}
          <div className="tx-col-date">
            <FormField label="Data" error={errors.date}>
              <input
                className="input"
                inputMode="numeric"
                autoComplete="off"
                placeholder="dd/mm/aaaa"
                value={dateText}
                onChange={(event) => setDateText(maskDateInput(event.target.value))}
              />
            </FormField>
          </div>

          {/* The amount is the form's hero: a 56px row with the sign and the
              symbol on its left, in the figure's own type. */}
          <div className={chooseCurrency ? 'tx-col-amount' : 'tx-col-amount tx-col-wide'}>
            <div className="field">
              <label htmlFor={amountId}>{`Valor (${currency})`}</label>
              <div className="tx-amount-field" data-invalid={errors.amount ? '' : undefined}>
                {/* The sign appears with the first digit, not before: an empty
                    field has no sign to show. */}
                <span className="tx-amount-prefix" aria-hidden="true">
                  {!isBlankAmount(amount) && (
                    <span className="tx-amount-sign">{type === 'INCOME' ? '+' : '−'}</span>
                  )}
                  <span className="tx-amount-symbol">{currencySymbol}</span>
                </span>
                <input
                  ref={amountRef}
                  id={amountId}
                  className="tx-amount-input"
                  inputMode={wholeUnits ? 'numeric' : 'decimal'}
                  autoComplete="off"
                  placeholder={wholeUnits ? '0' : '0,00'}
                  value={amount}
                  aria-invalid={errors.amount ? true : undefined}
                  aria-describedby={errors.amount ? `${amountId}-error` : undefined}
                  onChange={(event) => setAmount(event.target.value)}
                />
              </div>
              {errors.amount && (
                <span id={`${amountId}-error`} className="field-error" role="alert">
                  {errors.amount}
                </span>
              )}
            </div>
          </div>

          {chooseCurrency && (
            <div className="tx-col-currency">
              <FormField label="Moeda">
                <select
                  className="select tx-select-tall"
                  value={currency}
                  onChange={(event) => {
                    if (isCurrencyCode(event.target.value)) {
                      setChosenCurrency(event.target.value)
                      setErrors((current) => ({ ...current, amount: undefined }))
                    }
                  }}
                >
                  {currencyOptions.map((option) => (
                    <option key={option.code} value={option.code} title={option.label}>
                      {option.code}
                    </option>
                  ))}
                </select>
              </FormField>
            </div>
          )}

          <div className="tx-span">
            <FormField label="Descrição" error={errors.description}>
              <input
                className="input"
                maxLength={200}
                autoComplete="off"
                placeholder="Ex.: Mercado, salário, café"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </FormField>
          </div>

          <div className="tx-span">
            {/* A list that could not be loaded says so instead of standing empty;
                the full reason is by the buttons. */}
            {(offlineRefusal || noList) && !categories.data && !initial ? (
              <div className="field" role="group" aria-labelledby={categoryLabelId}>
                <span className="tx-type-label" id={categoryLabelId}>
                  Categoria
                </span>
                <p className="field-hint">{NO_LIST}</p>
              </div>
            ) : (
              <FormField
                label="Categoria"
                error={errors.categoryId}
                // An edit keeps its select, for the record's own category. After a
                // lost save nothing by the buttons gives the reason, so it is here.
                hint={noList && lostSave ? NO_LIST : undefined}
              >
                <select
                  className="select"
                  value={categoryId}
                  data-dot={chosenCategory ? '' : undefined}
                  style={
                    chosenCategory
                      ? ({ '--select-dot': dotColor(chosenCategory.id) } as CSSProperties)
                      : undefined
                  }
                  onChange={(event) => setCategoryId(event.target.value)}
                >
                  <option value="">Escolher categoria</option>
                  {/* A record's own category stays visible while the list lacks it. */}
                  {initial && !chosenCategory && categoryId === String(initial.category.id) && (
                    <option value={categoryId}>{initial.category.name}</option>
                  )}
                  {activeCategories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </FormField>
            )}
          </div>

          {/* Everything below can be left alone: a calibrated rule says so, and
              the fields sit recessed in a linen tray. */}
          <div className="tx-span tx-optional">
            <div className="tx-optional-head">
              <span className="tx-optional-label">Detalhes opcionais</span>
              <Regua />
            </div>
            <div className="tx-optional-tray">
              <FormField label="Conta (opcional)">
                <select
                  className="select"
                  value={accountId}
                  onChange={(event) => setAccountId(event.target.value)}
                >
                  <option value="">Sem conta vinculada</option>
                  {/* Without an option the select would read as "no account". */}
                  {initial?.account &&
                    !(accounts.data ?? []).some((account) => account.id === initial.account?.id) && (
                      <option value={initial.account.id}>{initial.account.name}</option>
                    )}
                  {openAccounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </FormField>

              <FormField label="Forma de pagamento (opcional)">
                <select
                  className="select"
                  value={paymentMethod}
                  onChange={(event) => setPaymentMethod(event.target.value)}
                >
                  <option value="">Não informada</option>
                  {paymentMethodOptions.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </FormField>

              {type === 'EXPENSE' && !initial?.legacyCredit && (
                <p className="tx-credit-hint tx-span">
                  Foi no cartão de crédito? <Link to="/credit-cards">Registre na área de Cartões</Link>
                </p>
              )}

              <div className="tx-span">
                <FormField label="Observações (opcional)">
                  <textarea
                    className="textarea"
                    maxLength={2000}
                    placeholder="Algum detalhe que queira lembrar"
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                  />
                </FormField>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Outside the scrolling block on purpose: a refusal from the server is
          read next to the button that caused it, wherever the sheet is scrolled. */}
      {(refusal || submitError != null) && (
        <div role="alert" className="field-error tx-form-error">
          {refusal
            || (serverFieldErrors.length > 0
              ? serverFieldErrors.map((fieldError) => fieldError.message).join(' ')
              : errorMessage(submitError))}
        </div>
      )}

      <FormActions
        busy={busy}
        submitLabel={initial ? 'Salvar alterações' : 'Adicionar transação'}
        onCancel={onCancel}
      />
    </form>
  )
}
