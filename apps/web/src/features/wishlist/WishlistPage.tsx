import { Fragment, useState } from 'react'
import { Link } from 'react-router-dom'
import { Check, CheckCircle2, ChevronRight, Plus } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import Money from '../../components/Money'
import Dialog from '../../components/Dialog'
import { EmptyState, ErrorState, LoadingCards } from '../../components/states'
import { formatDate } from '../../lib/format'
import WishlistItemForm from './WishlistItemForm'
import { useOptionalVault } from '../../offline/VaultProvider'
import { localId, projectList, type PendingState } from '../../offline/outbox/projection'
import PendingBadge from '../offline-sync/PendingBadge'
import { queuedCurrency } from '../offline-sync/queuedCurrency'
import { useCreateWishlistItem, useWishlist } from './api'
import PriceScale, { ScaleLegend } from './list/PriceScale'
import { currentPrice, groupRows, priceMark, scaleNotes, targetVerdict } from './list/placement'
import {
  PRIORITY_LABELS,
  STATUS_LABELS,
  type WishlistItemRequest,
  type WishlistItemSummary,
  type WishlistPriority,
  type WishlistStatus,
} from './types'
import './wishlist.css'
import './list/chart.css'

const STATUS_BADGES: Record<WishlistStatus, string> = {
  PLANNING: 'badge-neutral',
  MONITORING: 'badge-info',
  READY_TO_BUY: 'badge-positive',
  PURCHASED: 'badge-positive',
  ARCHIVED: 'badge-neutral',
}

const STATUS_ORDER = Object.keys(STATUS_LABELS) as WishlistStatus[]

/** How many of the four pips a priority fills: a shape, so colour is not the only cue. */
const PRIORITY_LEVEL: Record<WishlistPriority, number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  ESSENTIAL: 4,
}
const PIPS = [1, 2, 3, 4]

type StatusFilter = WishlistStatus | 'ALL'

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

/** One item: what it is, where its price sits against the target, and both figures. */
function WishRow({ item, pending }: { item: WishlistItemSummary; pending: PendingState | null }) {
  const phrases = [
    item.priceObservationCount > 0
      ? plural(item.priceObservationCount, 'observação', 'observações')
      : null,
    item.optionCount === 0
      ? 'Nenhuma opção de compra'
      : plural(item.optionCount, 'opção de compra', 'opções de compra'),
    item.desiredDate ? `Data desejada ${formatDate(item.desiredDate)}` : null,
  ].filter((phrase): phrase is string => phrase !== null)
  const current = currentPrice(item)
  const verdict = targetVerdict(item)
  return (
    <li className="wishlist-card wl-row">
      <div className="wl-main">
        {/* The link is stretched over the whole row (chart.css): one large target. */}
        <Link to={`/wishlist/${item.id}`} className="wl-name">
          {item.name}
        </Link>
        <div className="wl-meta">
          {pending && <PendingBadge state={pending} />}
          <span className={`badge ${STATUS_BADGES[item.status]}`}>
            {item.status === 'READY_TO_BUY' && <CheckCircle2 size={12} aria-hidden="true" />}
            {STATUS_LABELS[item.status]}
          </span>
          <span className="wl-priority" data-level={PRIORITY_LEVEL[item.priority]}>
            <span className="wl-pips" aria-hidden="true">
              {PIPS.map((pip) => (
                <i key={pip} data-on={pip <= PRIORITY_LEVEL[item.priority]} />
              ))}
            </span>
            {`Prioridade ${PRIORITY_LABELS[item.priority].toLowerCase()}`}
          </span>
          {phrases.map((phrase, index) => (
            <Fragment key={phrase}>
              {index > 0 && ' '}
              <span className="wishlist-phrase">{phrase}</span>
            </Fragment>
          ))}
        </div>
      </div>
      <PriceScale mark={priceMark(item)} notes={scaleNotes(item)} />
      <dl className="wl-prices">
        <div className="wl-price wl-current">
          <dt>{current ? current.label : 'Preço atual'}</dt>
          <dd>
            {current ? (
              <Money value={current.value} currency={item.currency} />
            ) : (
              <span className="wl-none">
                {item.optionCount === 0 ? 'Sem opções ainda' : 'Sem preço ainda'}
              </span>
            )}
          </dd>
        </div>
        <div className="wl-price wl-target">
          <dt>Preço alvo</dt>
          <dd>
            {item.targetPrice !== null ? (
              <Money value={item.targetPrice} currency={item.currency} />
            ) : (
              <span className="wl-none">Sem alvo</span>
            )}
            {verdict === true && (
              <span className="wl-reached">
                <CheckCircle2 size={14} aria-hidden="true" />
                Alvo atingido
              </span>
            )}
            {verdict === false && <span className="wl-not-reached">Alvo não atingido</span>}
          </dd>
        </div>
      </dl>
      {/* The sign that a row opens: at its far end, so a wrapping name never moves it. */}
      <ChevronRight className="wl-open" aria-hidden="true" />
    </li>
  )
}

