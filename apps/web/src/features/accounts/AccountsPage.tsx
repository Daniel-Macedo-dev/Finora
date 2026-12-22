import { useEffect, useRef, useState } from 'react'
import {
  Archive,
  ArchiveRestore,
  Banknote,
  ChevronDown,
  CircleDollarSign,
  Ellipsis,
  Landmark,
  Pencil,
  PiggyBank,
  Plus,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import ActionMenu from '../../components/ActionMenu'
import CurrencyStat from '../../components/CurrencyStat'
import Dialog from '../../components/Dialog'
import Money from '../../components/Money'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState, LoadingCards } from '../../components/states'
import type { CurrencyTotals } from '../../lib/money'
import { ACCOUNT_TYPE_LABELS, type AccountType } from '../shared/types'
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

const ARCHIVED_PANEL_ID = 'accounts-archived-panel'

/** The type of an account as a picture; the word for it is already on the row. */
const TYPE_ICONS: Record<AccountType, LucideIcon> = {
  CHECKING: Landmark,
  SAVINGS: PiggyBank,
  CASH: Banknote,
  OTHER: CircleDollarSign,
}

/**
 * What the API returned for a total, in the order the figure is chosen:
 *
 * <ul>
 *   <li>base: everything is already in the base currency;
 *   <li>estimate: a mixed balance the API converted completely, an estimate;
 *   <li>native: a single foreign currency, with no complete conversion;
 *   <li>mixed: several currencies and no complete conversion.
 * </ul>
 *
 * Mirrors the branches of {@link CurrencyStat}; it classifies the payload and
 * computes nothing from it.
 */
type TotalKind = 'base' | 'estimate' | 'native' | 'mixed'

function totalKind(totals: CurrencyTotals): TotalKind {
  if (totals.baseComplete) return 'base'
  if (totals.converted?.status === 'COMPLETE' && totals.converted.amount !== null) {
    return 'estimate'
  }
  if (totals.homogeneous && totals.homogeneousCurrency !== null) return 'native'
  return 'mixed'
}

/**
 * The visible label of a total: only a completely converted one is called an
 * estimate, and one that could not be converted says so.
 */
function totalLabel(
  kind: TotalKind,
  totals: CurrencyTotals,
  scope: 'ativas' | 'arquivadas',
): string {
  switch (kind) {
    case 'estimate':
      return scope === 'ativas'
        ? `Total estimado em ${totals.baseCurrency}`
        : `Total estimado em ${totals.baseCurrency}, contas arquivadas`
    case 'native':
      return `Saldo das contas ${scope} em ${totals.homogeneousCurrency}`
    case 'mixed':
      return 'Saldo por moeda, sem total convertido completo'
    default:
      return `Saldo das contas ${scope}`
  }
}

/** The sentence under the title: true for whichever total the page shows. */
function pageDescription(kind: TotalKind | null, totals: CurrencyTotals | null): string {
  const own = 'Saldo de cada conta na sua própria moeda'
  if (kind === 'estimate' && totals) {
    return `${own}; o total é uma estimativa convertida em ${totals.baseCurrency}.`
  }
  if (kind === 'mixed') {
    return `${own}; ainda não há total convertido completo.`
  }
  return `${own}.`
}

interface AccountRowProps {
  account: Account
  archiving: boolean
  error: unknown
  /** A delete refused after its confirmation was closed. */
  deleteError: unknown
  onEdit: (account: Account) => void
  onToggleArchive: (account: Account) => void
  onDelete: (account: Account) => void
}

/**
 * One entry of the ledger: what the account is, what it holds, what can be done
 * to it. A light row of its own, because each account is an object you act on;
 * "Editar" is the one visible action and the rest sits in a labelled menu.
 */
