import { useEffect, useRef, useState } from 'react'
import { Archive, ArchiveRestore, Pencil, Plus, Trash2 } from 'lucide-react'
import CurrencyStat from '../../components/CurrencyStat'
import Dialog from '../../components/Dialog'
import Money from '../../components/Money'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState, LoadingCards } from '../../components/states'
import { formatMoney, type CurrencyTotals } from '../../lib/money'
import { ACCOUNT_TYPE_LABELS } from '../shared/types'
import AccountDeleteDialog from './AccountDeleteDialog'
import AccountForm from './AccountForm'
import {
  serverMessage,
  useAccountsOverview,
  useCreateAccount,
  useDeleteAccount,
  useUpdateAccount,
} from './api'
import type { Account, AccountRequest } from './types'
import './accounts.css'

/**
 * Where keyboard focus goes once the control that held it has been replaced,
 * and what the list has to look like before that is possible.
 */
type FocusRequest =
  | { kind: 'toggle'; id: number; archived: boolean }
  | { kind: 'list'; removedId: number }

interface AccountCardProps {
  account: Account
  archiving: boolean
  error: unknown
  onEdit: (account: Account) => void
  onToggleArchive: (account: Account) => void
  onDelete: (account: Account) => void
}

function AccountCard({
  account,
  archiving,
  error,
  onEdit,
  onToggleArchive,
  onDelete,
}: AccountCardProps) {
  return (
    <li className={`card account-card ${account.archived ? 'account-archived' : ''}`.trim()}>
      <div className="account-header">
        <div className="account-title">
          <h3 className="account-name">{account.name}</h3>
          <p className="account-meta">
            {ACCOUNT_TYPE_LABELS[account.type]} ·{' '}
            <span className="currency-total-code">{account.currency}</span>
          </p>
        </div>
        {account.archived && <span className="badge badge-neutral">Arquivada</span>}
      </div>

      <p className="account-balance">
        {/* Only a negative balance is coloured: a screen of green balances
            says nothing and competes with the primary action. */}
        <Money
          value={account.currentBalance}
          currency={account.currency}
          className={account.currentBalance < 0 ? 'money-negative' : ''}
        />
      </p>
      <p className="stat-footnote">
        Saldo inicial: {formatMoney(account.openingBalance, account.currency)}
      </p>

      <div className="account-actions">
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          onClick={() => onEdit(account)}
          aria-label={`Editar ${account.name}`}
        >
          <Pencil size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          id={`account-toggle-${account.id}`}
          className="btn btn-ghost btn-icon"
          onClick={() => onToggleArchive(account)}
          disabled={archiving}
          aria-label={`${account.archived ? 'Desarquivar' : 'Arquivar'} ${account.name}`}
        >
          {account.archived ? (
            <ArchiveRestore size={16} aria-hidden="true" />
          ) : (
            <Archive size={16} aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          onClick={() => onDelete(account)}
          aria-label={`Excluir ${account.name}`}
        >
          <Trash2 size={16} aria-hidden="true" />
        </button>
      </div>

      {error != null && (
        <p role="alert" className="field-error">
          {serverMessage(error)}
        </p>
      )}
    </li>
  )
}

/** One figure per currency, exactly as the API grouped them. */
function TotalsPanel({ label, totals }: { label: string; totals: CurrencyTotals }) {
  return (
    <section className="card accounts-total" aria-label={label}>
      <p className="accounts-total-label">{label}</p>
      <CurrencyStat totals={totals} />
    </section>
  )
}

export default function AccountsPage() {
  const overview = useAccountsOverview()
  const createMutation = useCreateAccount()
  const updateMutation = useUpdateAccount()
  // Archiving has its own mutation so that one row's pending or failed request
  // never disables or reports on another control.
  const archiveMutation = useUpdateAccount()
  const deleteMutation = useDeleteAccount()

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<Account | null>(null)
  const [deleting, setDeleting] = useState<Account | null>(null)
  const [notice, setNotice] = useState('')

  const listHeadingRef = useRef<HTMLHeadingElement>(null)
  const emptyActionRef = useRef<HTMLSpanElement>(null)
  const focusRequest = useRef<FocusRequest | null>(null)

  // A removed or moved row takes its button with it, which would drop keyboard
  // focus on <body>. The request is only honoured once the list on screen shows
  // the outcome, so it is checked after every render until it can be.
  useEffect(() => {
    const request = focusRequest.current
    if (!request || !overview.data) return
    const rows = overview.data.accounts
    if (request.kind === 'toggle') {
      if (rows.find((row) => row.id === request.id)?.archived !== request.archived) return
      document.getElementById(`account-toggle-${request.id}`)?.focus()
    } else {
      if (rows.some((row) => row.id === request.removedId)) return
      const emptyAction = emptyActionRef.current?.querySelector('button')
      ;(listHeadingRef.current ?? emptyAction)?.focus()
    }
    focusRequest.current = null
  })

  function openCreate() {
    setEditing(null)
    createMutation.reset()
    updateMutation.reset()
    setFormOpen(true)
  }

  function openEdit(account: Account) {
    setEditing(account)
    createMutation.reset()
    updateMutation.reset()
    setFormOpen(true)
  }

  function handleSubmit(request: AccountRequest) {
    const onSuccess = (saved: Account) => {
      setFormOpen(false)
      setNotice(`Conta "${saved.name}" ${editing ? 'atualizada' : 'criada'}.`)
    }
    if (editing) {
      updateMutation.mutate({ account: editing, request }, { onSuccess })
    } else {
      createMutation.mutate(request, { onSuccess })
    }
  }

  function handleToggleArchive(account: Account) {
    setNotice('')
    focusRequest.current = null
    const archived = !account.archived
    archiveMutation.mutate(
      {
        account,
        request: {
          name: account.name,
          type: account.type,
          openingBalance: account.openingBalance,
          archived,
        },
      },
      {
        onSuccess: () => {
          focusRequest.current = { kind: 'toggle', id: account.id, archived }
          setNotice(`Conta "${account.name}" ${archived ? 'arquivada' : 'desarquivada'}.`)
        },
      },
    )
  }

  function openDelete(account: Account) {
    setNotice('')
    deleteMutation.reset()
    setDeleting(account)
  }

  function closeDelete() {
    deleteMutation.reset()
    setDeleting(null)
  }

  function confirmDelete() {
    if (!deleting) return
    const target = deleting
    deleteMutation.mutate(target, {
      onSuccess: () => {
        focusRequest.current = { kind: 'list', removedId: target.id }
        setDeleting(null)
        setNotice(`Conta "${target.name}" excluída.`)
      },
    })
  }

  const accounts = overview.data?.accounts ?? []
  const active = accounts.filter((account) => !account.archived)
  const archived = accounts.filter((account) => account.archived)
  const archivingId = archiveMutation.isPending ? archiveMutation.variables?.account.id : undefined
  const archiveFailedId = archiveMutation.isError ? archiveMutation.variables?.account.id : undefined

  function renderCard(account: Account) {
    return (
      <AccountCard
        key={account.id}
        account={account}
        archiving={archivingId === account.id}
        error={archiveFailedId === account.id ? archiveMutation.error : null}
        onEdit={openEdit}
        onToggleArchive={handleToggleArchive}
        onDelete={openDelete}
      />
    )
  }

  const hasAccounts = overview.data !== undefined && accounts.length > 0

  return (
    <>
      <PageHeader
        title="Contas"
        description="Saldos na moeda de cada conta, sem somar moedas diferentes."
        actions={
          hasAccounts ? (
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Plus size={16} aria-hidden="true" />
              Nova conta
            </button>
          ) : undefined
        }
      />

      <p role="status" className="accounts-notice">
        {notice}
      </p>

      {overview.isPending ? (
        <LoadingCards count={3} height={120} />
      ) : overview.isError ? (
        <ErrorState error={overview.error} onRetry={() => overview.refetch()} />
      ) : accounts.length === 0 ? (
        <EmptyState
          title="Nenhuma conta cadastrada"
          description="Cadastre suas contas com o saldo inicial de cada uma para acompanhar quanto você tem em cada moeda."
          action={
            <span ref={emptyActionRef}>
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                <Plus size={16} aria-hidden="true" />
                Nova conta
              </button>
            </span>
          }
        />
      ) : (
        <div className="accounts-content">
          <section className="accounts-section" aria-labelledby="accounts-active-heading">
            <h2
              id="accounts-active-heading"
              ref={listHeadingRef}
              tabIndex={-1}
              className="accounts-section-title"
            >
              Contas ativas
            </h2>
            {active.length > 0 ? (
              <>
                <TotalsPanel label="Saldo das contas ativas" totals={overview.data.totals} />
                <ul className="account-grid">{active.map(renderCard)}</ul>
              </>
            ) : (
              <p className="panel-empty">
                Nenhuma conta ativa. Crie uma nova conta ou desarquive uma existente.
              </p>
            )}
          </section>

          {archived.length > 0 && (
            <section className="accounts-section" aria-labelledby="accounts-archived-heading">
              <h2 id="accounts-archived-heading" className="accounts-section-title">
                Contas arquivadas
              </h2>
              <p className="panel-empty">
                Arquivadas ficam fora do saldo disponível, mas preservam o histórico.
              </p>
              <TotalsPanel
                label="Saldo das contas arquivadas"
                totals={overview.data.archivedTotals}
              />
              <ul className="account-grid">{archived.map(renderCard)}</ul>
            </section>
          )}
        </div>
      )}

      {/* The form can only be opened from a loaded page, so the user's own
          currency is always there to preselect: none is guessed. */}
      {overview.data && (
        <Dialog
          open={formOpen}
          title={editing ? 'Editar conta' : 'Nova conta'}
          onClose={() => setFormOpen(false)}
        >
          <AccountForm
            editing={editing}
            defaultCurrency={overview.data.totals.baseCurrency}
            busy={createMutation.isPending || updateMutation.isPending}
            submitError={editing ? updateMutation.error : createMutation.error}
            onSubmit={handleSubmit}
            onCancel={() => setFormOpen(false)}
          />
        </Dialog>
      )}

      <AccountDeleteDialog
        account={deleting}
        busy={deleteMutation.isPending}
        error={deleteMutation.error}
        onConfirm={confirmDelete}
        onCancel={closeDelete}
      />
    </>
  )
}
