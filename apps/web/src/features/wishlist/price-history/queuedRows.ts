import { localId, projectList, type Projected } from '../../../offline/outbox/projection'
import type { OutboxEntry, ResourceMapping } from '../../../offline/outbox/types'
import type { ParentRef } from '../../../offline/outbox/useOutbox'
import type { PriceHistoryFilters } from '../api'
import type { PriceSnapshot } from '../types'

type QueuedPayload = Partial<PriceSnapshot> & { item?: ParentRef; purchaseOption?: ParentRef }

/**
 * A queued observation as the row it will be: a new one, or a saved one as its
 * edit left it. A queued payload is the whole record: what it does not carry
 * was cleared.
 */
export function queuedSnapshot(
  saved: PriceSnapshot | null,
  entry: OutboxEntry,
  mappings: readonly ResourceMapping[],
): PriceSnapshot {
  const payload = entry.payload as QueuedPayload
  const link = payload.purchaseOption
  let purchaseOptionId = link?.serverId ?? null
  if (link?.clientResourceId !== undefined) {
    const sent = mappings.find(
      (mapping) =>
        mapping.resourceType === 'PURCHASE_OPTION' &&
        mapping.clientResourceId === link.clientResourceId,
    )
    purchaseOptionId = sent?.serverId ?? localId(link.clientResourceId)
  }
  // Another link than the saved one: what was said about the old option no longer holds.
  const relinked = purchaseOptionId !== (saved?.purchaseOptionId ?? null)
  const basePrice = Number(payload.basePrice ?? saved?.basePrice ?? 0)
  const shipping = Number(payload.shipping ?? 0)
  const fees = Number(payload.fees ?? 0)
  return {
    id: saved?.id ?? localId(entry.clientResourceId),
    purchaseOptionId,
    linkedOptionAvailable: relinked ? purchaseOptionId !== null : (saved?.linkedOptionAvailable ?? false),
    seriesKey: relinked ? '' : (saved?.seriesKey ?? ''),
    merchant: String(payload.merchant ?? saved?.merchant ?? entry.label),
    paymentKind: payload.paymentKind ?? saved?.paymentKind ?? 'CASH',
    basePrice,
    shipping,
    fees,
    // The sum of three amounts the person typed, the same the server adds up.
    nominalCost: basePrice + shipping + fees,
    installmentCount: payload.installmentCount ?? null,
    installmentAmount: payload.installmentAmount ?? null,
    observedOn: String(payload.observedOn ?? saved?.observedOn ?? entry.createdAt.slice(0, 10)),
    offerUrl: payload.offerUrl ?? null,
    notes: payload.notes ?? null,
    version: saved?.version ?? 0,
  }
}

/** Whether a queued creation belongs to this server item, however it names it. */
function createdUnder(entry: OutboxEntry, itemId: number, mappings: readonly ResourceMapping[]): boolean {
  const item = (entry.payload as QueuedPayload).item
  if (item?.serverId === itemId) return true
  return mappings.some(
    (mapping) =>
      mapping.resourceType === 'WISHLIST_ITEM' &&
      mapping.clientResourceId === item?.clientResourceId &&
      mapping.serverId === itemId,
  )
}

/** The saved observations of an item with the queue laid over them, new ones first. */
export function projectHistory(
  saved: readonly PriceSnapshot[],
  entries: readonly OutboxEntry[],
  itemId: number,
  mappings: readonly ResourceMapping[],
): Projected<PriceSnapshot>[] {
  const relevant = entries.filter(
    (entry) => entry.operation !== 'CREATE' || createdUnder(entry, itemId, mappings),
  )
  // The mappings drop a refused change that a later accepted one has overtaken.
  return projectList(saved, relevant, 'PRICE_SNAPSHOT', (row, entry) => queuedSnapshot(row, entry, mappings), mappings)
}

/** The server's comparison of store names: no accents, case or repeated spaces. */
function storeKey(name: string): string {
  return name.normalize('NFD').replace(/\p{M}+/gu, '').trim().toLowerCase().replace(/\s+/g, ' ')
}

/** The list filters, for a row the server has not seen and so could not filter. */
export function matchesFilters(row: PriceSnapshot, filters: PriceHistoryFilters): boolean {
  return (
    (!filters.merchant?.trim() || storeKey(row.merchant) === storeKey(filters.merchant)) &&
    (!filters.from || row.observedOn >= filters.from) &&
    (!filters.to || row.observedOn <= filters.to) &&
    (filters.purchaseOptionId === undefined || row.purchaseOptionId === filters.purchaseOptionId) &&
    (!filters.paymentKind || row.paymentKind === filters.paymentKind)
  )
}
