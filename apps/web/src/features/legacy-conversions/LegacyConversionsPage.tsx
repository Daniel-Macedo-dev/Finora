import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Layers, ListFilter } from 'lucide-react'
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
  isConvertible,
  MAX_BATCH_SIZE,
  type ConversionInventoryItem,
  type ConversionInventoryState,
  type ConversionInventorySummary,
} from './types'
import './legacy-conversions.css'

const STATE_BADGES: Record<ConversionInventoryState, string> = {
  ELIGIBLE: 'badge-info',
  CONVERTED: 'badge-positive',
  REVERSED: 'badge-warning',
  BLOCKED: 'badge-neutral',
}

/**
 * The ticked rows as the list now has them. One that can no longer be converted
 * leaves the selection; one that is not listed stays for the preview to judge.
 */
function followList(
  selected: Map<number, ConversionInventoryItem>,
  listed: ConversionInventoryItem[],
): Map<number, ConversionInventoryItem> {
  const next = new Map(selected)
  for (const item of listed) {
    if (!next.has(item.transactionId)) continue
    if (isConvertible(item)) next.set(item.transactionId, item)
    else next.delete(item.transactionId)
  }
  return next
}

function stateTitle({ state, stateMessage }: ConversionInventoryItem): string {
  const label = INVENTORY_STATE_LABELS[state]
  return stateMessage ? `${label}. ${stateMessage}` : label
}

/**
 * A ref that writes its node's height to a property on the root, for as long as
 * the node is on screen. The pinned sentence and the action bar both grow with
 * their content (two currencies, large text), and the scroll paddings follow.
 */
function heightPublisher(property: string) {
  return (node: HTMLElement | null) => {
    if (!node || typeof ResizeObserver !== 'function') return
    const root = document.documentElement
    const observer = new ResizeObserver(() => {
      root.style.setProperty(property, `${node.offsetHeight}px`)
    })
    observer.observe(node, { box: 'border-box' })
    return () => {
      observer.disconnect()
      root.style.removeProperty(property)
    }
  }
}

const publishLeadHeight = heightPublisher('--lc-lead-height')
const publishBarHeight = heightPublisher('--lc-bar-height')

/**
 * What is left, in one sentence. It speaks of everything pending, not of the
 * filtered rows. `pendingAmount` adds numbers of different currencies, so only
 * the grouped totals are shown; a payload without them (old or cached) gets no
 * figure at all rather than a guessed currency.
 */
