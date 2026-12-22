import { useState, type FormEvent } from 'react'
import { Lock } from 'lucide-react'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import {
  currencyFractionDigits,
  currencyLabel,
  currencyOptions,
  isCurrencyCode,
  parseMoneyInput,
  type CurrencyCode,
} from '../../lib/money'
import { ACCOUNT_TYPE_LABELS, type AccountType } from '../shared/types'
import { serverMessage } from './api'
import type { Account, AccountRequest } from './types'

const ACCOUNT_TYPES = Object.keys(ACCOUNT_TYPE_LABELS) as AccountType[]

interface AccountFormProps {
  /** The account being edited, or null to create one. */
  editing: Account | null
  /** The user's own currency, preselected on create. */
  defaultCurrency: CurrencyCode
  busy: boolean
  submitError: unknown
  onSubmit: (request: AccountRequest) => void
  onCancel: () => void
}

function balanceHint(currency: CurrencyCode): string {
  return currencyFractionDigits(currency) === 0
    ? 'O iene não tem centavos: use apenas valores inteiros.'
    : `Valor em ${currency}, com até 2 casas decimais.`
}

export default function AccountForm({
  editing,
  defaultCurrency,
  busy,
  submitError,
  onSubmit,
  onCancel,
}: AccountFormProps) {
  const [name, setName] = useState(editing?.name ?? '')
  const [type, setType] = useState<AccountType>(editing?.type ?? 'CHECKING')
  const [currency, setCurrency] = useState<CurrencyCode>(defaultCurrency)
  const [balance, setBalance] = useState('')
  const [nameError, setNameError] = useState<string | undefined>()
  const [balanceError, setBalanceError] = useState<string | undefined>()

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      setNameError('Informe o nome da conta.')
      return
    }
    setNameError(undefined)

    if (editing) {
      // The API replaces the whole record, so what the form does not edit goes
      // back as it was. The currency is left out: it cannot change.
      onSubmit({
        name: trimmed,
        type,
        openingBalance: editing.openingBalance,
        archived: editing.archived,
      })
      return
    }

    const opening = balance.trim() === '' ? 0 : parseMoneyInput(balance, currency)
    if (opening === null) {
      setBalanceError(
        // Readable with two decimals (the first catalogue currency) but refused
        // here: only then are centavos the problem.
        currencyFractionDigits(currency) === 0 &&
          parseMoneyInput(balance, currencyOptions[0].code) !== null
          ? 'O iene não tem centavos: informe um valor inteiro.'
          : 'Informe um saldo inicial válido.',
      )
      return
    }
    if (opening < 0) {
      setBalanceError('O saldo inicial não pode ser negativo.')
      return
    }
    setBalanceError(undefined)
    onSubmit({ name: trimmed, type, openingBalance: opening, currency })
  }

  return (
    <form onSubmit={handleSubmit} noValidate>
      <div className="form-grid">
        <FormField label="Nome da conta" error={nameError}>
          <input
            className="input"
            maxLength={100}
            autoComplete="off"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </FormField>

        <FormField label="Tipo">
          <select
            className="select"
            value={type}
            onChange={(event) => setType(event.target.value as AccountType)}
          >
            {ACCOUNT_TYPES.map((value) => (
              <option key={value} value={value}>
                {ACCOUNT_TYPE_LABELS[value]}
              </option>
            ))}
          </select>
        </FormField>

        {editing ? (
          <FormField
            label="Moeda"
            hint="A moeda não pode ser alterada depois que a conta é criada."
          >
            {/* A value, not a field: an <output> is labelled by the Moeda label
                like a control, but nothing about it invites typing. */}
            <output className="account-locked-value">
              <Lock size={16} strokeWidth={1.75} aria-hidden="true" />
              {currencyLabel(editing.currency)}
            </output>
          </FormField>
        ) : (
          <>
            <FormField label="Moeda">
              <select
                className="select"
                value={currency}
                onChange={(event) => {
                  if (isCurrencyCode(event.target.value)) {
                    setCurrency(event.target.value)
                    setBalanceError(undefined)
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

            <FormField label="Saldo inicial" error={balanceError} hint={balanceHint(currency)}>
              <input
                className="input"
                inputMode={currencyFractionDigits(currency) === 0 ? 'numeric' : 'decimal'}
                autoComplete="off"
                placeholder={currencyFractionDigits(currency) === 0 ? '0' : '0,00'}
                value={balance}
                onChange={(event) => setBalance(event.target.value)}
              />
            </FormField>
          </>
        )}

        {submitError != null && (
          <div role="alert" className="field-error">
            {serverMessage(submitError)}
          </div>
        )}
        <FormActions
          busy={busy}
          submitLabel={editing ? 'Salvar' : 'Criar conta'}
          onCancel={onCancel}
        />
      </div>
    </form>
  )
}
