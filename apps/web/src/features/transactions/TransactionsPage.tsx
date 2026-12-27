import { useState, type CSSProperties } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ChevronDown, Ellipsis, FileUp, ListFilter, Plus } from 'lucide-react'
import { cn } from 'cn'
import ActionMenu from '../../components/ActionMenu'
import { AlertDialogDescription, AlertDialogFooter } from '../../components/ui/alert-dialog'
import { Badge } from '../../components/ui/badge'
import { Button, buttonVariants } from '../../components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia } from '../../components/ui/empty'
import { Input } from '../../components/ui/input'
import { NativeSelect, NativeSelectOption } from '../../components/ui/native-select'
import PageHeader from '../../components/PageHeader'
import MonthPicker, { type MonthPickerButtonProps } from '../../components/MonthPicker'
import Money from '../../components/Money'
import Dialog from '../../components/Dialog'
import { ErrorState, LoadingCards, errorMessage, writeFailure } from '../../components/states'
import { HorizonteEmBranco, Marco, Regua } from '../../components/signature'
import useFocusAfterDelete from '../../components/useFocusAfterDelete'
import useRecordConfirmation, {
  placeRefusals,
  type Refusal,
} from '../../components/useRecordConfirmation'
import { currentMonth } from '../../lib/month'
import { api } from '../../lib/api'
import type { CurrencyCode } from '../../lib/money'
import { LEGACY_BASE_CURRENCY } from '../../offline/outbox/types'
import { useDebouncedValue } from '../../lib/useDebouncedValue'
import { useDashboard } from '../dashboard/api'
import type { DashboardData } from '../dashboard/types'
import { useAccounts, useCategories } from '../shared/api'
import { PAYMENT_METHOD_LABELS, type TransactionType } from '../shared/types'
import TransactionDialog from './TransactionDialog'
import { dotColor } from './categoryDot'
import EmptyLedger from './EmptyLedger'
import PaymentText from './PaymentText'
import { useDeleteTransaction, useTransactions } from './api'
import type { Transaction } from './types'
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

/** The month stepper's buttons as this page draws them. */
function MonthButton({ part, className, ...props }: MonthPickerButtonProps) {
  return (
    <Button
      variant="ghost"
      size={part === 'step' ? 'icon' : 'default'}
      className={cn(part === 'today' && 'month-picker-today', className)}
      {...props}
    />
  )
}