function PendingSentence({ summary }: { summary: ConversionInventorySummary }) {
  const { eligibleCount, pendingTotals } = summary
  const count =
    eligibleCount === 0
      ? 'Nenhuma compra antiga para converter'
      : eligibleCount === 1
        ? '1 compra antiga para converter'
        : `${eligibleCount} compras antigas para converter`
  const totals = eligibleCount > 0 ? pendingTotals : undefined
  return (
    <div className="lc-lead" ref={publishLeadHeight}>
      {count}
      {totals && (
        <>
          {', '}
          <CurrencyStat totals={totals} />
        </>
      )}
      {/* A figure that carries a note or a list of currencies ends itself. */}
      {(!totals || totals.baseComplete) && '.'}
    </div>
  )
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
  const [filtersToggled, setFiltersToggled] = useState(false)
  const [converting, setConverting] = useState<ConversionInventoryItem | null>(null)
  const [inspectingId, setInspectingId] = useState<number | null>(null)
  const [selected, setSelected] = useState<Map<number, ConversionInventoryItem>>(new Map())
  const [batchOpen, setBatchOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const filterRef = useRef<HTMLButtonElement>(null)
  const dialogClosed = useRef(false)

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

  // A dialog puts the focus back on the button that opened it. A conversion can
  // disable or remove that button, at once or when the list is next read: the
  // focus then goes to the list, or to "Filtrar" when no list is left. A plain
  // effect, so that it runs after the dialog has handed the focus back.
  const dialogOpen = converting !== null || inspectingId !== null || batchOpen
  useEffect(() => {
    if (!dialogClosed.current || dialogOpen) return
    const active = document.activeElement
    if (active === null || active === document.body || active.matches(':disabled')) {
      ;(listRef.current ?? filterRef.current)?.focus()
    }
    if (!inventory.isFetching) dialogClosed.current = false
  })

  function resetToFirstPage() {
    setPage(0)
  }

  const data = inventory.data
  const pageItems = data?.page.content ?? []

  // The ticked rows and the one open in the wizard follow each new list.
  const [followed, setFollowed] = useState(data)
  if (data !== followed) {
    setFollowed(data)
    setSelected((current) => followList(current, pageItems))
    setConverting(
      (current) =>
        current &&
        (pageItems.find((item) => item.transactionId === current.transactionId) ?? current),
    )
  }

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
  // A filter in use keeps the fields on screen: nothing narrows the list unseen.
  const filtersOpen = hasFilters || filtersToggled
  const summary = data?.summary
  const finished = summary !== undefined && summary.eligibleCount === 0 && summary.convertedCount > 0
  const firstUse =
    summary !== undefined &&
    summary.eligibleCount === 0 &&
    summary.convertedCount === 0 &&
    summary.reversedCount === 0 &&
    pageItems.length === 0 &&
    !hasFilters
  const showBar = summary !== undefined && (summary.eligibleCount > 0 || selected.size > 0)
  // With nothing left anywhere and nothing tickable here, the column would be empty.
  const selectable = (summary?.eligibleCount ?? 0) > 0 || convertibleOnPage.length > 0

  return (
    <div className="lc-page">
      <PageHeader
        title="Crédito legado"
        actions={
          summary && (
            // Showing fields writes nothing, so it stays usable offline.
            <button
              ref={filterRef}
              type="button"
              className="btn btn-secondary"
              data-offline-allowed="true"
              aria-expanded={filtersOpen}
              aria-controls={filtersOpen ? 'lc-filters' : undefined}
              aria-disabled={hasFilters || undefined}
              title={hasFilters ? 'Há um filtro em uso: limpe-o para recolher.' : undefined}
              onClick={() => {
                if (!hasFilters) setFiltersToggled((open) => !open)
              }}
            >
              <ListFilter size={16} aria-hidden="true" />
              Filtrar
            </button>
          )
        }
      />

      {/* A child of the page, not of the header, so it stays while the list scrolls. */}
      {summary && !finished && !firstUse && <PendingSentence summary={summary} />}

      {inventory.isPending ? (
        <div className="lc-loading">
          <LoadingCards variant="table" count={8} />
        </div>
      ) : inventory.isError ? (
        <ErrorState error={inventory.error} onRetry={() => inventory.refetch()} />
      ) : data ? (
        <>
          {finished && (
            <section className="lc-done" aria-labelledby="lc-done-title">
              <h2 id="lc-done-title">Nada mais para converter</h2>
              <p>
                As compras antigas convertidas agora são compras de cartão. Acompanhe as faturas em{' '}
                <Link to="/credit-cards">Cartões</Link>.
              </p>
            </section>
          )}

          {/* The host is a size container: the filter bar follows the room the page
              has, not the viewport. Each control has a visible label; the period
              (month, from, to) leads, the category and state follow, the two amounts
              close. Month and dates are pt-BR text fields: a native date control
              speaks the browser's locale. */}
          {filtersOpen && (
            <div className="lc-filters-host" id="lc-filters">
              <div className="lc-filters" role="group" aria-label="Filtros do crédito legado">
                <FormField label="Mês">
                  <DateTextInput
                    kind="month"
                    aria-label="Filtrar por mês"
                    value={month}
                    onChange={(iso) => {
                      setMonth(iso)
                      setFiltersToggled(true)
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
                      setFiltersToggled(true)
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
                      setFiltersToggled(true)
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
                      setFiltersToggled(true)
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
                      setFiltersToggled(true)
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
                      setFiltersToggled(true)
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
                      setFiltersToggled(true)
                      resetToFirstPage()
                    }}
                  />
                </FormField>
              </div>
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
                ref={listRef}
                className="lc-table-host table-wrap"
                role="region"
                tabIndex={0}
                aria-label="Compras antigas no crédito"
                aria-busy={inventory.isPlaceholderData}
              >
                <table
                  className={`data lc-table lc-inventory${selectable ? ' lc-selectable' : ''}`}
                >
                  <caption className="visually-hidden">Compras antigas no crédito</caption>
                  <thead>
                    <tr>
                      {selectable && (
                        <th scope="col">
                          <label
                            className="lc-select-all"
                            data-none={convertibleOnPage.length === 0 || undefined}
                          >
                            <input
                              type="checkbox"
                              aria-label="Selecionar todas as elegíveis da página"
                              checked={allOnPageSelected}
                              disabled={
                                convertibleOnPage.length === 0 || inventory.isPlaceholderData
                              }
                              onChange={toggleAllOnPage}
                            />
                            <span className="lc-select-all-text" aria-hidden="true">
                              Selecionar todas
                            </span>
                          </label>
                        </th>
                      )}
                      <th scope="col">Data</th>
                      <th scope="col">Descrição</th>
                      <th scope="col">Categoria</th>
                      <th scope="col" className="num">
                        Valor
                      </th>
                      <th scope="col">
                        <span className="visually-hidden">Estado e ações</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {pageItems.map((item) => (
                      <tr key={item.transactionId} data-closed={!isConvertible(item) || undefined}>
                        {selectable && (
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
                        )}
                        <td className="lc-date" data-secondary data-label="Data">
                          {formatDate(item.date)}
                        </td>
                        <td
                          id={`lc-description-${item.transactionId}`}
                          className="lc-description"
                          data-label="Descrição"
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
                        <td data-actions>
                          <span className="lc-end">
                            {/* "Elegível" is what the Converter button already says, so
                                it is read out but not painted on every row. */}
                            <span
                              className={
                                item.state === 'ELIGIBLE'
                                  ? 'visually-hidden'
                                  : `badge lc-badge-fit ${STATE_BADGES[item.state]}`
                              }
                              title={stateTitle(item)}
                            >
                              {INVENTORY_STATE_LABELS[item.state]}
                              {item.stateMessage && (
                                <span className="visually-hidden">. {item.stateMessage}</span>
                              )}
                            </span>
                            {/* Quiet row actions: the button name stays short and the
                                row says which purchase it belongs to. */}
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
                            {isConvertible(item) && (
                              <button
                                type="button"
                                className="btn btn-ghost lc-row-action"
                                disabled={inventory.isPlaceholderData}
                                aria-describedby={`lc-description-${item.transactionId}`}
                                title={item.state === 'ELIGIBLE' ? stateTitle(item) : undefined}
                                onClick={() => setConverting(item)}
                              >
                                Converter
                              </button>
                            )}
                          </span>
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

          {showBar && (
            <div className="lc-bar" ref={publishBarHeight}>
              <div className="lc-bar-inner">
                <span aria-live="polite">
                  {selected.size === 0
                    ? 'Nenhuma transação selecionada'
                    : selected.size === 1
                      ? '1 transação selecionada'
                      : `${selected.size} transações selecionadas`}
                  {selected.size >= MAX_BATCH_SIZE && ` (máximo de ${MAX_BATCH_SIZE} por lote)`}
                </span>
                {/* The key remounts the buttons when they wake up: the offline sweep
                    only sees added nodes, and must reach them again. */}
                <span className="lc-bar-actions" key={selected.size === 0 ? 'idle' : 'armed'}>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={selected.size === 0}
                    onClick={() => setSelected(new Map())}
                  >
                    Limpar seleção
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={selected.size === 0}
                    onClick={() => setBatchOpen(true)}
                  >
                    <Layers size={16} aria-hidden="true" />
                    Converter selecionadas
                  </button>
                </span>
              </div>
            </div>
          )}
        </>
      ) : null}

      {converting && (
        <LegacyConversionWizard
          source={converting}
          listed={pageItems.some((item) => item.transactionId === converting.transactionId)}
          onClose={() => {
            dialogClosed.current = true
            setConverting(null)
          }}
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
          onClose={() => {
            dialogClosed.current = true
            setInspectingId(null)
          }}
        />
      )}

      {batchOpen && (
        <LegacyBatchConversion
          sources={[...selected.values()]}
          listed={data?.page.content}
          onClose={() => {
            dialogClosed.current = true
            setBatchOpen(false)
          }}
          onFinished={() => setSelected(new Map())}
        />
      )}
    </div>
  )
}