function AccountRow({
  account,
  archiving,
  error,
  deleteError,
  onEdit,
  onToggleArchive,
  onDelete,
}: AccountRowProps) {
  const TypeIcon = TYPE_ICONS[account.type]
  return (
    <li className={`account-row${account.archived ? ' account-archived' : ''}`}>
      <span className="account-type-tile" aria-hidden="true">
        <TypeIcon size={20} strokeWidth={1.75} aria-hidden="true" />
      </span>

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
          className="btn btn-secondary account-edit"
          onClick={() => onEdit(account)}
          aria-label={`Editar ${account.name}`}
        >
          <Pencil size={16} strokeWidth={1.75} aria-hidden="true" />
          Editar
        </button>
        <ActionMenu
          label={`Ações de ${account.name}`}
          trigger={
            <button
              // The list hands the focus back to this row by this id.
              id={`account-toggle-${account.id}`}
              type="button"
              className="btn btn-ghost btn-icon account-menu-trigger"
              aria-label={`Mais ações de ${account.name}`}
            >
              <Ellipsis size={20} strokeWidth={1.75} aria-hidden="true" />
            </button>
          }
          items={[
            {
              label: account.archived ? 'Desarquivar' : 'Arquivar',
              icon: account.archived ? (
                <ArchiveRestore size={18} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Archive size={18} strokeWidth={1.75} aria-hidden="true" />
              ),
              disabled: archiving,
              onSelect: () => onToggleArchive(account),
            },
            {
              label: 'Excluir',
              icon: <Trash2 size={18} strokeWidth={1.75} aria-hidden="true" />,
              danger: true,
              divided: true,
              onSelect: () => onDelete(account),
            },
          ]}
        />
      </div>

      {error != null && (
        <p role="alert" className="field-error account-error">
          {serverMessage(error)}
        </p>
      )}
      {deleteError != null && (
        <p role="alert" className="field-error account-error">
          {serverMessage(deleteError)}
        </p>
      )}
    </li>
  )
}

/**
 * The balance of a group of accounts, exactly as the API grouped it.
 *
 * <p>The active total is the page's one large number when it is a single
 * figure; when the currencies cannot be consolidated they are listed one per
 * currency at figure size, so none is made to look like "the" balance. A
 * converted total is labelled as the estimate it is, and the currencies it was
 * made from stay beside it as a strip, one chip per entry the API returned.
 */
