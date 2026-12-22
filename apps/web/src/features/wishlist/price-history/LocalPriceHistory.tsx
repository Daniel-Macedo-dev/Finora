import { useEffect, useState } from 'react'
import { Plus } from 'lucide-react'
import { EmptyState } from '../../../components/states'
import { formatDate } from '../../../lib/format'
import { formatMoney, type CurrencyCode } from '../../../lib/money'
import PendingBadge from '../../offline-sync/PendingBadge'
import type { OutboxEntry } from '../../../offline/outbox/types'
import type { PurchaseOption } from '../types'
import { SnapshotDialog, type OfflineParents } from './PriceHistorySection'
import './priceHistory.css'

interface Props {
  itemId: number
  options: PurchaseOption[]
  offline: OfflineParents
  entries: readonly OutboxEntry[]
  itemClientResourceId: string
  /** The item's currency: every queued amount is shown in it. */
  currency: CurrencyCode
  /** Told while the observation dialog is open, so the page keeps it mounted. */
  onFormOpenChange?: (open: boolean) => void
}

interface QueuedObservation {
  key: string
  merchant: string
  observedOn: string
  nominalCost: number
  paymentKind: string
}

/**
 * The price history of an item that exists only in the queue.
 *
 * There is no server series to chart, summarise or filter — the server has
 * never seen this item — so the section shows exactly what is true: the
 * observations waiting to be sent. Showing the ordinary history UI with empty
 * KPIs would read as "no prices recorded" rather than "not synchronized yet".
 */
export default function LocalPriceHistory({
  itemId,
  options,
  offline,
  entries,
  itemClientResourceId,
  currency,
  onFormOpenChange,
}: Props) {
  const [formOpen, setFormOpen] = useState(false)
  useEffect(() => {
    onFormOpenChange?.(formOpen)
    return () => onFormOpenChange?.(false)
  }, [formOpen, onFormOpenChange])

  const observations: QueuedObservation[] = entries
    .filter(
      (entry) =>
        entry.resourceType === 'PRICE_SNAPSHOT'
        && entry.operation === 'CREATE'
        && entry.dependencies.includes(itemClientResourceId),
    )
    .map((entry) => {
      const payload = entry.payload as {
        merchant?: string
        observedOn?: string
        basePrice?: number
        shipping?: number
        fees?: number
        paymentKind?: string
      }
      return {
        key: entry.clientMutationId,
        merchant: String(payload.merchant ?? entry.label),
        observedOn: String(payload.observedOn ?? entry.createdAt.slice(0, 10)),
        nominalCost:
          Number(payload.basePrice ?? 0) + Number(payload.shipping ?? 0) + Number(payload.fees ?? 0),
        paymentKind: payload.paymentKind === 'INSTALLMENT' ? 'Parcelado' : 'À vista',
      }
    })

  return (
    <section
      id="historico-de-precos"
      className="wishlist-detail-section price-history"
      aria-labelledby="price-history-title"
    >
      <div className="wishlist-detail-section-header">
        <div>
          <h2 id="price-history-title">Histórico de preços</h2>
          <p className="price-lede">
            Este item ainda não foi enviado ao servidor, então só aparecem aqui as observações
            registradas offline.
          </p>
        </div>
        <button className="btn btn-primary" type="button" onClick={() => setFormOpen(true)}>
          <Plus size={16} aria-hidden="true" /> Registrar preço
        </button>
      </div>

      {observations.length === 0 ? (
        <EmptyState
          title="Nenhum preço observado"
          description="Registre um preço para acompanhá-lo assim que o item for sincronizado."
        />
      ) : (
        <div className="price-table-wrap">
          {/* The CSS turns the table parts into blocks and grids below the wide
              column, so the table roles are spelled out to keep them in the
              accessibility tree; the header row is only clipped there. */}
          <table className="price-table" role="table">
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">Data</th>
                <th scope="col" role="columnheader">Loja</th>
                <th scope="col" role="columnheader">Pagamento</th>
                <th scope="col" role="columnheader">Total</th>
                <th scope="col" role="columnheader">Situação</th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {observations.map((observation) => (
                <tr key={observation.key} role="row">
                  <td role="cell" className="price-col-date">{formatDate(observation.observedOn)}</td>
                  <td role="cell" className="price-col-merchant">{observation.merchant}</td>
                  <td role="cell" className="price-col-payment">{observation.paymentKind}</td>
                  <td role="cell" className="price-col-total">{formatMoney(observation.nominalCost, currency)}</td>
                  <td role="cell" className="price-col-offer">
                    <PendingBadge state="CREATED" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <SnapshotDialog
        key={String(formOpen)}
        itemId={itemId}
        options={options}
        offline={offline}
        currency={currency}
        open={formOpen}
        initial={null}
        onClose={() => setFormOpen(false)}
      />
    </section>
  )
}