export default function WishlistPage() {
  const [formOpen, setFormOpen] = useState(false)
  const [filter, setFilter] = useState<StatusFilter>('ALL')
  const wishlist = useWishlist()
  const createMutation = useCreateWishlistItem()
  const vault = useOptionalVault()

  function openForm() {
    createMutation.reset()
    setFormOpen(true)
  }

  function handleCreate(request: WishlistItemRequest) {
    createMutation.mutate(request, { onSuccess: () => setFormOpen(false) })
  }

  /**
   * The server's list with the queue laid over it.
   *
   * Counts and best-cost figures stay null on a queued item: they are computed
   * from options and observations the server has not seen yet, and a confident
   * "R$ 0,00" would be worse than an honest blank.
   */
  const rows = projectList(
    wishlist.data ?? [],
    vault?.entries ?? [],
    'WISHLIST_ITEM',
    (base, entry) => {
      if (entry.operation === 'DELETE') return base
      const payload = entry.payload as Partial<WishlistItemRequest>
      // A queued payload is the whole record: what it does not carry was
      // cleared. The status is the exception: the server keeps it when unnamed.
      if (base) {
        const targetPrice = payload.targetPrice ?? null
        return {
          ...base,
          name: String(payload.name ?? base.name),
          notes: payload.notes ?? null,
          referencePrice: payload.referencePrice ?? null,
          targetPrice,
          // The flag was computed by the server on the old target; once a queued
          // edit moves the target it no longer describes the one on screen.
          targetReached: targetPrice !== base.targetPrice ? null : base.targetReached,
          priority: payload.priority ?? base.priority,
          desiredDate: payload.desiredDate ?? null,
          status: payload.status ?? base.status,
        }
      }
      return {
        id: localId(entry.clientResourceId),
        name: String(payload.name ?? entry.label),
        notes: payload.notes ?? null,
        category: null,
        currency: queuedCurrency(entry),
        referencePrice: payload.referencePrice ?? null,
        targetPrice: payload.targetPrice ?? null,
        priority: payload.priority ?? 'MEDIUM',
        desiredDate: payload.desiredDate ?? null,
        status: payload.status ?? 'PLANNING',
        optionCount: (vault?.entries ?? []).filter(
          (candidate) =>
            candidate.resourceType === 'PURCHASE_OPTION'
            && candidate.operation === 'CREATE'
            && candidate.dependencies.includes(entry.clientResourceId),
        ).length,
        bestNominalCost: null,
        priceObservationCount: 0,
        latestObservedPrice: null,
        latestObservedOn: null,
        historicalMinimum: null,
        targetReached: null,
        version: 0,
      }
    },
    vault?.mappings,
  )

  // Counts only: how many items sit in each status, and how many the API says
  // reached their target. No amount is added up here.
  const countOf = (status: WishlistStatus) =>
    rows.filter((row) => row.item.status === status).length
  const chipStatuses = STATUS_ORDER.filter((status) => countOf(status) > 0 || status === filter)
  const targetReachedCount = rows.filter((row) => row.item.targetReached === true).length

  // The filter works on the rows already loaded; it is derived, not stored.
  const visible = filter === 'ALL' ? rows : rows.filter((row) => row.item.status === filter)
  const groups = groupRows(visible)
  const marks = visible.flatMap((row) => priceMark(row.item) ?? [])
  // The words for the two sides of the line go above the first rows that draw it.
  const axisGroup = groups.find((group) => group.rows.some((row) => priceMark(row.item)))?.id

  const listEmpty =
    !wishlist.isPending && !wishlist.isError && wishlist.data !== undefined && rows.length === 0

  return (
    <div className="wishlist-page">
      <PageHeader
        title="Lista de desejos"
        description="Planeje compras, compare opções de pagamento e saiba a hora certa de comprar."
        // An empty list has one primary action, the one in the empty state.
        actions={
          listEmpty ? undefined : (
            <button type="button" className="btn btn-primary" onClick={openForm}>
              <Plus size={16} aria-hidden="true" />
              Novo item
            </button>
          )
        }
      />

      {wishlist.isPending ? (
        <LoadingCards variant="rows" count={4} />
      ) : wishlist.isError ? (
        <ErrorState error={wishlist.error} onRetry={() => wishlist.refetch()} />
      ) : listEmpty ? (
        <EmptyState
          title="Sua lista de desejos está vazia"
          description="Adicione um item que você pretende comprar, cadastre as opções de pagamento e deixe o Finora analisar qual vale mais a pena."
          action={
            <button type="button" className="btn btn-primary" onClick={openForm}>
              <Plus size={16} aria-hidden="true" />
              Novo item
            </button>
          }
        />
      ) : wishlist.data ? (
        <div className="wishlist-board">
          <div className="wl-toolbar">
            <section className="wishlist-strip" aria-label="Resumo da lista">
              <dl>
                <div className="wishlist-strip-cell">
                  <dt>Itens</dt>
                  <dd>{rows.length}</dd>
                </div>
                <div className="wishlist-strip-cell">
                  <dt>Prontos para comprar</dt>
                  <dd>{countOf('READY_TO_BUY')}</dd>
                </div>
                <div className="wishlist-strip-cell">
                  <dt>Com alvo atingido</dt>
                  <dd>{targetReachedCount}</dd>
                </div>
              </dl>
            </section>

            <div className="wishlist-filter" role="group" aria-label="Filtrar por status" data-reads-only>
              <button
                type="button"
                className="wishlist-chip"
                aria-pressed={filter === 'ALL'}
                onClick={() => setFilter('ALL')}
              >
                {filter === 'ALL' && <Check size={14} aria-hidden="true" />}
                Todos <b>{rows.length}</b>
              </button>
              {chipStatuses.map((status) => (
                <button
                  key={status}
                  type="button"
                  className="wishlist-chip"
                  aria-pressed={filter === status}
                  onClick={() => setFilter(status)}
                >
                  {filter === status && <Check size={14} aria-hidden="true" />}
                  {STATUS_LABELS[status]} <b>{countOf(status)}</b>
                </button>
              ))}
            </div>
          </div>

          {visible.length === 0 ? (
            <div className="wishlist-filter-empty">
              <p>
                Nenhum item com o status “{filter === 'ALL' ? '' : STATUS_LABELS[filter]}”.
              </p>
              <button type="button" className="btn btn-secondary" onClick={() => setFilter('ALL')} data-reads-only>
                Limpar filtro
              </button>
            </div>
          ) : (
            <div className="wl-chart">
              {groups.map((group) => (
                <div key={group.id} className="wl-group" data-group={group.id}>
                  <div className="wl-group-head">
                    <h2>
                      {group.id === 'reached' && <CheckCircle2 size={16} aria-hidden="true" />}
                      <span>
                        {group.title} <b>{group.rows.length}</b>
                      </span>
                    </h2>
                    {group.id === axisGroup && (
                      <p className="wl-axis">
                        <span>Abaixo do alvo</span>{' '}
                        <span>
                          <span>Acima do alvo</span> <span>Dobro do alvo</span>
                        </span>
                      </p>
                    )}
                  </div>
                  <ul className="wl-rows">
                    {group.rows.map(({ item, pending }) => (
                      <WishRow key={item.id} item={item} pending={pending} />
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}

          <div className="wl-foot">
            <p className="wishlist-shown" role="status" aria-live="polite">
              {filter === 'ALL'
                ? plural(rows.length, 'item', 'itens')
                : `Mostrando ${visible.length} de ${plural(rows.length, 'item', 'itens')}`}
            </p>
            <ScaleLegend marks={marks} />
          </div>
        </div>
      ) : null}

      <Dialog open={formOpen} title="Novo item" onClose={() => setFormOpen(false)} wide>
        <WishlistItemForm
          busy={createMutation.isPending}
          submitError={createMutation.error}
          onSubmit={handleCreate}
          onCancel={() => setFormOpen(false)}
        />
      </Dialog>
    </div>
  )
}
