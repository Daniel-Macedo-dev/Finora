import { useMemo, useState } from 'react'
import { ArrowRightLeft, CheckCircle2, CircleDollarSign, Layers, Undo2 } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import CurrencyStat from '../../components/CurrencyStat'
import FormField from '../../components/FormField'
import Money from '../../components/Money'
import { EmptyState, ErrorState, LoadingCards } from '../../components/states'
import { formatDate } from '../../lib/format'
import { useCategories } from '../shared/api'
import { useConversionInventory } from './api'
import DateTextInput from './DateTextInput'
import LegacyConversionWizard from './LegacyConversionWizard'
import LegacyConversionDetail from './LegacyConversionDetail'
import LegacyBatchConversion from './LegacyBatchConversion'
import {
  INVENTORY_STATE_LABELS,
  MAX_BATCH_SIZE,
  type ConversionInventoryItem,
  type ConversionInventoryState,
} from './types'
import './legacy-conversions.css'

const STATE_BADGES: Record<ConversionInventoryState, string> = {
  ELIGIBLE: 'badge-info',
  CONVERTED: 'badge-positive',
  REVERSED: 'badge-warning',
  BLOCKED: 'badge-neutral',
}

/** Sources the user may convert now: eligible or reversed-and-restorable. */
function isConvertible(item: ConversionInventoryItem): boolean {
  return item.state === 'ELIGIBLE' || item.state === 'REVERSED'
}

