import { useEffect, useRef, useState } from 'react'
import { Archive, ArchiveRestore, Pencil, Plus, Trash2 } from 'lucide-react'
import CurrencyStat from '../../components/CurrencyStat'
import Dialog from '../../components/Dialog'
import Money from '../../components/Money'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState, LoadingCards } from '../../components/states'
import type { CurrencyTotals } from '../../lib/money'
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

interface AccountRowProps {
  account: Account
  archiving: boolean
  error: unknown
  onEdit: (account: Account) => void
  onToggleArchive: (account: Account) => void
  onDelete: (account: Account) => void
}

/**
 * One line of the ledger: what the account is, what it holds, what can be done
 * to it. Rows are ruled lines, not cards: they are entries in a list, not
 * objects.
 */
function AccountRow({
  account,
  archiving,
  error,
  onEdit,
  onToggleArchive,
  onDelete,
}: AccountRowProps) {
  return (
    <li className={`account-row${account.archived ? ' account-archived' : ''}`}>
      <div className="account-title">
        <div className="account-heading">
          <h3 className="account-name">{account.name}</h3>
          {account.archived && <span className="badge badge-neutral">Arquivada</span>}
        </div>
        <p className="account-meta">
          {ACCOUNT_TYPE_LABELS[account.type]} ·{' '}
          <span className="currency-total-code">{account.currency}</span>
        </p>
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

      <p className="account-opening">
        Saldo inicial: <Money value={account.openingBalance} currency={account.currency} />
      </p>

      <div className="account-actions">
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          onClick={() => onEdit(account)}
          aria-label={`Editar ${account.name}`}
        >
          <Pencil size={18} strokeWidth={1.75} aria-hidden="true" />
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
            <ArchiveRestore size={18} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Archive size={18} strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          onClick={() => onDelete(account)}
          aria-label={`Excluir ${account.name}`}
        >
          <Trash2 size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>

      {error != null && (
        <p role="alert" className="field-error account-error">
          {serverMessage(error)}
        </p>
      )}
    </li>
  )
}

/**
 * One figure per currency, exactly as the API grouped them.
 *
 * <p>The active total is the page's one large number when it is a single
 * figure; when the currencies cannot be consolidated they are listed one per
 * currency at figure size, so none is made to look like "the" balance.
 */
function TotalsPanel({
  label,
  totals,
  hero = false,
}: {
  label: string
  totals: CurrencyTotals
  hero?: boolean
}) {
  // One figure only when the API returned one: a single currency, or a mixed
  // balance the API converted completely. Nothing is computed here.
  const single =
    totals.baseComplete ||
    (totals.homogeneous && totals.homogeneousCurrency !== null) ||
    (totals.converted?.status === 'COMPLETE' && totals.converted.amount !== null)
  const tier = hero && single ? 'accounts-total-display' : 'accounts-total-figure'
  return (
    <section className={`accounts-total ${tier}${hero ? ' enter' : ''}`} aria-label={label}>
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

  function renderRow(account: Account) {
    return (
      <AccountRow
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
    <div className="accounts-page">
      <PageHeader
        title="Contas"
        description="Saldos na moeda de cada conta, sem somar moedas diferentes."
        actions={
          hasAccounts ? (
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Plus size={18} strokeWidth={1.75} aria-hidden="true" />
              Nova conta
            </button>
          ) : undefined
        }
      />

      <p role="status" className="accounts-notice">
        {notice}
      </p>

      {overview.isPending ? (
        <LoadingCards variant="rows" count={4} />
      ) : overview.isError ? (
        <ErrorState error={overview.error} onRetry={() => overview.refetch()} />
      ) : accounts.length === 0 ? (
        <EmptyState
          title="Nenhuma conta cadastrada"
          description="Cadastre suas contas com o saldo inicial de cada uma para acompanhar quanto você tem em cada moeda."
          action={
            <span ref={emptyActionRef}>
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                <Plus size={18} strokeWidth={1.75} aria-hidden="true" />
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
                <TotalsPanel
                  hero
                  label="Saldo das contas ativas"
                  totals={overview.data.totals}
                />
                <ul className="account-list">{active.map(renderRow)}</ul>
              </>
            ) : (
              <p className="accounts-empty-note">
                Nenhuma conta ativa. Crie uma nova conta ou desarquive uma existente.
              </p>
            )}
          </section>

          {archived.length > 0 && (
            <section className="accounts-section" aria-labelledby="accounts-archived-heading">
              <h2 id="accounts-archived-heading" className="accounts-section-title">
                Contas arquivadas
              </h2>
              <p className="accounts-section-note">
                Arquivadas ficam fora do saldo disponível, mas preservam o histórico.
              </p>
              <TotalsPanel
                label="Saldo das contas arquivadas"
                totals={overview.data.archivedTotals}
              />
              <ul className="account-list">{archived.map(renderRow)}</ul>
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
    </div>
  )
}
