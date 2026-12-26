import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Archive,
  ArchiveRestore,
  Banknote,
  ChevronDown,
  CircleDollarSign,
  CircleMinus,
  Ellipsis,
  Landmark,
  Pencil,
  PiggyBank,
  Plus,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import ActionMenu from '../../components/ActionMenu'
import { ConvertedRateNote, MissingRateNotice } from '../../components/CurrencyStat'
import Dialog from '../../components/Dialog'
import Money from '../../components/Money'
import PageHeader from '../../components/PageHeader'
import useRecordConfirmation from '../../components/useRecordConfirmation'
import { EmptyState, ErrorState, LoadingCards, writeFailure } from '../../components/states'
import type { CurrencyTotals } from '../../lib/money'
import { ACCOUNT_TYPE_LABELS, type AccountType } from '../shared/types'
import AccountDeleteDialog from './AccountDeleteDialog'
import AccountForm from './AccountForm'
import AccountsRing from './AccountsRing'
import {
  serverMessage,
  useAccountsOverview,
  useCreateAccount,
  useDeleteAccount,
  useUpdateAccount,
} from './api'
import { partColour } from './partColour'
import type { Account, AccountRequest } from './types'
import './accounts.css'

/**
 * Where keyboard focus goes once the control that held it has been replaced,
 * and what the list has to look like before that is possible.
 */
type FocusRequest =
  | { kind: 'toggle'; id: number; archived: boolean }
  | { kind: 'list'; removedId: number }
  // A saved balance can move a line to the other list, taking its button away.
  | { kind: 'edit'; id: number }

const ARCHIVED_PANEL_ID = 'accounts-archived-panel'

/** The type of an account as a picture; the word for it is already on the row. */
const TYPE_ICONS: Record<AccountType, LucideIcon> = {
  CHECKING: Landmark,
  SAVINGS: PiggyBank,
  CASH: Banknote,
  OTHER: CircleDollarSign,
}

/**
 * What has to be said under the currency groups, which already carry one total
 * each:
 *
 * <ul>
 *   <li>base: everything is in the user's own currency; nothing more to say;
 *   <li>estimate: the API converted it completely, one foreign currency or
 *       several: a figure in another currency, not a repeat of a group total;
 *   <li>native: one foreign currency and no complete conversion;
 *   <li>mixed: several currencies and no complete conversion.
 * </ul>
 *
 * It classifies the payload and computes nothing from it.
 */
type TotalKind = 'base' | 'estimate' | 'native' | 'mixed'

function totalKind(totals: CurrencyTotals): TotalKind {
  if (totals.baseComplete) return 'base'
  if (totals.converted?.status === 'COMPLETE' && totals.converted.amount !== null) {
    return 'estimate'
  }
  return totals.homogeneousCurrency !== null ? 'native' : 'mixed'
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
  /** The colour of this account's part of the ring; none if it has no part. */
  colour: string | undefined
  marked: boolean
  onPoint: (id: number | null) => void
  onFocusRow: (id: number) => void
  onBlurRow: (id: number) => void
  archiving: boolean
  error: unknown
  /** A delete refused after its confirmation was closed. */
  deleteError: unknown
  onEdit: (account: Account) => void
  onToggleArchive: (account: Account) => void
  onDelete: (account: Account) => void
}

/**
 * One account: name, type, opening balance, current balance and the actions.
 * The list heading is for the eye only, so the current balance also says what
 * it is in text.
 */