export default function TransactionsPage() {
  const [month, setMonth] = useState(currentMonth())
  const [type, setType] = useState<TransactionType | ''>('')
  const [categoryId, setCategoryId] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)

  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<Transaction | null>(null)

  // On a phone the filters and the extra currency lines fold away, so the list
  // is what the first screen shows.
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [summaryOpen, setSummaryOpen] = useState(false)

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
  // Same cache entry as the settings screen. Read here so it is cached when a
  // change is queued: the queue records the base currency from it.
  useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<{ baseCurrency?: CurrencyCode }>('/settings'),
  })
  // The month's own totals (same cache entry as the overview). The list
  // endpoint returns none, and the browser never adds rows up itself.
  const dashboard = useDashboard(month)
  const deletion = useRecordConfirmation({
    mutation: useDeleteTransaction(),
    idOf: (transaction: Transaction) => transaction.id,
    variablesOf: (transaction: Transaction) => transaction,
  })
  const deleting = deletion.record
  const { headingRef, emptyActionRef, requestFocus } = useFocusAfterDelete<
    HTMLHeadingElement,
    HTMLDivElement
  >(deleting !== null || transactions.isFetching, false, transactions.isError)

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
    setFormOpen(true)
  }

  function openEdit(transaction: Transaction) {
    setEditing(transaction)
    setFormOpen(true)
  }

  // The dialog stays open on a refusal so the reason is read next to the button
  // that caused it, and the row stays where it was.
  function handleDelete() {
    deletion.send(requestFocus)
  }

  const data = transactions.data
  const vault = useOptionalVault()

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
      // A queued payload is the whole record: what it does not carry was
      // cleared, so nothing below is filled back in from the server's copy.
      // `currency` is there only when the create named one (no account).
      const payload = entry.payload as Partial<Transaction> & {
        categoryId?: number
        accountId?: number | null
      }
      const category =
        (categories.data ?? []).find((candidate) => candidate.id === payload.categoryId)
        ?? (base && base.category.id === payload.categoryId
          ? base.category
          : { id: payload.categoryId ?? 0, name: 'Categoria', type: payload.type ?? 'EXPENSE' })
      const chosenAccount = (accounts.data ?? []).find(
        (account) => account.id === payload.accountId,
      )
      const account =
        payload.accountId == null
          ? null
          : chosenAccount
            ? { id: chosenAccount.id, name: chosenAccount.name, type: chosenAccount.type }
            : base?.account && base.account.id === payload.accountId
              ? base.account
              : { id: payload.accountId, name: 'Conta', type: 'OTHER' as const }
      const record = {
        type: payload.type ?? 'EXPENSE',
        amount: Number(payload.amount ?? 0),
        description: String(payload.description ?? entry.label),
        date: String(payload.date ?? entry.createdAt.slice(0, 10)),
        category,
        account,
        paymentMethod: payload.paymentMethod ?? null,
        notes: payload.notes ?? null,
      }
      // A saved record keeps what the payload never carries: id, version,
      // currency, generated links and flags.
      if (base) return { ...base, ...record }
      // The server denominates a new transaction in its account's currency,
      // else in the one it names, else in the base it was typed in (reais for an
      // entry that recorded none, as the server reads it). An account not loaded
      // yet leaves nothing honest to label the row with.
      const currency =
        payload.accountId != null
          ? chosenAccount?.currency
          : (payload.currency ?? entry.baseCurrency ?? LEGACY_BASE_CURRENCY)
      if (!currency) return null
      return {
        ...record,
        id: localId(entry.clientResourceId),
        currency,
        legacyCredit: false,
        financiallyActive: true,
        legacyConversionStatus: null,
        generatedCardPurchaseId: null,
        wishlistItemId: null,
        version: 0,
      }
    },
    vault?.mappings,
  )
  const days = groupByDay(rows)
  // Read at each render, so the ring follows the calendar, not the first group.
  const today = localIso(new Date())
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

  const refusals = placeRefusals(
    deletion.lateRefusals,
    transactions.isSuccess ? rows.map((row) => row.item.id) : [],
  )
  const refusalNote = ({ id, record, error }: Refusal<Transaction>) => (
    <div key={id} role="alert" className="field-error tx-refusal">
      {writeFailure(`Não foi possível excluir “${record.description}”`, `“${record.description}”`, error)}
    </div>
  )

  return (
    <>
      {/* What the kit's reset reaches; the dialogs below mark themselves. */}
      <div className="contents" data-kit="">
      <PageHeader
        title="Transações"
        actions={
          <>
            <Link
              to="/statement-imports"
              className={cn(buttonVariants({ variant: 'outline' }), 'tx-import')}
              aria-label="Importar extrato"
              title="Importar extrato"
            >
              <FileUp strokeWidth={1.5} aria-hidden="true" />
              <span className="tx-import-label">Importar extrato</span>
            </Link>
            {!emptyLedger && (
              <Button onClick={openCreate}>
                <Plus strokeWidth={1.75} aria-hidden="true" />
                Nova transação
              </Button>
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
          // An outline, not a border: the 32px arrows fill the 32px group.
          className="min-h-8 border-0 outline-1 -outline-offset-1 outline-input outline-solid"
          button={MonthButton}
        />
        <Button
          variant="outline"
          className="tx-filter-toggle md:hidden"
          data-reads-only
          aria-expanded={filtersOpen}
          aria-controls="tx-filters"
          onClick={() => setFiltersOpen((value) => !value)}
        >
          <ListFilter strokeWidth={1.5} aria-hidden="true" />
          {activeFilterCount > 0 ? `Filtros: ${activeFilterCount}` : 'Filtros'}
        </Button>
        <div id="tx-filters" className="tx-filters" data-open={filtersOpen ? 'true' : 'false'}>
          <Input
            className="tx-search"
            type="search"
            placeholder="Buscar por nome ou loja"
            aria-label="Buscar por descrição"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              resetToFirstPage()
            }}
          />
          <NativeSelect
            className="tx-filter w-full"
            aria-label="Filtrar por tipo"
            value={type}
            onChange={(event) => {
              setType(event.target.value as TransactionType | '')
              resetToFirstPage()
            }}
          >
            <NativeSelectOption value="">Entradas e saídas</NativeSelectOption>
            <NativeSelectOption value="EXPENSE">Só despesas</NativeSelectOption>
            <NativeSelectOption value="INCOME">Só receitas</NativeSelectOption>
          </NativeSelect>
          <NativeSelect
            className="tx-filter w-full"
            aria-label="Filtrar por categoria"
            value={categoryId}
            onChange={(event) => {
              setCategoryId(event.target.value)
              resetToFirstPage()
            }}
          >
            <NativeSelectOption value="">Todas as categorias</NativeSelectOption>
            {(categories.data ?? []).map((category) => (
              <NativeSelectOption key={category.id} value={category.id}>
                {category.name} ({category.type === 'EXPENSE' ? 'despesa' : 'receita'})
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>

      {refusals.unlisted.map(refusalNote)}

      {transactions.isPending ? (
        <div className="tx-alone">
          <LoadingCards variant="table" count={6} />
        </div>
      ) : transactions.isError ? (
        <div className="tx-alone">
          <ErrorState error={transactions.error} onRetry={() => transactions.refetch()} />
        </div>
      ) : emptyLedger ? (
        <div ref={emptyActionRef}>
          <EmptyLedger month={month} onCreate={openCreate} />
        </div>
      ) : data && rows.length === 0 ? (
        <Empty ref={emptyActionRef} className="tx-nomatch tx-alone w-auto flex-none" role="status">
          <EmptyHeader>
            <EmptyMedia>
              <HorizonteEmBranco />
            </EmptyMedia>
            <h2 className="text-sm font-medium tracking-tight">Nada por aqui com esses filtros</h2>
            <EmptyDescription>
              Tente outro nome ou outra categoria, ou limpe os filtros para ver o mês inteiro.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" onClick={clearFilters} data-reads-only>
              Limpar filtros
            </Button>
          </EmptyContent>
        </Empty>
      ) : data ? (
        <>
          <StaleTotalsWarning pendingCount={vault?.counts.total ?? 0} />
          <section
            className="tx-panel"
            aria-label="Transações do mês"
            key={`${month}-${page}`}
          >
            {/* From 900px this is the column beside the entries. It scrolls
                when the currencies do not fit, and a scroller must not become
                a Tab stop: hence the tabIndex. */}
            <div className="tx-panel-head" tabIndex={-1}>
              {totals.length > 0 && (
                <section className="tx-summary" aria-label="Resumo do mês">
                  <button
                    type="button"
                    className="tx-summary-toggle"
                    data-reads-only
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

            <div className="tx-ledger">
              <h2 ref={headingRef} tabIndex={-1} className="visually-hidden">
                Lista de transações
              </h2>
              {days.map((day, dayIndex) => (
                // The group is what its date sticks within: it leaves with its day.
                <div className="tx-day-group" key={day.date}>
                  <h3 className="tx-day">
                    {/* The slot stays on every day, so the dates line up. */}
                    <span className="tx-day-mark">
                      {day.date === today && <Marco size="sm" settle delay="80ms" />}
                    </span>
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
                        className={cn(
                          'tx-row p-2 text-sm hover:bg-muted/50 focus-within:bg-muted/50 has-aria-expanded:bg-muted/50',
                          pending && 'tx-pending',
                        )}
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
                            <Badge className="tx-kind bg-success-soft text-success" data-tone="positive">
                              Entrada
                            </Badge>
                          )}
                          {pending && <PendingBadge state={pending} />}
                        </div>
                        <span className="tx-category" title={transaction.category.name}>
                          {transaction.category.name}
                        </span>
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
                            <Badge
                              className="bg-success-soft text-success"
                              title="Este crédito legado foi convertido em uma compra de cartão real; o registro original permanece apenas como histórico."
                            >
                              Convertida em compra
                            </Badge>
                          ) : transaction.legacyCredit ? (
                            <Link
                              to="/legacy-credit"
                              // The kit's 24px size: the row stays as tall as the others.
                              className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }), 'tx-payment-link px-0')}
                              title="Registro de crédito anterior à área de Cartões. Abra a página de crédito legado para convertê-lo em uma compra real."
                            >
                              <Badge className="bg-warning-soft text-warning">Crédito legado</Badge>
                            </Link>
                          ) : transaction.paymentMethod || transaction.account ? (
                            <PaymentText
                              account={transaction.account?.name}
                              method={
                                transaction.paymentMethod
                                  ? PAYMENT_METHOD_LABELS[transaction.paymentMethod]
                                  : null
                              }
                            />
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
                        <div className="tx-menu" data-reveal="">
                          <ActionMenu
                            label={`Ações de ${transaction.description}`}
                            trigger={
                              <button
                                type="button"
                                aria-label={`Ações de ${transaction.description}`}
                                className={cn(
                                  buttonVariants({ variant: 'ghost', size: 'icon-xs' }),
                                  // The kit's 8px corner, said by name: its own class reads Finora's variable.
                                  'tx-menu-button rounded-md',
                                )}
                              >
                                <Ellipsis strokeWidth={1.5} aria-hidden="true" />
                              </button>
                            }
                            // A converted source is a protected audit record: the
                            // backend rejects edits and deletion, so the actions
                            // are not offered.
                            items={
                              transaction.financiallyActive
                                ? [
                                    { label: 'Editar', onSelect: () => openEdit(transaction) },
                                    {
                                      label: 'Excluir',
                                      danger: true,
                                      onSelect: () => deletion.open(transaction),
                                    },
                                  ]
                                : [{ label: 'Ver conversão', to: '/legacy-credit' }]
                            }
                          />
                        </div>
                        {refusals.of(transaction.id).map(refusalNote)}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>

          {data.totalPages > 1 && (
            <nav className="tx-pagination" aria-label="Paginação" data-reads-only>
              <Button
                variant="outline"
                disabled={page === 0}
                onClick={() => setPage((value) => value - 1)}
              >
                Anterior
              </Button>
              <span className="tx-pagination-info">
                Página {data.page + 1} de {data.totalPages}
              </span>
              <Button
                variant="outline"
                disabled={data.page + 1 >= data.totalPages}
                onClick={() => setPage((value) => value + 1)}
              >
                Próxima
              </Button>
            </nav>
          )}
        </>
      ) : null}
      </div>

      <TransactionDialog open={formOpen} editing={editing} onClose={() => setFormOpen(false)} />

      {/* Not the shared ConfirmDialog: it has no place for a refusal, and the
          background of a modal dialog is inert, so the reason has to live here. */}
      <Dialog open={deleting !== null} title="Excluir transação" onClose={deletion.close} narrow>
        <div data-kit="" className="flex flex-col gap-4">
          <AlertDialogDescription className="wrap-anywhere">
            {`Excluir "${deleting?.description}"? Essa ação não pode ser desfeita.`}
          </AlertDialogDescription>
          {deletion.error != null && (
            <div role="alert" className="field-error">
              {errorMessage(deletion.error)}
            </div>
          )}
          <AlertDialogFooter>
            <Button variant="outline" onClick={deletion.close} disabled={deletion.sending}>
              Cancelar
            </Button>
            <Button
              variant="destructive"
              onClick={handleDelete}
              disabled={deletion.sending || deletion.blocked}
            >
              {deletion.sending ? 'Aguarde…' : 'Excluir'}
            </Button>
          </AlertDialogFooter>
        </div>
      </Dialog>
    </>
  )
}
