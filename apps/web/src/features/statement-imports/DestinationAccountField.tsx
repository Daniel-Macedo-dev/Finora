import { useId, useMemo } from 'react'
import { errorMessage } from '../../components/states'
import { currencyLabel } from '../../lib/money'
import { useAccounts } from '../shared/api'
import AccountOptions from './AccountOptions'
import { accountKind } from './account-kind'
import { useChangeAccount, useIsImporting } from './api'
import type { BatchDetail } from './types'

interface DestinationAccountFieldProps {
  batch: BatchDetail
}

/**
 * The batch's destination account: read-only once the batch is locked, editable
 * while it is not.
 *
 * <p>Because the account decides the denomination, changing it changes what the
 * amounts mean — never their value. Nothing is converted; the same numbers are
 * simply read in the newly selected account's currency, which the copy below
 * says outright so the change never looks like a conversion.
 *
 * <p>A batch whose currency the file itself declared can only move between
 * accounts of that currency. The backend refuses the rest before writing
 * anything, and its message names both currencies.
 */
export default function DestinationAccountField({ batch }: DestinationAccountFieldProps) {
  const accounts = useAccounts()
  const changeAccount = useChangeAccount()
  const importing = useIsImporting()
  // The select lives in a definition list rather than a FormField, so the hint
  // and the currency refusal are associated by hand — without this, a reader
  // reaching the control hears its label and nothing about the constraint.
  const fieldId = useId()
  const chosenId = `${fieldId}-chosen`
  const hintId = `${fieldId}-hint`
  const errorId = `${fieldId}-error`

  const editable = batch.status === 'NEEDS_MAPPING' || batch.status === 'PREVIEW_READY'
  const declared = batch.currency.currencySource === 'FILE'
      ? batch.currency.declaredCurrency
      : null

  const eligible = useMemo(
    () =>
      (accounts.data ?? []).filter(
        (account) =>
          !account.archived && (account.type === 'CHECKING' || account.type === 'SAVINGS'),
      ),
    [accounts.data],
  )

  // The closed select shows one line and may ellipsise a long name, so the whole
  // account is also written under it and set as the control's title.
  const current = eligible.find((account) => account.id === batch.accountId)
  const selectedLabel = current ? `${current.name} • ${accountKind(current)}` : undefined
  const describedBy = [current && chosenId, hintId, changeAccount.isError && errorId]
    .filter(Boolean)
    .join(' ')

  if (!editable) {
    return (
      <div>
        <dt>Conta de destino</dt>
        <dd>
          {batch.accountName} • {currencyLabel(batch.currency.accountCurrency)}
        </dd>
      </div>
    )
  }

  return (
    <div className="si-destination-field">
      <dt>
        <label htmlFor="si-destination-account">Conta de destino</label>
      </dt>
      <dd>
        <select
          id="si-destination-account"
          className="select si-select si-account-select"
          value={String(batch.accountId)}
          title={selectedLabel}
          aria-describedby={describedBy}
          aria-invalid={changeAccount.isError ? true : undefined}
          disabled={changeAccount.isPending || importing || eligible.length === 0}
          onChange={(event) =>
            changeAccount.mutate({ batchId: batch.id, accountId: Number(event.target.value) })
          }
        >
          <AccountOptions accounts={eligible} />
        </select>
        {selectedLabel && (
          <span id={chosenId} className="si-destination-chosen">
            {selectedLabel}
          </span>
        )}
        <span id={hintId} className="si-destination-hint">
          {declared !== null
            ? `O arquivo declara ${declared}: só contas em ${declared} podem receber este extrato.`
            : 'Trocar a conta muda a moeda em que os mesmos valores serão lidos. Nenhuma conversão é realizada.'}
        </span>
        {changeAccount.isError && (
          <p id={errorId} className="field-error" role="alert">
            {errorMessage(changeAccount.error)}
          </p>
        )}
      </dd>
    </div>
  )
}