function AccountRow({
  account,
  colour,
  marked,
  onPoint,
  onFocusRow,
  onBlurRow,
  archiving,
  error,
  deleteError,
  onEdit,
  onToggleArchive,
  onDelete,
}: AccountRowProps) {
  const TypeIcon = TYPE_ICONS[account.type]
  return (
    <li
      // A part of the ring hands the focus to its line by this id.
      id={`account-row-${account.id}`}
      tabIndex={-1}
      className={`account-row${account.archived ? ' account-archived' : ''}`}
      data-marked={marked ? '' : undefined}
      onMouseEnter={() => onPoint(account.id)}
      onMouseLeave={() => onPoint(null)}
      onFocus={() => onFocusRow(account.id)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onBlurRow(account.id)
      }}
    >
      {/* The type as a picture, filled with the colour of the account's part. */}
      <span
        className={`account-type-tile${colour ? ' account-type-tile-part' : ''}`}
        style={colour ? { background: colour } : undefined}
        aria-hidden="true"
      >
        <TypeIcon size={16} strokeWidth={1.75} aria-hidden="true" />
      </span>

      <div className="account-title">
        <h3 className="account-name">{account.name}</h3>
        {account.archived && <span className="badge badge-neutral">Arquivada</span>}
      </div>

      <div className="account-meta">
        <p className="account-type">{ACCOUNT_TYPE_LABELS[account.type]}</p>
        <p className="account-opening">
          Saldo inicial: <Money value={account.openingBalance} currency={account.currency} />
        </p>
      </div>

      <p className="account-balance">
        <span className="visually-hidden">Saldo atual: </span>
        {/* Only a negative balance is coloured: a screen of green balances
            says nothing and competes with the primary action. */}
        <Money
          value={account.currentBalance}
          currency={account.currency}
          className={account.currentBalance < 0 ? 'money-negative' : ''}
        />
      </p>

      <div className="account-actions">
        <button
          id={`account-edit-${account.id}`}
          type="button"
          className="btn btn-ghost btn-icon account-edit"
          onClick={() => onEdit(account)}
          aria-label={`Editar ${account.name}`}
          title="Editar"
        >
          <Pencil size={18} strokeWidth={1.75} aria-hidden="true" />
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
          {writeFailure(
            `Não foi possível excluir “${account.name}”`,
            `“${account.name}”`,
            deleteError,
            serverMessage(deleteError),
          )}
        </p>
      )}
    </li>
  )
}

/** What the currency totals of one sheet could not, or could, be converted into. */
function SheetSummary({
  scope,
  totals,
}: {
  scope: 'ativas' | 'arquivadas'
  totals: CurrencyTotals
}) {
  const kind = totalKind(totals)
  const converted = totals.converted ?? null

  if (kind === 'base') return null

  if (kind === 'native') {
    return (
      <div className="accounts-summary">
        <p className="accounts-summary-note">
          Valor em {totals.homogeneousCurrency}, não em {totals.baseCurrency}
        </p>
        {converted && converted.status !== 'COMPLETE' && (
          <MissingRateNotice converted={converted} />
        )}
      </div>
    )
  }

  if (kind === 'estimate' && converted && converted.amount !== null) {
    return (
      <div className="accounts-summary">
        <p className="accounts-summary-total">
          <span className="accounts-summary-label">
            {scope === 'ativas'
              ? `Total estimado em ${totals.baseCurrency}`
              : `Total estimado em ${totals.baseCurrency}, contas arquivadas`}
          </span>{' '}
          <Money
            value={converted.amount}
            currency={converted.currency}
            className={converted.amount < 0 ? 'money-negative' : ''}
          />
        </p>
        <ConvertedRateNote converted={converted} />
      </div>
    )
  }

  return (
    <div className="accounts-summary">
      <p className="accounts-summary-label">Saldo por moeda, sem total convertido completo</p>
      {converted ? (
        <MissingRateNotice converted={converted} />
      ) : (
        <p className="accounts-summary-note" role="note">
          Sem total consolidado: converter {totals.unconvertedCurrencies.join(', ')} para{' '}
          {totals.baseCurrency} exige cotações, que ainda não existem no Finora.
        </p>
      )}
    </div>
  )
}

type RenderRow = (account: Account, colour?: string) => ReactNode

interface Marking {
  marked: number | null
  onPoint: (id: number | null) => void
  onFocusPart: (id: number | null) => void
  onChoose: (id: number) => void
}

/** A list of accounts under the words that say what its columns are. */
function AccountList({ heading, children }: { heading: ReactNode; children: ReactNode }) {
  return (
    <>
      <p className="account-list-head">
        {heading}
        <span aria-hidden="true">Saldo atual</span>
      </p>
      <ul className="account-list">{children}</ul>
    </>
  )
}

