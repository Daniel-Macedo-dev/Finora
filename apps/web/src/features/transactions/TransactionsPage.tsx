import { Fragment, useEffect, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ChevronDown, Ellipsis, FileUp, ListFilter, Plus } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import MonthPicker from '../../components/MonthPicker'
import Money from '../../components/Money'
import Dialog from '../../components/Dialog'
import { ErrorState, LoadingCards, errorMessage } from '../../components/states'
import { HorizonteEmBranco, Marco, Regua } from '../../components/signature'
import { currentMonth } from '../../lib/month'
import { api } from '../../lib/api'
import type { CurrencyCode } from '../../lib/money'
import { useDebouncedValue } from '../../lib/useDebouncedValue'
import { useDashboard } from '../dashboard/api'
import type { DashboardData } from '../dashboard/types'
import { useAccounts, useCategories } from '../shared/api'
import { PAYMENT_METHOD_LABELS, type TransactionType } from '../shared/types'
import TransactionForm from './TransactionForm'
import { dotColor } from './categoryDot'
import EmptyLedger from './EmptyLedger'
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

/** "Nubank, Pix": the account first, then the method; either may be missing. */
function paymentSummary(transaction: Transaction): string {
  return [
    transaction.account?.name,
    transaction.paymentMethod ? PAYMENT_METHOD_LABELS[transaction.paymentMethod] : null,
  ]
    .filter(Boolean)
    .join(', ')
}

const dayHeading = new Intl.DateTimeFormat('pt-BR', {
  weekday: 'short',
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
})

/** "2026-12-18" as "sex., 18 de dezembro": the date is said once per day. */
function formatDayHeading(isoDate: string): string {
  const parsed = new Date(`${isoDate}T00:00:00Z`)
  return Number.isNaN(parsed.getTime()) ? isoDate : dayHeading.format(parsed)
}