export default function LegacyConversionsPage() {
  const [month, setMonth] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [minAmount, setMinAmount] = useState('')
  const [maxAmount, setMaxAmount] = useState('')
  const [state, setState] = useState<ConversionInventoryState | ''>('')
  const [page, setPage] = useState(0)
  const [converting, setConverting] = useState<ConversionInventoryItem | null>(null)
  const [inspectingId, setInspectingId] = useState<number | null>(null)
  const [selected, setSelected] = useState<Map<number, ConversionInventoryItem>>(new Map())
  const [batchOpen, setBatchOpen] = useState(false)

  const filters = useMemo(
    () => ({
      month: month || undefined,
      from: from || undefined,
      to: to || undefined,
      categoryId: categoryId ? Number(categoryId) : undefined,
      minAmount: minAmount ? Number(minAmount) : undefined,
      maxAmount: maxAmount ? Number(maxAmount) : undefined,
      state: state || undefined,
      page,
    }),
    [month, from, to, categoryId, minAmount, maxAmount, state, page],
  )
  const inventory = useConversionInventory(filters)
  const categories = useCategories('EXPENSE')

  function resetToFirstPage() {
    setPage(0)
  }

  const data = inventory.data
  const pageItems = data?.page.content ?? []
  const convertibleOnPage = pageItems.filter(isConvertible)
  const allOnPageSelected =
    convertibleOnPage.length > 0 &&
    convertibleOnPage.every((item) => selected.has(item.transactionId))

  function toggleSelected(item: ConversionInventoryItem) {
    setSelected((current) => {
      const next = new Map(current)
      if (next.has(item.transactionId)) {
        next.delete(item.transactionId)
      } else if (next.size < MAX_BATCH_SIZE) {
        next.set(item.transactionId, item)
      }
      return next
    })
  }

  function toggleAllOnPage() {
    setSelected((current) => {
      const next = new Map(current)
      if (allOnPageSelected) {
        for (const item of convertibleOnPage) {
          next.delete(item.transactionId)
        }
      } else {
        for (const item of convertibleOnPage) {
          if (next.size >= MAX_BATCH_SIZE) {
            break
          }
          next.set(item.transactionId, item)
        }
      }
      return next
    })
  }

  const hasFilters = Boolean(month || from || to || categoryId || minAmount || maxAmount || state)

  return (
    <>
      <PageHeader
        title="Crédito legado"
        description="Converta compras antigas no crédito em compras de cartão reais, com faturas e parcelas exatas."
      />

      {inventory.isPending ? (
        <div className="lc-loading">
          <div aria-hidden="true">
            <LoadingCards variant="stat" count={4} />
          </div>
          <LoadingCards variant="table" count={4} />
        </div>
      ) : inventory.isError ? (
        <ErrorState error={inventory.error} onRetry={() => inventory.refetch()} />
      ) : data ? (
        <>
          <div className="lc-stats">
            <div className="card stat-card">
              <span className="stat-label">
                <ArrowRightLeft size={16} aria-hidden="true" />
                Elegíveis para conversão
              </span>
              <span className="stat-value">{data.summary.eligibleCount}</span>
            </div>
            <div className="card stat-card">
              <span className="stat-label">
                <CheckCircle2 size={16} aria-hidden="true" />
                Convertidas
              </span>
              <span className="stat-value">{data.summary.convertedCount}</span>
            </div>
            <div className="card stat-card">
              <span className="stat-label">
                <Undo2 size={16} aria-hidden="true" />
                Estornadas
              </span>
              <span className="stat-value">{data.summary.reversedCount}</span>
            </div>
            {/* `pendingAmount` adds numbers of different currencies, so only the
                grouped totals are shown. A payload without them (old or cached)
                gets no figure at all rather than a guessed currency. */}
            {data.summary.pendingTotals && (
              <div className="card stat-card">
                <span className="stat-label">
                  <CircleDollarSign size={16} aria-hidden="true" />
                  Valor histórico pendente
                </span>
                <span className="stat-value">
                  <CurrencyStat totals={data.summary.pendingTotals} />
                </span>
              </div>
            )}
          </div>

          {/* The host is a size container: the filter bar follows the room the page
              has (the sidebar eats ~260px of the viewport), not the viewport. Each
              control has a visible label; the period (month, from, to) leads, the
              category and state follow, the two amounts close. Month and dates are
              pt-BR text fields: a native date control speaks the browser's locale. */}
          <div className="lc-filters-host">
            <div className="lc-filters" role="group" aria-label="Filtros do crédito legado">
              <FormField label="Mês">
                <DateTextInput
                  kind="month"
                  aria-label="Filtrar por mês"
                  value={month}
                  onChange={(iso) => {
                    setMonth(iso)
                    resetToFirstPage()
                  }}
                />
              </FormField>
              <FormField label="De">
                <DateTextInput
                  kind="date"
                  aria-label="De (data inicial)"
                  value={from}
                  onChange={(iso) => {
                    setFrom(iso)
                    resetToFirstPage()
                  }}
                />
              </FormField>
              <FormField label="Até">
                <DateTextInput
                  kind="date"
                  aria-label="Até (data final)"
                  value={to}
                  onChange={(iso) => {
                    setTo(iso)
                    resetToFirstPage()
                  }}
                />
              </FormField>
              <FormField label="Categoria">
                <select
                  className="select"
                  aria-label="Filtrar por categoria"
                  value={categoryId}
                  onChange={(event) => {
                    setCategoryId(event.target.value)
                    resetToFirstPage()
                  }}
                >
                  <option value="">Todas</option>
                  {(categories.data ?? []).map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label="Estado">
                <select
                  className="select"
                  aria-label="Filtrar por estado da conversão"
                  value={state}
                  onChange={(event) => {
                    setState(event.target.value as ConversionInventoryState | '')
                    resetToFirstPage()
                  }}
                >
                  <option value="">Todos</option>
                  {Object.entries(INVENTORY_STATE_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label="Valor mínimo">
                <input
                  className="input"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  placeholder="0,00"
                  value={minAmount}
                  onChange={(event) => {
                    setMinAmount(event.target.value)
                    resetToFirstPage()
                  }}
                />
              </FormField>
              <FormField label="Valor máximo">
                <input
                  className="input"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  placeholder="0,00"
                  value={maxAmount}
                  onChange={(event) => {
                    setMaxAmount(event.target.value)
                    resetToFirstPage()
                  }}
                />
              </FormField>
            </div>
          </div>

          {selected.size > 0 && (
            <div className="lc-selection-bar" role="status">
              <span>
                {selected.size === 1
                  ? '1 transação selecionada'
                  : `${selected.size} transações selecionadas`}
                {selected.size >= MAX_BATCH_SIZE && ` (máximo de ${MAX_BATCH_SIZE} por lote)`}
              </span>
              <span className="lc-selection-actions">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setSelected(new Map())}
                >
                  Limpar seleção
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setBatchOpen(true)}
                >
                  <Layers size={16} aria-hidden="true" />
                  Converter selecionadas
                </button>
              </span>
            </div>
          )}

          {pageItems.length === 0 ? (
            <EmptyState
              title="Nenhum crédito legado encontrado"
              description={
                hasFilters
                  ? 'Nenhuma transação de crédito legado corresponde aos filtros selecionados.'
                  : 'Você não tem compras antigas no crédito aguardando conversão. Registros novos no cartão já nascem como compras reais.'
              }
            />
          ) : (
            <>
              {inventory.isPlaceholderData && (
                <p role="status" className="muted">
                  Atualizando…
                </p>
              )}
              {/* The host is both the size container and the `.table-wrap`: the table
                  stacks below 640px and otherwise scrolls inside it, never the page. */}
              <div
                className="lc-table-host table-wrap"
                role="region"
                tabIndex={0}
                aria-label="Compras antigas no crédito"
                aria-busy={inventory.isPlaceholderData}
              >
                <table className="data lc-table lc-selectable">
                  <caption className="visually-hidden">Compras antigas no crédito</caption>
                  <thead>
                    <tr>
                      <th scope="col">
                        <label className="lc-select-all">
                          <input
                            type="checkbox"
                            aria-label="Selecionar todas as elegíveis da página"
                            checked={allOnPageSelected}
                            disabled={convertibleOnPage.length === 0 || inventory.isPlaceholderData}
                            onChange={toggleAllOnPage}
                          />
                          <span className="lc-select-all-text" aria-hidden="true">
                            Selecionar todas
                          </span>
                        </label>
                      </th>
                      <th scope="col">Data</th>
                      <th scope="col">Descrição</th>
                      <th scope="col">Categoria</th>
                      <th scope="col" className="num">
                        Valor
                      </th>
                      <th scope="col">Estado</th>
                      <th scope="col">
                        <span className="visually-hidden">Ações</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageItems.map((item) => (
                      <tr key={item.transactionId}>
                        <td data-select>
                          <input
                            type="checkbox"
                            aria-label={`Selecionar ${item.description}`}
                            checked={selected.has(item.transactionId)}
                            disabled={
                              inventory.isPlaceholderData ||
                              !isConvertible(item) ||
                              (!selected.has(item.transactionId) &&
                                selected.size >= MAX_BATCH_SIZE)
                            }
                            onChange={() => toggleSelected(item)}
                          />
                        </td>
                        <td className="lc-date" data-secondary data-label="Data">
                          {formatDate(item.date)}
                        </td>
                        <td
                          id={`lc-description-${item.transactionId}`}
                          className="lc-description"
                          data-label="Descrição"
                          title={item.description}
                        >
                          {item.description}
                        </td>
                        <td className="lc-category" data-secondary data-label="Categoria">
                          <span className="lc-badge-fit" title={item.category.name}>
                            {item.category.name}
                          </span>
                        </td>
                        {/* The sign says it is an expense; the colour stays neutral so
                            fifty red amounts do not out-shout the description. */}
                        <td className="num" data-label="Valor">
                          <Money value={-item.amount} currency={item.currency} />
                        </td>
                        <td className="lc-state" data-secondary data-label="Estado">
                          <span
                            className={`badge lc-badge-fit ${STATE_BADGES[item.state]}`}
                            title={
                              item.stateMessage
                                ? `${INVENTORY_STATE_LABELS[item.state]}. ${item.stateMessage}`
                                : INVENTORY_STATE_LABELS[item.state]
                            }
                          >
                            {INVENTORY_STATE_LABELS[item.state]}
                            {item.stateMessage && (
                              <span className="visually-hidden">. {item.stateMessage}</span>
                            )}
                          </span>
                        </td>
                        <td data-actions>
                          {/* Quiet row actions: the description, the amount and the state
                              lead; the button name stays short and the row says which
                              purchase it belongs to. */}
                          {isConvertible(item) && (
                            <button
                              type="button"
                              className="btn btn-ghost lc-row-action"
                              disabled={inventory.isPlaceholderData}
                              aria-describedby={`lc-description-${item.transactionId}`}
                              onClick={() => setConverting(item)}
                            >
                              Converter
                            </button>
                          )}
                          {item.conversionId !== null && (
                            <button
                              type="button"
                              className="btn btn-ghost lc-row-action lc-row-action-neutral"
                              disabled={inventory.isPlaceholderData}
                              aria-describedby={`lc-description-${item.transactionId}`}
                              onClick={() => setInspectingId(item.conversionId)}
                            >
                              Ver conversão
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {data.page.totalPages > 1 && (
                <nav className="lc-pagination" aria-label="Paginação">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={page === 0 || inventory.isPlaceholderData}
                    onClick={() => setPage((value) => value - 1)}
                  >
                    Anterior
                  </button>
                  <span className="lc-pagination-info">
                    Página {data.page.page + 1} de {data.page.totalPages}
                  </span>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={inventory.isPlaceholderData || data.page.page + 1 >= data.page.totalPages}
                    onClick={() => setPage((value) => value + 1)}
                  >
                    Próxima
                  </button>
                </nav>
              )}
            </>
          )}
        </>
      ) : null}

      {converting && (
        <LegacyConversionWizard
          source={converting}
          onClose={() => setConverting(null)}
          onConverted={(conversionId) => {
            setConverting(null)
            setSelected(new Map())
            setInspectingId(conversionId)
          }}
        />
      )}

      {inspectingId !== null && (
        <LegacyConversionDetail
          conversionId={inspectingId}
          onClose={() => setInspectingId(null)}
        />
      )}

      {batchOpen && (
        <LegacyBatchConversion
          sources={[...selected.values()]}
          onClose={() => setBatchOpen(false)}
          onFinished={() => setSelected(new Map())}
        />
      )}
    </>
  )
}
