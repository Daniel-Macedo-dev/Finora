import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Plus, Pencil, Trash2, FileUp } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import MonthPicker from '../../components/MonthPicker'
import Money from '../../components/Money'
import Dialog from '../../components/Dialog'
import { EmptyState, ErrorState, LoadingCards, errorMessage } from '../../components/states'
import { currentMonth } from '../../lib/month'
import { formatDate } from '../../lib/format'
import { api } from '../../lib/api'
import type { CurrencyCode } from '../../lib/money'
import { useDebouncedValue } from '../../lib/useDebouncedValue'
import { useDashboard } from '../dashboard/api'
import type { DashboardData } from '../dashboard/types'
import { useAccounts, useCategories } from '../shared/api'
import { PAYMENT_METHOD_LABELS, type TransactionType } from '../shared/types'
import TransactionForm from './TransactionForm'
import {
  useCreateTransaction,
  useDeleteTransaction,
  useTransactions,
  useUpdateTransaction,
} from './api'
import type { Transaction, TransactionRequest } from './types'
import { useOptionalVault } from '../../offline/VaultProvider'
import { localId, projectList } from '../../offline/outbox/projection'
import PendingBadge, { StaleTotalsWarning } from '../offline-sync/PendingBadge'
import './transactions.css'

interface SummaryLine {
  currency: CurrencyCode
  income: number
  expense: number
  result: number
}

/**
 * The month's totals exactly as the dashboard endpoint states them, one line
 * per currency. Nothing is added or converted here: a currency missing from a
 * grouping is a currency with no movement of that kind, so it reads as zero.
 * Anything that does not have the expected shape yields no line at all, so a
 * partial answer never shows a wrong number.
 */
function summaryLines(data: DashboardData | undefined): SummaryLine[] {
  const groups = [data?.income, data?.expense, data?.monthResult]
  if (!data || groups.some((group) => !Array.isArray(group?.byCurrency))) {
    return []
  }
  const [income, expense, result] = groups.map((group) => group!.byCurrency)
  const amountOf = (list: typeof income, currency: CurrencyCode) =>
    list.find((entry) => entry.currency === currency)?.amount ?? 0
  const currencies = [
    ...new Set([...result, ...income, ...expense].map((entry) => entry.currency)),
  ].sort((a, b) =>
    a === data.baseCurrency ? -1 : b === data.baseCurrency ? 1 : a.localeCompare(b),
  )
  return currencies.map((currency) => ({
    currency,
    income: amountOf(income, currency),
    expense: amountOf(expense, currency),
    result: amountOf(result, currency),
  }))
}

