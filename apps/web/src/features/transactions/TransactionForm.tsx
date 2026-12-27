import { useId, useRef, useState, type CSSProperties, type FormEvent, type Ref } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import { Regua } from '../../components/signature'
import { errorMessage } from '../../components/states'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldTitle } from '../../components/ui/field'
import { Input } from '../../components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '../../components/ui/input-group'
import { NativeSelect, NativeSelectOption } from '../../components/ui/native-select'
import { Textarea } from '../../components/ui/textarea'
import { Toggle } from '../../components/ui/toggle'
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
import DateField from './DateField'
import { displayToIso, isoToDisplay } from './dateInput'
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
          <Field className="tx-col-mode">
            <FieldTitle id="tx-type-label">Tipo</FieldTitle>
            {/* Two buttons, each a stop of its own. A press always chooses its
                side, the chosen one too, and so asks for the category again. */}
            <div role="group" aria-labelledby="tx-type-label" className="flex w-full flex-wrap items-center gap-2">
              <Toggle
                variant="outline"
                className="flex-1 gap-1.5"
                pressed={type === 'EXPENSE'}
                onPressedChange={() => handleTypeChange('EXPENSE')}
              >
                <span className="tx-type-dot" data-tone="negative" aria-hidden="true" />
                Despesa
              </Toggle>
              <Toggle
                variant="outline"
                className="flex-1 gap-1.5"
                pressed={type === 'INCOME'}
                onPressedChange={() => handleTypeChange('INCOME')}
              >
                <span className="tx-type-dot" data-tone="positive" aria-hidden="true" />
                Receita
              </Toggle>
            </div>
          </Field>

          {/* The date: dd/mm/aaaa typed as text, because the native control
              follows the browser's locale and can show mm/dd/yyyy on a pt-BR page. */}
          <div className="tx-col-date">
            <FormField kit label="Data" error={errors.date}>
              <DateField value={dateText} onChange={setDateText} />
            </FormField>
          </div>

          <div className={chooseCurrency ? 'tx-col-amount' : 'tx-col-amount tx-col-wide'}>
            <Field>
              <FieldLabel htmlFor={amountId}>{`Valor (${currency})`}</FieldLabel>
              <InputGroup>
                {/* The sign appears with the first digit, not before: an empty
                    field has no sign to show. */}
                <InputGroupAddon aria-hidden="true">
                  <InputGroupText className="gap-1 tabular-nums">
                    {!isBlankAmount(amount) && (
                      <span className={type === 'INCOME' ? 'text-success' : 'text-foreground'}>
                        {type === 'INCOME' ? '+' : '−'}
                      </span>
                    )}
                    <span>{currencySymbol}</span>
                  </InputGroupText>
                </InputGroupAddon>
                <InputGroupInput
                  ref={amountRef}
                  id={amountId}
                  className="tabular-nums"
                  inputMode={wholeUnits ? 'numeric' : 'decimal'}
                  autoComplete="off"
                  placeholder={wholeUnits ? '0' : '0,00'}
                  value={amount}
                  aria-invalid={errors.amount ? true : undefined}
                  aria-describedby={errors.amount ? `${amountId}-error` : undefined}
                  onChange={(event) => setAmount(event.target.value)}
                />
              </InputGroup>
              {errors.amount && <FieldError id={`${amountId}-error`}>{errors.amount}</FieldError>}
            </Field>
          </div>

          {chooseCurrency && (
            <div className="tx-col-currency">
              <FormField kit label="Moeda">
                <NativeSelect
                  className="w-full"
                  value={currency}
                  onChange={(event) => {
                    if (isCurrencyCode(event.target.value)) {
                      setChosenCurrency(event.target.value)
                      setErrors((current) => ({ ...current, amount: undefined }))
                    }
                  }}
                >
                  {currencyOptions.map((option) => (
                    <NativeSelectOption key={option.code} value={option.code} title={option.label}>
                      {option.code}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </FormField>
            </div>
          )}

          <div className="tx-span">
            <FormField kit label="Descrição" error={errors.description}>
              <Input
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
              <Field aria-labelledby={categoryLabelId}>
                <FieldTitle id={categoryLabelId}>Categoria</FieldTitle>
                <FieldDescription>{NO_LIST}</FieldDescription>
              </Field>
            ) : (
              <FormField
                kit
                label="Categoria"
                error={errors.categoryId}
                // An edit keeps its select, for the record's own category. After a
                // lost save nothing by the buttons gives the reason, so it is here.
                hint={noList && lostSave ? NO_LIST : undefined}
              >
                <NativeSelect
                  // Room for the chosen category's dot, ahead of its name.
                  className={chosenCategory ? 'w-full [&>select]:pl-6' : 'w-full'}
                  value={categoryId}
                  data-dot={chosenCategory ? '' : undefined}
                  style={
                    chosenCategory
                      ? ({ '--select-dot': dotColor(chosenCategory.id) } as CSSProperties)
                      : undefined
                  }
                  onChange={(event) => setCategoryId(event.target.value)}
                >
                  <NativeSelectOption value="">Escolher categoria</NativeSelectOption>
                  {/* A record's own category stays visible while the list lacks it. */}
                  {initial && !chosenCategory && categoryId === String(initial.category.id) && (
                    <NativeSelectOption value={categoryId}>{initial.category.name}</NativeSelectOption>
                  )}
                  {activeCategories.map((category) => (
                    <NativeSelectOption key={category.id} value={category.id}>
                      {category.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </FormField>
            )}
          </div>

          {/* Everything below can be left alone: a calibrated rule says so, and
              the fields sit recessed in a linen tray. */}
          <div className="tx-span tx-optional">
            <div className="tx-optional-head">
              <span className="text-sm font-medium text-muted-foreground">Detalhes opcionais</span>
              <Regua />
            </div>
            <FieldGroup className="tx-optional-tray rounded-xl bg-muted p-4">
              <FormField kit label="Conta (opcional)">
                <NativeSelect
                  className="w-full"
                  value={accountId}
                  onChange={(event) => setAccountId(event.target.value)}
                >
                  <NativeSelectOption value="">Sem conta vinculada</NativeSelectOption>
                  {/* Without an option the select would read as "no account". */}
                  {initial?.account &&
                    !(accounts.data ?? []).some((account) => account.id === initial.account?.id) && (
                      <NativeSelectOption value={initial.account.id}>{initial.account.name}</NativeSelectOption>
                    )}
                  {openAccounts.map((account) => (
                    <NativeSelectOption key={account.id} value={account.id}>
                      {account.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </FormField>

              <FormField kit label="Forma de pagamento (opcional)">
                <NativeSelect
                  className="w-full"
                  value={paymentMethod}
                  onChange={(event) => setPaymentMethod(event.target.value)}
                >
                  <NativeSelectOption value="">Não informada</NativeSelectOption>
                  {paymentMethodOptions.map(([value, label]) => (
                    <NativeSelectOption key={value} value={value}>
                      {label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </FormField>

              {type === 'EXPENSE' && !initial?.legacyCredit && (
                <FieldDescription>
                  Foi no cartão de crédito? <Link to="/credit-cards">Registre na área de Cartões</Link>
                </FieldDescription>
              )}

              <FormField kit label="Observações (opcional)">
                <Textarea
                  maxLength={2000}
                  placeholder="Algum detalhe que queira lembrar"
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                />
              </FormField>
            </FieldGroup>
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
        kit
        busy={busy}
        submitLabel={initial ? 'Salvar alterações' : 'Adicionar transação'}
        onCancel={onCancel}
      />
    </form>
  )
}
