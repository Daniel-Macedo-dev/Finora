import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { CheckCircle2, Plus } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import Money from '../../components/Money'
import Dialog from '../../components/Dialog'
import { EmptyState, ErrorState, LoadingCards } from '../../components/states'
import { formatDate } from '../../lib/format'
import type { CurrencyCode } from '../../lib/money'
import WishlistItemForm from './WishlistItemForm'
import { useOptionalVault } from '../../offline/VaultProvider'
import { localId, projectList } from '../../offline/outbox/projection'
import PendingBadge from '../offline-sync/PendingBadge'
import { useCreateWishlistItem, useWishlist } from './api'
import { queuedItemCurrency, settingsBaseCurrency } from './offlineDetail'
import {
  PRIORITY_LABELS,
  STATUS_LABELS,
  type WishlistItemRequest,
  type WishlistStatus,
} from './types'
import './wishlist.css'

const STATUS_BADGES: Record<WishlistStatus, string> = {
  PLANNING: 'badge-neutral',
  MONITORING: 'badge-info',
  READY_TO_BUY: 'badge-positive',
  PURCHASED: 'badge-positive',
  ARCHIVED: 'badge-neutral',
}

const STATUS_ORDER = Object.keys(STATUS_LABELS) as WishlistStatus[]

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

/**
 * One labelled amount of a row. A missing value stays in the grid as a dash on
 * wide screens, so the columns line up from row to row; on a phone the empty
 * ones are not drawn at all (see wishlist.css).
 */
function Figure({
  label,
  value,
  currency,
}: {
  label: string
  value: number | null
  currency: CurrencyCode
}) {
  return (
    <div className={value === null ? 'wishlist-figure wishlist-figure-empty' : 'wishlist-figure'}>
      <dt>{label}</dt>
      <dd>
        {value !== null ? (
          <Money value={value} currency={currency} />
        ) : (
          <>
            <span aria-hidden="true">—</span>
            <span className="visually-hidden">Não informado</span>
          </>
        )}
      </dd>
    </div>
  )
}

export default function WishlistPage() {
  const [formOpen, setFormOpen] = useState(false)
  const wishlist = useWishlist()
  const createMutation = useCreateWishlistItem()
  const vault = useOptionalVault()
  const queryClient = useQueryClient()
  // A queued item shows the currency it was created with; one created without
  // a pick gets the base currency from the server, which the cached settings say.
  const queuedBase = settingsBaseCurrency(queryClient.getQueryData(['settings']))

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
      if (base) {
        return {
          ...base,
          name: String(payload.name ?? base.name),
          notes: payload.notes ?? base.notes,
          referencePrice: payload.referencePrice ?? base.referencePrice,
          targetPrice: payload.targetPrice ?? base.targetPrice,
          priority: payload.priority ?? base.priority,
          desiredDate: payload.desiredDate ?? base.desiredDate,
          status: payload.status ?? base.status,
        }
      }
      return {
        id: localId(entry.clientResourceId),
        name: String(payload.name ?? entry.label),
        notes: payload.notes ?? null,
        category: null,
        currency: queuedItemCurrency(entry, queuedBase),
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
  )

  // Counts only: how many items sit in each status. No amount is added up here.
  const tally = STATUS_ORDER.map(
    (status) => [status, rows.filter((row) => row.item.status === status).length] as const,
  ).filter(([, count]) => count > 0)

  return (
    <div className="wishlist-page">
      <PageHeader
        title="Lista de desejos"
        description="Planeje compras, compare opções de pagamento e saiba a hora certa de comprar."
        actions={
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              createMutation.reset()
              setFormOpen(true)
            }}
          >
            <Plus size={16} aria-hidden="true" />
            Novo item
          </button>
        }
      />

      {wishlist.isPending ? (
        <LoadingCards variant="rows" count={4} />
      ) : wishlist.isError ? (
        <ErrorState error={wishlist.error} onRetry={() => wishlist.refetch()} />
      ) : wishlist.data && rows.length === 0 ? (
        <EmptyState
          title="Sua lista de desejos está vazia"
          description="Adicione um item que você pretende comprar, cadastre as opções de pagamento e deixe o Finora analisar qual vale mais a pena."
          action={
            <button type="button" className="btn btn-primary" onClick={() => setFormOpen(true)}>
              <Plus size={16} aria-hidden="true" />
              Novo item
            </button>
          }
        />
      ) : wishlist.data ? (
        <>
          <p className="wishlist-summary">
            <strong>{plural(rows.length, 'item', 'itens')}</strong>
            {tally.map(([status, count]) => (
              <span key={status}>
                {STATUS_LABELS[status]} <b>{count}</b>
              </span>
            ))}
          </p>
          {/* One ledger line per item. The name link is stretched over the whole
              line (wishlist.css), so the line is a single large target. */}
          <ul className="wishlist-ledger">
            {rows.map(({ item, pending }) => {
              const counts = [
                item.priceObservationCount > 0
                  ? plural(item.priceObservationCount, 'observação', 'observações')
                  : null,
                item.optionCount === 0
                  ? 'Nenhuma opção de compra'
                  : plural(item.optionCount, 'opção de compra', 'opções de compra'),
                item.desiredDate ? `Data desejada ${formatDate(item.desiredDate)}` : null,
              ]
                .filter(Boolean)
                .join(' · ')
              return (
                <li key={item.id} className="wishlist-card wishlist-row">
                  <div className="wishlist-row-main">
                    <Link to={`/wishlist/${item.id}`} className="wishlist-name">
                      {item.name}
                    </Link>
                    <div className="wishlist-meta">
                      {pending && <PendingBadge state={pending} />}
                      <span className={`badge ${STATUS_BADGES[item.status]}`}>
                        {STATUS_LABELS[item.status]}
                      </span>
                      <span className="wishlist-priority">
                        Prioridade {PRIORITY_LABELS[item.priority].toLowerCase()}
                      </span>
                      {item.targetReached === true && (
                        <span className="wishlist-reached">
                          <CheckCircle2 size={14} aria-hidden="true" />
                          Preço alvo atingido
                        </span>
                      )}
                    </div>
                    <p className="wishlist-counts">{counts}</p>
                  </div>
                  <dl className="wishlist-best">
                    <div className="wishlist-figure">
                      <dt>Melhor opção atual</dt>
                      <dd>
                        {item.bestNominalCost !== null ? (
                          <Money value={item.bestNominalCost} currency={item.currency} />
                        ) : (
                          <span className="wishlist-none">
                            {item.optionCount === 0 ? 'Sem opções ainda' : '—'}
                          </span>
                        )}
                      </dd>
                    </div>
                  </dl>
                  <dl className="wishlist-figures">
                    <Figure label="Preço alvo" value={item.targetPrice} currency={item.currency} />
                    <Figure
                      label="Último preço observado"
                      value={item.latestObservedPrice}
                      currency={item.currency}
                    />
                    <Figure
                      label="Menor preço registrado"
                      value={item.historicalMinimum}
                      currency={item.currency}
                    />
                  </dl>
                </li>
              )
            })}
          </ul>
        </>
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
