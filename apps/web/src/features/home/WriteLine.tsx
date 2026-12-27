import { useId, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { useConnectionNotice } from '../../components/connectionNotice'
import { errorMessage } from '../../components/states'
import { invalidateFinancialData } from '../../lib/financialData'
import { parseMoneyInput, type CurrencyCode } from '../../lib/money'
import { todayIso } from '../../lib/month'
import { useAccounts, useCategories } from '../shared/api'
import { useCreateTransaction } from '../transactions/api'
import { refused } from './model'
import { useFocusAfter } from './useFocusAfter'
import { useKeptOnScreen } from './useKeptOnScreen'

const UNCONFIRMED = 'Não deu para confirmar se o gasto foi salvo. Confira em "Anotado hoje" antes de anotar de novo.'

/** Today's writing line: one expense, without leaving the statement. */
export default function WriteLine({ baseCurrency, offline }: { baseCurrency: CurrencyCode; offline: boolean }) {
  const id = useId()
  const accounts = useAccounts()
  const categories = useCategories('EXPENSE')
  const create = useCreateTransaction()
  const queryClient = useQueryClient()
  /** Set at the press itself: a second one can arrive before the next render. */
  const sending = useRef(false)
  const refusal = useConnectionNotice()?.refusal
  const [amount, setAmount] = useState('')
  const [description, setDescription] = useState('')
  const [accountId, setAccountId] = useState<string | null>(null)
  const [categoryId, setCategoryId] = useState('')
  const [wrong, setWrong] = useState('')
  const [saved, setSaved] = useState('')
  // What the line says under its fields may be a save that was recorded.
  const doubt = !wrong && create.error != null && !refused(create.error)
  const unconfirmed = useKeptOnScreen(create.isPending, doubt)

  const open = (accounts.data ?? []).filter((account) => !account.archived)
  const chosen = accountId ?? String(open[0]?.id ?? '')
  const account = open.find((entry) => String(entry.id) === chosen)
  const currency = account?.currency ?? baseCurrency
  // The statement starts with an account: until there is one, nothing is written here.
  const noAccount = accounts.data !== undefined && open.length === 0
  // A list that failed to load says nothing about which accounts there are.
  const unread = !offline && open.length === 0
    && (accounts.isError || accounts.errorUpdatedAt > accounts.dataUpdatedAt)

  const focusAfter = useFocusAfter()
  // What "Tentar novamente" gives way to: the amount, or the link to the accounts.
  const afterRetry = () => document.getElementById(`${id}-amount`) ?? document.getElementById(`${id}-first`)

  if (unread) {
    return (
      <p className="home-error">
        As contas não carregaram.{' '}
        <button type="button" className="home-link" data-offline-allowed="true" onClick={() => focusAfter(accounts.refetch(), afterRetry)}>
          Tentar novamente
        </button>
      </p>
    )
  }

  if (noAccount) {
    return (
      <p className="home-note">
        Para anotar um gasto, <Link id={`${id}-first`} to="/accounts">cadastre uma conta</Link>.
      </p>
    )
  }

  return (
    <form
      className="home-write"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        if (sending.current || offline) return
        setSaved('')
        if (refusal) return setWrong(refusal)
        const value = parseMoneyInput(amount, currency)
        if (value === null || value <= 0) return setWrong('Informe um valor maior que zero.')
        if (!description.trim()) return setWrong('Diga com o que você gastou.')
        if (!categoryId) return setWrong('Escolha uma categoria.')
        setWrong('')
        sending.current = true
        // No currency: the account has its own, and without one the API uses
        // the base currency, which this screen may not have read.
        create.mutate(
          {
            type: 'EXPENSE',
            amount: value,
            description: description.trim(),
            date: todayIso(),
            categoryId: Number(categoryId),
            accountId: account?.id ?? null,
          },
          {
            onSuccess: () => {
              // Whatever was typed while it was being saved stays.
              setAmount((now) => (now === amount ? '' : now))
              setDescription((now) => (now === description ? '' : now))
              setSaved('Gasto anotado.')
            },
            // It may have been saved: what was written today is read again.
            onError: (failure) => {
              if (!refused(failure)) invalidateFinancialData(queryClient)
            },
            onSettled: () => {
              sending.current = false
            },
          },
        )
      }}
    >
      <label htmlFor={`${id}-amount`}>Gastei</label>
      <input id={`${id}-amount`} className="input" inputMode="decimal" placeholder="0,00" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <input id={`${id}-what`} className="input" aria-label="Com o quê" placeholder="com o quê?" maxLength={200} autoComplete="off" value={description} onChange={(e) => setDescription(e.target.value)} />
      {/* What the entry will use, in sight and one touch from another choice. */}
      <label className="visually-hidden" htmlFor={`${id}-account`}>de</label>
      <select id={`${id}-account`} className="select home-write-account" value={chosen} onChange={(e) => setAccountId(e.target.value)}>
        {open.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        <option value="">Sem conta</option>
      </select>
      <select className="select home-write-category" aria-label="Categoria" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
        <option value="">Categoria</option>
        {(categories.data ?? []).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
      </select>
      {/* Filled once there is something it would record. */}
      <button type="submit" className={`btn ${amount.trim() && !offline ? 'btn-primary' : 'btn-secondary'} home-save`} data-offline-allowed="true" disabled={offline} aria-disabled={create.isPending || undefined}>
        Anotar
      </button>
      <p className="home-write-said" role="status">{saved}</p>
      {(wrong || unconfirmed || create.error != null) && (
        <p className="home-error home-write-wide" role="alert">{wrong || (refused(create.error) ? errorMessage(create.error) : UNCONFIRMED)}</p>
      )}
    </form>
  )
}