function TotalsPanel({
  scope,
  totals,
  hero = false,
}: {
  scope: 'ativas' | 'arquivadas'
  totals: CurrencyTotals
  hero?: boolean
}) {
  // One figure only when the API returned one. Nothing is computed here.
  const kind = totalKind(totals)
  const single = kind !== 'mixed'
  // The region keeps one stable name whatever the visible label says.
  const regionLabel = `Saldo das contas ${scope}`
  const label = totalLabel(kind, totals, scope)
  const tier = hero && single ? 'accounts-total-display' : 'accounts-total-figure'
  // When the currencies are already listed by CurrencyStat there is nothing to
  // repeat; the strip is for a single figure that sums several currencies.
  const strip = hero && single && totals.byCurrency.length > 1
  return (
    <section
      className={`accounts-total ${tier}${hero ? ' enter' : ''}`}
      aria-label={regionLabel}
    >
      <div className="accounts-total-main">
        <p className="accounts-total-label">{label}</p>
        <CurrencyStat totals={totals} />
      </div>
      {strip && (
        <ul className="accounts-currency-strip" aria-label="Saldo por moeda">
          {totals.byCurrency.map((entry) => (
            <li key={entry.currency} className="accounts-chip">
              <span className="currency-total-code">{entry.currency}</span>{' '}
              <Money value={entry.amount} currency={entry.currency} />
            </li>
          ))}
        </ul>
      )}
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
  const [archivedOpen, setArchivedOpen] = useState(false)

  const listHeadingRef = useRef<HTMLHeadingElement>(null)
  const emptyActionRef = useRef<HTMLSpanElement>(null)
  const archivedToggleRef = useRef<HTMLButtonElement>(null)
  const focusRequest = useRef<FocusRequest | null>(null)

  // A removed or moved row takes its menu with it, which would drop keyboard
  // focus on <body>. The request is only honoured once the list on screen shows
  // the outcome, so it is checked after every render until it can be. A row
  // that went into the collapsed archived section has no visible control, so
  // focus goes to the disclosure that holds it.
  useEffect(() => {
    const request = focusRequest.current
    if (!request || !overview.data) return
    const rows = overview.data.accounts
    if (request.kind === 'toggle') {
      if (rows.find((row) => row.id === request.id)?.archived !== request.archived) return
      const target =
        request.archived && !archivedOpen
          ? archivedToggleRef.current
          : document.getElementById(`account-toggle-${request.id}`)
      target?.focus()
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

  // Opening or closing the confirmation forgets the last outcome, but never of a
  // delete still on its way: reset() would detach from it, dropping its mutate()
  // callbacks and hiding its error.
  function openDelete(account: Account) {
    setNotice('')
    if (!deleteMutation.isPending) deleteMutation.reset()
    setDeleting(account)
  }

  function closeDelete() {
    if (!deleteMutation.isPending) deleteMutation.reset()
    setDeleting(null)
  }

  function confirmDelete() {
    if (!deleting) return
    const target = deleting
    deleteMutation.mutate(target, {
      onSuccess: () => {
        focusRequest.current = { kind: 'list', removedId: target.id }
        setDeleting((current) => (current?.id === target.id ? null : current))
        setNotice(`Conta "${target.name}" excluída.`)
      },
    })
  }

  const accounts = overview.data?.accounts ?? []
  const active = accounts.filter((account) => !account.archived)
  const archived = accounts.filter((account) => account.archived)
  const archivingId = archiveMutation.isPending ? archiveMutation.variables?.account.id : undefined
  const archiveFailedId = archiveMutation.isError ? archiveMutation.variables?.account.id : undefined
  // One mutation serves every row: its error belongs to the account it was sent
  // for, and is shown on that row when the confirmation is no longer open.
  const deleteFailedHere = deleteMutation.variables?.id === deleting?.id

  function renderRow(account: Account) {
    return (
      <AccountRow
        key={account.id}
        account={account}
        archiving={archivingId === account.id}
        error={archiveFailedId === account.id ? archiveMutation.error : null}
        deleteError={
          !deleteFailedHere && deleteMutation.variables?.id === account.id
            ? deleteMutation.error
            : null
        }
        onEdit={openEdit}
        onToggleArchive={handleToggleArchive}
        onDelete={openDelete}
      />
    )
  }

  const hasAccounts = overview.data !== undefined && accounts.length > 0
  // The sentence under the title follows the total below it. Without accounts
  // there is no total to describe, so it says only what is always true.
  const activeTotals = overview.data?.totals ?? null
  const kind = hasAccounts && active.length > 0 && activeTotals ? totalKind(activeTotals) : null

  return (
    <div className="accounts-page">
      <PageHeader
        title="Contas"
        description={pageDescription(kind, activeTotals)}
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
            {active.length > 0 && activeTotals && kind ? (
              <>
                <TotalsPanel hero scope="ativas" totals={activeTotals} />
                <ul className="account-list">{active.map(renderRow)}</ul>
              </>
            ) : (
              <p className="accounts-empty-note">
                Nenhuma conta ativa. Crie uma nova conta ou desarquive uma existente.
              </p>
            )}
          </section>

          {archived.length > 0 && (
            <section className="accounts-section" aria-label="Contas arquivadas">
              {/* Closed until asked for: archived accounts are history, not
                  what the page is for. */}
              <h2 className="accounts-section-title accounts-archived-heading">
                <button
                  ref={archivedToggleRef}
                  type="button"
                  className="accounts-archived-toggle"
                  aria-expanded={archivedOpen}
                  aria-controls={ARCHIVED_PANEL_ID}
                  onClick={() => setArchivedOpen((open) => !open)}
                >
                  <ChevronDown
                    size={18}
                    strokeWidth={1.75}
                    aria-hidden="true"
                    className="accounts-archived-chevron"
                  />
                  {`Contas arquivadas (${archived.length})`}
                </button>
              </h2>
              <div
                id={ARCHIVED_PANEL_ID}
                className="accounts-archived-panel"
                hidden={!archivedOpen}
              >
                <p className="accounts-section-note">
                  Arquivadas ficam fora do saldo disponível, mas preservam o histórico.
                </p>
                <TotalsPanel scope="arquivadas" totals={overview.data.archivedTotals} />
                <ul className="account-list">{archived.map(renderRow)}</ul>
              </div>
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
        error={deleteFailedHere ? deleteMutation.error : null}
        onConfirm={confirmDelete}
        onCancel={closeDelete}
      />
    </div>
  )
}
