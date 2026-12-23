import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { useConnectionNotice } from '../../components/connectionNotice'
import { errorMessage } from '../../components/states'
import { parseMoneyInput, type CurrencyCode } from '../../lib/money'
import { todayIso } from '../../lib/month'
import { useAccounts, useCategories } from '../shared/api'
import { useCreateTransaction } from '../transactions/api'

/** Today's writing line: one expense, without leaving the statement. */
export default function WriteLine({ baseCurrency, offline }: { baseCurrency: CurrencyCode; offline: boolean }) {
  const id = useId()
  const accounts = useAccounts()
  const categories = useCategories('EXPENSE')
  const create = useCreateTransaction()
  const refusal = useConnectionNotice()?.refusal
  const [amount, setAmount] = useState('')
  const [description, setDescription] = useState('')
  const [accountId, setAccountId] = useState<string | null>(null)
  const [categoryId, setCategoryId] = useState('')
  const [wrong, setWrong] = useState('')
  const [saved, setSaved] = useState('')

  const open = (accounts.data ?? []).filter((account) => !account.archived)
  const chosen = accountId ?? String(open[0]?.id ?? '')
  const account = open.find((entry) => String(entry.id) === chosen)
  const currency = account?.currency ?? baseCurrency
  // The statement starts with an account: until there is one, nothing is written here.
  const noAccount = accounts.data !== undefined && open.length === 0

  if (noAccount) {
    return (
      <p className="home-note">
        Para anotar um gasto, <Link to="/accounts">cadastre uma conta</Link>.
      </p>
    )
  }

  return (
    <form
      className="home-write"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        setSaved('')
        if (create.isPending || offline) return
        if (refusal) return setWrong(refusal)
        const value = parseMoneyInput(amount, currency)
        if (value === null || value <= 0) return setWrong('Informe um valor maior que zero.')
        if (!description.trim()) return setWrong('Diga com o que você gastou.')
        if (!categoryId) return setWrong('Escolha uma categoria.')
        setWrong('')
        create.mutate(
          {
            type: 'EXPENSE',
            amount: value,
            description: description.trim(),
            date: todayIso(),
            categoryId: Number(categoryId),
            accountId: account?.id ?? null,
            ...(account ? {} : { currency }),
          },
          {
            onSuccess: () => {
              setAmount('')
              setDescription('')
              setSaved('Gasto anotado.')
            },
          },
        )
      }}
    >
      <label htmlFor={`${id}-amount`}>Gastei</label>
      <input id={`${id}-amount`} className="input" inputMode="decimal" placeholder="0,00" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />
      <input id={`${id}-what`} className="input" aria-label="Com o quê" placeholder="com o quê?" maxLength={200} autoComplete="off" value={description} onChange={(e) => setDescription(e.target.value)} />
      <button type="submit" className="btn btn-secondary home-save" data-offline-allowed="true" disabled={create.isPending || offline}>
        Anotar
      </button>
      {/* What the entry will use, in sight and one touch from another choice. */}
      <div className="home-uses">
        <label htmlFor={`${id}-account`}>de</label>
        <select id={`${id}-account`} className="select" value={chosen} onChange={(e) => setAccountId(e.target.value)}>
          {open.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
          <option value="">Sem conta</option>
        </select>
        <label htmlFor={`${id}-category`}>em</label>
        <select id={`${id}-category`} className="select" aria-label="Categoria" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
          <option value="">Escolher categoria</option>
          {(categories.data ?? []).map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
        </select>
      </div>
      {offline && (
        <p className="home-note home-write-wide">
          {refusal
            ? 'Anotar precisa de conexão.'
            : 'Anotar aqui precisa de conexão; “Anotar gasto”, no alto, entra na fila.'}
        </p>
      )}
      <p className="home-write-said" role="status">{saved}</p>
      {(wrong || create.error != null) && (
        <p className="home-error home-write-wide" role="alert">{wrong || errorMessage(create.error)}</p>
      )}
    </form>
  )
}