/** Today's date in the browser's own calendar, as "yyyy-MM-dd". Labels only. */
function localIso(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** "Hoje" or "Ontem" for the two days people name that way; nothing for the rest. */
function dayNote(isoDate: string): string | null {
  const now = new Date()
  if (isoDate === localIso(now)) return 'Hoje'
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  return isoDate === localIso(yesterday) ? 'Ontem' : null
}

/** The first rows are the ones that settle in, one after the other; the rest just are. */
const GLIDE_ROWS = 12
/** The first day rules draw in one after the other. */
const SWEEP_DAYS = 4

/** The rows of the page, grouped by consecutive date (the list arrives date-ordered). */
function groupByDay<T extends { item: Transaction }>(rows: T[]): { date: string; rows: T[] }[] {
  const groups: { date: string; rows: T[] }[] = []
  for (const row of rows) {
    const last = groups[groups.length - 1]
    if (last && last.date === row.item.date) {
      last.rows.push(row)
    } else {
      groups.push({ date: row.item.date, rows: [row] })
    }
  }
  return groups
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

  // On a phone the filters and the extra currency lines fold away, so the list
  // is what the first screen shows.
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [menuFor, setMenuFor] = useState<number | null>(null)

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
  const activeFilterCount = (type ? 1 : 0) + (categoryId ? 1 : 0)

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
    setMenuFor(null)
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
    setMenuFor(null)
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

  // The row menu closes on Escape and on a press anywhere outside it.
  useEffect(() => {
    if (menuFor === null) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuFor(null)
        document.getElementById(`tx-menu-button-${menuFor}`)?.focus()
      }
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target as Element | null)?.closest('[data-tx-menu]')) setMenuFor(null)
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [menuFor])

  /** Up and down move between the items of the open menu. */
  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    )
    const index = items.indexOf(document.activeElement as HTMLElement)
    const next = event.key === 'ArrowDown' ? index + 1 : index - 1
    items[(next + items.length) % items.length]?.focus()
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
  const days = groupByDay(rows)
  // The running position of each row on the page, for the settle stagger.
  const glideOf = new Map<number, number>()
  for (const day of days) {
    for (const { item } of day.rows) {
      if (glideOf.size < GLIDE_ROWS) glideOf.set(item.id, glideOf.size)
    }
  }
  // A month with nothing in it and no filter narrowing it: the invitation below
  // carries the one primary action, so the header does not repeat it.
  const emptyLedger = Boolean(data) && rows.length === 0 && !hasFilters

  const countText = data
    ? data.totalPages > 1
      ? `${rows.length} de ${data.totalElements} transações`
      : `${rows.length} ${rows.length === 1 ? 'transação' : 'transações'}`
    : ''

  return (
    <>
      <PageHeader
        title="Transações"
        actions={
          <>
            <Link
              to="/statement-imports"
              className="btn btn-secondary tx-import"
              aria-label="Importar extrato"
              title="Importar extrato"
            >
              <FileUp size={16} strokeWidth={1.5} aria-hidden="true" />
              <span className="tx-import-label">Importar extrato</span>
            </Link>
            {!emptyLedger && (
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
                Nova transação
              </button>
            )}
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
        <button
          type="button"
          className="btn btn-secondary tx-filter-toggle"
          aria-expanded={filtersOpen}
          aria-controls="tx-filters"
          onClick={() => setFiltersOpen((value) => !value)}
        >
          <ListFilter size={16} strokeWidth={1.5} aria-hidden="true" />
          {activeFilterCount > 0 ? `Filtros: ${activeFilterCount}` : 'Filtros'}
        </button>
        <div id="tx-filters" className="tx-filters" data-open={filtersOpen ? 'true' : 'false'}>
          <input
            className="input tx-search"
            type="search"
            placeholder="Buscar por nome ou loja"
            aria-label="Buscar por descrição"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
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
            <option value="">Entradas e saídas</option>
            <option value="EXPENSE">Só despesas</option>
            <option value="INCOME">Só receitas</option>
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
        </div>
      </div>

      {transactions.isPending ? (
        <LoadingCards variant="table" count={6} />
      ) : transactions.isError ? (
        <ErrorState error={transactions.error} onRetry={() => transactions.refetch()} />
      ) : emptyLedger ? (
        <EmptyLedger month={month} onCreate={openCreate} />
      ) : data && rows.length === 0 ? (
        <div className="tx-nomatch" role="status">
          <HorizonteEmBranco />
          <h2 className="tx-nomatch-title">Nada por aqui com esses filtros</h2>
          <p className="tx-nomatch-body">
            Tente outro nome ou outra categoria, ou limpe os filtros para ver o mês inteiro.
          </p>
          <button type="button" className="btn btn-secondary" onClick={clearFilters}>
            Limpar filtros
          </button>
        </div>
      ) : data ? (
        <>
          <StaleTotalsWarning pendingCount={vault?.counts.total ?? 0} />
          <section
            className="tx-panel"
            aria-label="Transações do mês"
            key={`${month}-${page}`}
          >
            <div className="tx-panel-head">
              {totals.length > 0 && (
                <section className="tx-summary" aria-label="Resumo do mês">
                  <button
                    type="button"
                    className="tx-summary-toggle"
                    aria-expanded={summaryOpen}
                    aria-controls="tx-summary-lines"
                    onClick={() => setSummaryOpen((value) => !value)}
                  >
                    <span>Saldo em {totals[0].currency} (sem conversão)</span>
                    <span className="tx-summary-glance">
                      <Money value={totals[0].result} currency={totals[0].currency} signed />
                    </span>
                    <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                  <p className="tx-summary-scope">Resumo do mês, por moeda (sem conversão)</p>
                  <div
                    id="tx-summary-lines"
                    className="tx-summary-lines"
                    data-open={summaryOpen ? 'true' : 'false'}
                  >
                    {totals.map((line) => (
                      <dl className="tx-summary-row" key={line.currency}>
                        <div className="tx-stat tx-stat-currency">
                          <dt className="visually-hidden">Moeda</dt>
                          <dd>{line.currency}</dd>
                        </div>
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
                          <dt>Saldo</dt>
                          <dd>
                            <Money value={line.result} currency={line.currency} signed />
                          </dd>
                        </div>
                      </dl>
                    ))}
                  </div>
                </section>
              )}
              <p className="tx-count">{countText}</p>
            </div>

            <h2 className="visually-hidden">Lista de transações</h2>
            {days.map((day, dayIndex) => (
              <Fragment key={day.date}>
                <h3 className="tx-day" data-first={dayIndex === 0 ? '' : undefined}>
                  {dayIndex === 0 && <Marco size="sm" settle delay="80ms" />}
                  <time dateTime={day.date}>{formatDayHeading(day.date)}</time>
                  {dayNote(day.date) && <span className="tx-day-note">{dayNote(day.date)}</span>}
                  <Regua
                    sweep={dayIndex < SWEEP_DAYS}
                    delay={dayIndex < SWEEP_DAYS ? `${dayIndex * 60}ms` : undefined}
                  />
                </h3>
                <ul className="tx-list">
                  {day.rows.map(({ item: transaction, pending }) => (
                    <li
                      key={transaction.id}
                      className={pending ? 'tx-row tx-pending' : 'tx-row'}
                      data-menu-open={menuFor === transaction.id ? 'true' : undefined}
                      data-glide={glideOf.has(transaction.id) ? '' : undefined}
                      style={
                        glideOf.has(transaction.id)
                          ? ({ '--glide-index': glideOf.get(transaction.id) } as CSSProperties)
                          : undefined
                      }
                    >
                      <span
                        className="tx-dot"
                        data-category-mark=""
                        style={{ backgroundColor: dotColor(transaction.category.id) }}
                        aria-hidden="true"
                      />
                      <div className="tx-main">
                        <span className="tx-description" title={transaction.description}>
                          {transaction.description}
                        </span>
                        {/* An income says so in words as well as in its sign and tone. */}
                        {transaction.type === 'INCOME' && (
                          <span className="tx-kind" data-tone="positive">
                            Entrada
                          </span>
                        )}
                        {pending && <PendingBadge state={pending} />}
                      </div>
                      <span className="tx-category">{transaction.category.name}</span>
                      <div
                        className="tx-payment"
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
                          <span className="tx-payment-text" title={paymentSummary(transaction)}>
                            {paymentSummary(transaction)}
                          </span>
                        ) : null}
                      </div>
                      <Money
                        className="tx-amount"
                        value={
                          transaction.type === 'EXPENSE' ? -transaction.amount : transaction.amount
                        }
                        currency={transaction.currency}
                        signed={transaction.type === 'INCOME'}
                        plus
                      />
                      <div className="tx-menu" data-tx-menu="" data-reveal="">
                        <button
                          type="button"
                          id={`tx-menu-button-${transaction.id}`}
                          className="btn btn-ghost btn-icon tx-menu-button"
                          aria-haspopup="menu"
                          aria-expanded={menuFor === transaction.id}
                          aria-label={`Ações de ${transaction.description}`}
                          onClick={() =>
                            setMenuFor((current) => (current === transaction.id ? null : transaction.id))
                          }
                        >
                          <Ellipsis size={16} strokeWidth={1.5} aria-hidden="true" />
                        </button>
                        {menuFor === transaction.id && (
                          <div
                            className="tx-menu-list"
                            role="menu"
                            aria-label={`Ações de ${transaction.description}`}
                            onKeyDown={onMenuKeyDown}
                          >
                            {/* A converted source is a protected audit record: the
                                backend rejects edits and deletion, so the actions
                                are not offered. */}
                            {transaction.financiallyActive ? (
                              <>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="tx-menu-item"
                                  autoFocus
                                  onClick={() => openEdit(transaction)}
                                >
                                  Editar
                                </button>
                                <button
                                  type="button"
                                  role="menuitem"
                                  className="tx-menu-item"
                                  onClick={() => openDelete(transaction)}
                                >
                                  Excluir
                                </button>
                              </>
                            ) : (
                              <Link
                                role="menuitem"
                                className="tx-menu-item"
                                to="/legacy-credit"
                                autoFocus
                              >
                                Ver conversão
                              </Link>
                            )}
                          </div>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </Fragment>
            ))}
          </section>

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