/**
 * The accounts of one currency. With a ring (the active accounts), those below
 * zero come first in a place of their own, then the others from the largest to
 * the smallest, in the order of the parts. Without one (the archived), a plain
 * list in the order of the API.
 */
function CurrencyGroup({
  currency,
  total,
  accounts,
  renderRow,
  marking,
  alone,
}: {
  currency: Account['currency']
  total: number | undefined
  accounts: Account[]
  renderRow: RenderRow
  marking: Marking | null
  /** The only currency of its sheet. */
  alone: boolean
}) {
  const below = marking
    ? accounts
        .filter((account) => account.currentBalance < 0)
        .sort((a, b) => a.currentBalance - b.currentBalance)
    : []
  const rest = marking
    ? accounts
        .filter((account) => account.currentBalance >= 0)
        .sort((a, b) => b.currentBalance - a.currentBalance)
    : accounts
  const parts = marking ? rest.filter((account) => account.currentBalance > 0) : []
  const colours = new Map(parts.map((account, index) => [account.id, partColour(index)]))
  // A currency on its own, or with many accounts, takes the full width.
  const wide = alone || accounts.length > 4

  return (
    <div
      className={`accounts-group${wide ? ' accounts-group-wide' : ''}`}
      role="group"
      aria-label={`Contas em ${currency}`}
    >
      <div className={`accounts-group-layout${marking ? ' accounts-group-pictured' : ''}`}>
        <div className="accounts-group-head">
          <p className="accounts-group-heading">
            <span className="accounts-group-code">{currency}</span>
            {total !== undefined && (
              <span className="accounts-group-total">
                <span className="accounts-group-total-label">total</span>{' '}
                <Money
                  variant={marking ? 'hero' : 'list'}
                  value={total}
                  currency={currency}
                  className={total < 0 ? 'money-negative' : ''}
                />
              </span>
            )}
          </p>
        </div>

        {marking && (
          <div className="accounts-picture">
            {parts.length > 0 ? (
              <>
                <AccountsRing currency={currency} parts={parts} {...marking} />
                {below.length > 0 && (
                  <p className="accounts-picture-note">
                    O anel mostra as contas com saldo acima de zero; as abaixo de zero ficam fora
                    dele.
                  </p>
                )}
              </>
            ) : (
              <p className="accounts-picture-note accounts-picture-none">
                Nenhuma conta com saldo acima de zero: não há partes para desenhar.
              </p>
            )}
          </div>
        )}

        <div className="accounts-lists">
          {below.length > 0 && (
            <div className="accounts-below">
              <AccountList
                heading={
                  <span className="accounts-below-title">
                    <CircleMinus size={16} strokeWidth={2} aria-hidden="true" />
                    Abaixo de zero: {below.length} {below.length === 1 ? 'conta' : 'contas'}
                  </span>
                }
              >
                {below.map((account) => renderRow(account))}
              </AccountList>
            </div>
          )}
          {rest.length > 0 && (
            <div className="accounts-held">
              <AccountList heading={<span aria-hidden="true">Conta</span>}>
                {rest.map((account) => renderRow(account, colours.get(account.id)))}
              </AccountList>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/**
 * The accounts of one scope, a group per currency in the order the API totals
 * them, each with the subtotal the API returned. No money figure is summed here.
 * The total across currencies, or why there is none, comes first.
 */
function BalanceSheet({
  scope,
  totals,
  accounts,
  renderRow,
  marking = null,
}: {
  scope: 'ativas' | 'arquivadas'
  totals: CurrencyTotals
  accounts: Account[]
  renderRow: RenderRow
  marking?: Marking | null
}) {
  // An account is never dropped because the totals do not name its currency.
  const currencies = new Set([
    ...totals.byCurrency.map((entry) => entry.currency),
    ...accounts.map((account) => account.currency),
  ])
  return (
    <section className="accounts-sheet" aria-label={`Saldo das contas ${scope}`}>
      <SheetSummary scope={scope} totals={totals} />
      <div className="accounts-groups">
        {[...currencies].map((currency) => (
          <CurrencyGroup
            key={currency}
            currency={currency}
            total={totals.byCurrency.find((entry) => entry.currency === currency)?.amount}
            accounts={accounts.filter((account) => account.currency === currency)}
            renderRow={renderRow}
            marking={marking}
            alone={currencies.size === 1}
          />
        ))}
      </div>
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
  const deletion = useRecordConfirmation({
    mutation: useDeleteAccount(),
    idOf: (account: Account) => account.id,
    variablesOf: (account: Account) => account,
  })
  const deleting = deletion.record

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<Account | null>(null)
  const [notice, setNotice] = useState('')
  const [archivedOpen, setArchivedOpen] = useState(false)
  // The account marked in both the ring and the list: the one under the
  // pointer, else the one with the focus.
  const [pointed, setPointed] = useState<number | null>(null)
  const [focused, setFocused] = useState<number | null>(null)
  const marked = pointed ?? focused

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
    } else if (request.kind === 'edit') {
      // The dialog already gave the focus back where its opener survived.
      if (document.activeElement === document.body) {
        document.getElementById(`account-edit-${request.id}`)?.focus()
      }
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
      if (editing) focusRequest.current = { kind: 'edit', id: saved.id }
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
    deletion.open(account)
  }

  function confirmDelete() {
    deletion.send((_data, target) => {
      focusRequest.current = { kind: 'list', removedId: target.id }
      setNotice(`Conta "${target.name}" excluída.`)
    })
  }

  const accounts = overview.data?.accounts ?? []
  const active = accounts.filter((account) => !account.archived)
  const archived = accounts.filter((account) => account.archived)
  const archivingId = archiveMutation.isPending ? archiveMutation.variables?.account.id : undefined
  const archiveFailedId = archiveMutation.isError ? archiveMutation.variables?.account.id : undefined

  // Focus is the latest word: it takes over from a pointer left resting.
  function focusAccount(id: number | null) {
    if (id !== null) setPointed(null)
    setFocused(id)
  }

  const marking: Marking = {
    marked,
    onPoint: setPointed,
    onFocusPart: focusAccount,
    onChoose: (id) => document.getElementById(`account-row-${id}`)?.focus(),
  }

  function renderRow(account: Account, colour?: string) {
    return (
      <AccountRow
        key={account.id}
        account={account}
        colour={colour}
        marked={marked === account.id}
        onPoint={setPointed}
        onFocusRow={focusAccount}
        onBlurRow={(id) => setFocused((current) => (current === id ? null : current))}
        archiving={archivingId === account.id}
        error={archiveFailedId === account.id ? archiveMutation.error : null}
        deleteError={
          deletion.lateRefusals.find((refusal) => refusal.id === account.id)?.error ?? null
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
          <h2 ref={listHeadingRef} tabIndex={-1} className="accounts-section-title">
            Contas ativas
          </h2>

          {active.length > 0 ? (
            <BalanceSheet
              scope="ativas"
              totals={overview.data.totals}
              accounts={active}
              renderRow={renderRow}
              marking={marking}
            />
          ) : (
            <p className="accounts-empty-note">
              Nenhuma conta ativa. Crie uma nova conta ou desarquive uma existente.
            </p>
          )}

          {archived.length > 0 && (
            <section className="accounts-archived" aria-label="Contas arquivadas">
              {/* Closed until asked for: archived accounts are history, not
                  what the page is for. */}
              <h2 className="accounts-archived-heading">
                <button
                  ref={archivedToggleRef}
                  type="button"
                  className="accounts-archived-toggle"
                  aria-expanded={archivedOpen}
                  aria-controls={ARCHIVED_PANEL_ID}
                  onClick={() => setArchivedOpen((open) => !open)}
                >
                  {`Contas arquivadas (${archived.length})`}
                  <ChevronDown
                    size={18}
                    strokeWidth={1.75}
                    aria-hidden="true"
                    className="accounts-archived-chevron"
                  />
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
                <BalanceSheet
                  scope="arquivadas"
                  totals={overview.data.archivedTotals}
                  accounts={archived}
                  renderRow={renderRow}
                />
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
        busy={deletion.sending}
        blocked={deletion.blocked}
        error={deletion.error}
        onConfirm={confirmDelete}
        onCancel={deletion.close}
      />
    </div>
  )
}