/** "Nubank · Pix": the account first, then the method; either may be missing. */
function paymentSummary(transaction: Transaction): string {
  return [
    transaction.account?.name,
    transaction.paymentMethod ? PAYMENT_METHOD_LABELS[transaction.paymentMethod] : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** "09/12/2026" -> day and month for the phone, with the year kept for assistive tech. */
function splitDate(isoDate: string): { short: string; year: string } {
  const full = formatDate(isoDate)
  return full.length === 10 ? { short: full.slice(0, 5), year: full.slice(5) } : { short: full, year: '' }
}

export default function TransactionsPage() {
  const [month, setMonth] = useState(currentMonth())
  const [type, setType] = useState<TransactionType | ''>('')
  const [categoryId, setCategoryId] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<Transaction | null>(null)
  const [deleting, setDeleting] = useState<Transaction | null>(null)

  // Debounce free-text search so typing doesn't fire one request per key.
  const debouncedSearch = useDebouncedValue(search)

  const filters = {
    month,
    type: type || undefined,
    categoryId: categoryId ? Number(categoryId) : undefined,
    search: debouncedSearch || undefined,
    page,
  }
  const transactions = useTransactions(filters)
  const categories = useCategories()
  const accounts = useAccounts()
  // Same cache entry as the settings screen; only the denomination is read here.
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<{ baseCurrency?: CurrencyCode }>('/settings'),
  })
  // The month's own totals (same cache entry as the overview). The list
  // endpoint returns none, and the browser never adds rows up itself.
  const dashboard = useDashboard(month)
  const createMutation = useCreateTransaction()
  const updateMutation = useUpdateTransaction()
  const deleteMutation = useDeleteTransaction()

  function resetToFirstPage() {
    setPage(0)
  }

  const hasFilters = Boolean(search || type || categoryId)
  // Month totals ignore the type, category and search filters, so they are
  // only shown while none of them narrows the list. The list is fetched with the
  // debounced search: after the box is cleared its rows are still the filtered
  // ones until the debounce catches up, so that value counts too.
  const narrowed = hasFilters || Boolean(debouncedSearch)
  const totals = narrowed || dashboard.isError ? [] : summaryLines(dashboard.data)

  function clearFilters() {
    setType('')
    setCategoryId('')
    setSearch('')
    resetToFirstPage()
  }

  function openCreate() {
    setEditing(null)
    createMutation.reset()
    updateMutation.reset()
    setFormOpen(true)
  }

  function openEdit(transaction: Transaction) {
    setEditing(transaction)
    createMutation.reset()
    updateMutation.reset()
    setFormOpen(true)
  }

  function handleSubmit(request: TransactionRequest) {
    const onSuccess = () => {
      setFormOpen(false)
      setEditing(null)
    }
    if (editing) {
      updateMutation.mutate(
        { id: editing.id, request, version: editing.version },
        { onSuccess },
      )
    } else {
      createMutation.mutate(request, { onSuccess })
    }
  }

  function openDelete(transaction: Transaction) {
    deleteMutation.reset()
    setDeleting(transaction)
  }

  function closeDelete() {
    deleteMutation.reset()
    setDeleting(null)
  }

  function handleDelete() {
    if (!deleting) {
      return
    }
    // The dialog stays open on a refusal so the reason is read next to the
    // button that caused it, and the row stays where it was.
    deleteMutation.mutate(deleting, {
      onSuccess: () => setDeleting(null),
    })
  }

  const data = transactions.data
  const vault = useOptionalVault()
  const busy = createMutation.isPending || updateMutation.isPending

  /**
   * The list the user sees is the server page with the queue laid over it. The
   * cached server data is never rewritten, so discarding a pending change
   * restores this view exactly, with nothing to undo.
   */
  const rows = projectList(
    data?.content ?? [],
    vault?.entries ?? [],
    'TRANSACTION',
    (base, entry) => {
      if (entry.operation === 'DELETE') return base
      const payload = entry.payload as Partial<Transaction> & {
        categoryId?: number
        accountId?: number | null
      }
      const category =
        base?.category
        ?? (categories.data ?? []).find((candidate) => candidate.id === payload.categoryId)
        ?? { id: payload.categoryId ?? 0, name: 'Categoria', type: 'EXPENSE' as const }
      if (!base) {
        // The server denominates a new transaction in its account's currency,
        // or in the base currency when none is linked. Until that is known
        // there is nothing honest to label a queued row with.
        const currency =
          payload.accountId != null
            ? (accounts.data ?? []).find((account) => account.id === payload.accountId)?.currency
            : settings.data?.baseCurrency
        if (!currency) return null
        return {
          id: localId(entry.clientResourceId),
          type: payload.type ?? 'EXPENSE',
          amount: Number(payload.amount ?? 0),
          currency,
          description: String(payload.description ?? entry.label),
          date: String(payload.date ?? entry.createdAt.slice(0, 10)),
          category,
          account: null,
          paymentMethod: payload.paymentMethod ?? null,
          legacyCredit: false,
          financiallyActive: true,
          legacyConversionStatus: null,
          generatedCardPurchaseId: null,
          wishlistItemId: null,
          notes: payload.notes ?? null,
          version: 0,
        }
      }
      return {
        ...base,
        type: payload.type ?? base.type,
        amount: Number(payload.amount ?? base.amount),
        description: String(payload.description ?? base.description),
        date: String(payload.date ?? base.date),
        category,
        paymentMethod: payload.paymentMethod ?? base.paymentMethod,
        notes: payload.notes ?? base.notes,
      }
    },
  )

  return (
    <>
      <PageHeader
        title="Transações"
        description="Registre e acompanhe suas receitas e despesas."
        actions={
          <>
            <Link to="/statement-imports" className="btn btn-secondary">
              <FileUp size={16} aria-hidden="true" />
              Importar extrato
            </Link>
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Plus size={16} aria-hidden="true" />
              Nova transação
            </button>
          </>
        }
      />

      <div className="tx-toolbar">
        <MonthPicker
          month={month}
          onChange={(value) => {
            setMonth(value)
            resetToFirstPage()
          }}
        />
        <select
          className="select tx-filter"
          aria-label="Filtrar por tipo"
          value={type}
          onChange={(event) => {
            setType(event.target.value as TransactionType | '')
            resetToFirstPage()
          }}
        >
          <option value="">Todos os tipos</option>
          <option value="EXPENSE">Despesas</option>
          <option value="INCOME">Receitas</option>
        </select>
        <select
          className="select tx-filter"
          aria-label="Filtrar por categoria"
          value={categoryId}
          onChange={(event) => {
            setCategoryId(event.target.value)
            resetToFirstPage()
          }}
        >
          <option value="">Todas as categorias</option>
          {(categories.data ?? []).map((category) => (
            <option key={category.id} value={category.id}>
              {category.name} ({category.type === 'EXPENSE' ? 'despesa' : 'receita'})
            </option>
          ))}
        </select>
        <input
          className="input tx-filter tx-search"
          type="search"
          placeholder="Buscar por descrição…"
          aria-label="Buscar por descrição"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value)
            resetToFirstPage()
          }}
        />
      </div>

      {data && rows.length > 0 && (
        <div className="tx-meta">
          {totals.length > 0 && (
            <section className="tx-summary" aria-labelledby="tx-summary-title">
              <h2 className="tx-summary-title" id="tx-summary-title">
                Resumo do mês
              </h2>
              {totals.map((line) => (
                <dl className="tx-summary-row" key={line.currency}>
                  <div className="tx-stat">
                    <dt>Receitas</dt>
                    <dd>
                      <Money value={line.income} currency={line.currency} signed />
                    </dd>
                  </div>
                  <div className="tx-stat">
                    <dt>Despesas</dt>
                    <dd>
                      <Money value={line.expense} currency={line.currency} />
                    </dd>
                  </div>
                  <div className="tx-stat">
                    <dt>Resultado</dt>
                    <dd>
                      <Money value={line.result} currency={line.currency} signed />
                    </dd>
                  </div>
                </dl>
              ))}
            </section>
          )}
          <p className="tx-count">
            {data.totalPages > 1
              ? `${rows.length} de ${data.totalElements} transações`
              : `${rows.length} ${rows.length === 1 ? 'transação' : 'transações'}`}
          </p>
        </div>
      )}

      {transactions.isPending ? (
        <LoadingCards variant="table" count={6} />
      ) : transactions.isError ? (
        <ErrorState error={transactions.error} onRetry={() => transactions.refetch()} />
      ) : data && rows.length === 0 ? (
        <EmptyState
          title="Nenhuma transação encontrada"
          description={
            hasFilters
              ? 'Nenhuma transação corresponde aos filtros selecionados.'
              : 'Comece registrando sua primeira receita ou despesa deste mês.'
          }
          action={
            hasFilters ? (
              <button type="button" className="btn btn-secondary" onClick={clearFilters}>
                Limpar filtros
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                <Plus size={16} aria-hidden="true" />
                Nova transação
              </button>
            )
          }
        />
      ) : data ? (
        <>
          <StaleTotalsWarning pendingCount={vault?.counts.total ?? 0} />
          <div className="table-wrap sticky tx-ledger">
            <table className="data reflow tx-table">
              <thead>
                <tr>
                  <th scope="col">Data</th>
                  <th scope="col">Descrição</th>
                  <th scope="col">Categoria</th>
                  <th scope="col">Pagamento</th>
                  <th scope="col" data-numeric>
                    Valor
                  </th>
                  <th scope="col">
                    <span className="visually-hidden">Ações</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ item: transaction, pending }) => (
                  <tr key={transaction.id} className={pending ? 'tx-pending' : undefined}>
                    <td className="tx-date" data-secondary data-label="Data">
                      <time dateTime={transaction.date}>
                        {splitDate(transaction.date).short}
                        <span className="tx-date-year">{splitDate(transaction.date).year}</span>
                      </time>
                    </td>
                    <td className="tx-description" data-label="Descrição">
                      <div className="tx-description-line">
                        <span className="tx-description-text" title={transaction.description}>
                          {transaction.description}
                        </span>
                        {pending && <PendingBadge state={pending} />}
                      </div>
                    </td>
                    <td className="tx-category" data-secondary data-label="Categoria">
                      <span className="tx-tag">{transaction.category.name}</span>
                    </td>
                    <td
                      className="tx-payment"
                      data-secondary
                      data-label="Pagamento"
                      data-empty={
                        !transaction.legacyCredit &&
                        !transaction.paymentMethod &&
                        !transaction.account
                          ? ''
                          : undefined
                      }
                    >
                      {transaction.legacyCredit && !transaction.financiallyActive ? (
                        <span
                          className="badge badge-positive"
                          title="Este crédito legado foi convertido em uma compra de cartão real; o registro original permanece apenas como histórico."
                        >
                          Convertida em compra
                        </span>
                      ) : transaction.legacyCredit ? (
                        <Link
                          to="/legacy-credit"
                          className="tx-payment-link"
                          title="Registro de crédito anterior à área de Cartões. Abra a página de crédito legado para convertê-lo em uma compra real."
                        >
                          <span className="badge badge-warning">Crédito legado</span>
                        </Link>
                      ) : transaction.paymentMethod || transaction.account ? (
                        // Account first, then the method: "Nubank · Pix". A quiet
                        // second line; the phone shows only the badges above.
                        <span
                          className="tx-payment-text"
                          title={paymentSummary(transaction)}
                        >
                          {paymentSummary(transaction)}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td data-numeric data-label="Valor">
                      {/* Only income is tinted: a ledger full of red reads as an
                          alarm. The sign and the currency carry the meaning. */}
                      <Money
                        value={
                          transaction.type === 'EXPENSE'
                            ? -transaction.amount
                            : transaction.amount
                        }
                        currency={transaction.currency}
                        signed={transaction.type === 'INCOME'}
                      />
                    </td>
                    <td data-actions>
                      <div className="tx-actions">
                        {/* A converted source is a protected audit record: the
                            backend rejects edits and deletion, so the actions
                            are not offered. */}
                        {transaction.financiallyActive ? (
                          <>
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon"
                              onClick={() => openEdit(transaction)}
                              aria-label={`Editar ${transaction.description}`}
                            >
                              <Pencil size={16} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon"
                              onClick={() => openDelete(transaction)}
                              aria-label={`Excluir ${transaction.description}`}
                            >
                              <Trash2 size={16} aria-hidden="true" />
                            </button>
                          </>
                        ) : (
                          <Link className="btn btn-ghost" to="/legacy-credit">
                            Ver conversão
                          </Link>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {data.totalPages > 1 && (
            <nav className="tx-pagination" aria-label="Paginação">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={page === 0}
                onClick={() => setPage((value) => value - 1)}
              >
                Anterior
              </button>
              <span className="tx-pagination-info">
                Página {data.page + 1} de {data.totalPages}
              </span>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={data.page + 1 >= data.totalPages}
                onClick={() => setPage((value) => value + 1)}
              >
                Próxima
              </button>
            </nav>
          )}
        </>
      ) : null}

      <Dialog
        open={formOpen}
        title={editing ? 'Editar transação' : 'Nova transação'}
        onClose={() => setFormOpen(false)}
        wide
      >
        <TransactionForm
          key={editing?.id ?? 'new'}
          initial={editing ?? undefined}
          busy={busy}
          submitError={editing ? updateMutation.error : createMutation.error}
          onSubmit={handleSubmit}
          onCancel={() => setFormOpen(false)}
        />
      </Dialog>

      {/* Not the shared ConfirmDialog: it has no place for a refusal, and the
          background of a modal dialog is inert, so the reason has to live here. */}
      <Dialog open={deleting !== null} title="Excluir transação" onClose={closeDelete}>
        <p className="tx-delete-message">
          {`Excluir "${deleting?.description}"? Essa ação não pode ser desfeita.`}
        </p>
        {deleteMutation.isError && (
          <div role="alert" className="field-error tx-delete-error">
            {errorMessage(deleteMutation.error)}
          </div>
        )}
        <div className="form-footer">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={closeDelete}
            disabled={deleteMutation.isPending}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={handleDelete}
            disabled={deleteMutation.isPending}
          >
            {deleteMutation.isPending ? 'Aguarde…' : 'Excluir'}
          </button>
        </div>
      </Dialog>
    </>
  )
}
