import { isCurrencyCode, type CurrencyCode } from '../../lib/money'
import type { OutboxEntry, ResourceMapping } from '../../offline/outbox/types'
import { asEdited, localId, projectList, type Projected } from '../../offline/outbox/projection'
import type { ParentRef } from '../../offline/outbox/useOutbox'
import type { Category } from '../shared/types'
import type {
  PurchaseOption,
  PurchaseOptionRequest,
  WishlistItemDetail,
  WishlistItemRequest,
} from './types'

/**
 * Reading an offline-created wishlist item back out of the queue.
 *
 * An item created without a connection has no server id, so its detail page
 * cannot be fetched — but it still has to be openable, because that page is
 * where purchase options and price observations are added, and those are
 * exactly the operations that are supposed to be able to name a parent that
 * only exists locally. The list gives such an item a negative id; this module
 * turns that id back into the queued entry it stands for.
 */

/** The queued CREATE a negative list id refers to, if it is still queued. */
export function findLocalItemEntry(
  entries: readonly OutboxEntry[],
  itemId: number,
): OutboxEntry | null {
  if (itemId >= 0) return null
  return (
    entries.find(
      (entry) =>
        entry.resourceType === 'WISHLIST_ITEM'
        && entry.operation === 'CREATE'
        && localId(entry.clientResourceId) === itemId,
    ) ?? null
  )
}

/**
 * The server id a negative local id turned into, once replay assigned one.
 *
 * Without this, someone sitting on a locally created item's page when it
 * synchronizes would be left addressing an id that stopped meaning anything.
 */
export function mappedServerId(
  mappings: readonly ResourceMapping[],
  id: number,
  resourceType: ResourceMapping['resourceType'] = 'WISHLIST_ITEM',
): number | null {
  if (id >= 0) return null
  const mapping = mappings.find(
    (candidate) =>
      candidate.resourceType === resourceType
      && localId(candidate.clientResourceId) === id,
  )
  return mapping?.serverId ?? null
}

function optionFrom(base: PurchaseOption | null, entry: OutboxEntry): PurchaseOption | null {
  if (entry.operation === 'DELETE') return base
  // A queued payload is the whole record: what it does not carry was cleared,
  // so nothing optional is filled back in from the server's copy.
  const payload = entry.payload as Partial<PurchaseOptionRequest>
  const basePrice = Number(payload.basePrice ?? base?.basePrice ?? 0)
  const shipping = Number(payload.shipping ?? 0)
  const fees = Number(payload.fees ?? 0)
  const creditCardId = payload.creditCardId ?? null
  return {
    id: base?.id ?? localId(entry.clientResourceId),
    merchant: String(payload.merchant ?? base?.merchant ?? entry.label),
    kind: payload.kind ?? base?.kind ?? 'CASH',
    basePrice,
    shipping,
    fees,
    // The sum of three numbers the user just typed — not a server calculation
    // being reproduced, which is why it is safe to show before synchronizing.
    nominalCost: basePrice + shipping + fees,
    installmentCount: payload.installmentCount ?? null,
    installmentAmount: payload.installmentAmount ?? null,
    creditCardId,
    // The payload never carries the name: the saved one holds for the same card only.
    creditCardName: base && base.creditCardId === creditCardId ? base.creditCardName : null,
    notes: payload.notes ?? null,
    version: base?.version ?? 0,
  }
}

/**
 * The base currency out of the cached `GET /settings` response.
 *
 * A queued item is created without a currency (the server gives it the user's
 * base currency when the queue drains), so until then its projection can only
 * show what the item is going to become. When the settings were never cached,
 * or hold something that is not a known currency, reais is the answer: the
 * only place that fallback lives, and only for a projection that will be
 * replaced by the server's own row.
 */
export function settingsBaseCurrency(settings: unknown): CurrencyCode {
  const candidate =
    typeof settings === 'object' && settings !== null
      ? (settings as { baseCurrency?: unknown }).baseCurrency
      : undefined
  return isCurrencyCode(candidate) ? candidate : 'BRL'
}

/**
 * The currency a queued item is denominated in: the one it was created with
 * (`payload.currency`), or the base when it was created without choosing one.
 *
 * Every projection and form that shows or parses a queued item's amounts goes
 * through this, so they all agree with what the replay will send.
 */
export function queuedItemCurrency(
  entry: OutboxEntry | null | undefined,
  base: CurrencyCode,
): CurrencyCode {
  const chosen = (entry?.payload as { currency?: unknown } | undefined)?.currency
  return isCurrencyCode(chosen) ? chosen : base
}

/**
 * Builds the detail view of an item that exists only in the queue.
 *
 * `baseCurrency` is a parameter so this stays pure: the caller reads it from
 * the cached settings (see {@link settingsBaseCurrency}). It is only the
 * fallback; the item's own queued currency wins (see {@link queuedItemCurrency}).
 *
 * `categories` is the cached list, for the same reason: the queue holds only the
 * category's id. Without the list the id is kept and the name stays blank.
 */
export function localItemDetail(
  entries: readonly OutboxEntry[],
  entry: OutboxEntry,
  baseCurrency: CurrencyCode,
  categories: readonly Category[] = [],
): WishlistItemDetail {
  const item = asEdited(entry, entries)
  const currency = queuedItemCurrency(item, baseCurrency)
  const payload = item.payload as Partial<WishlistItemRequest>
  const category =
    payload.categoryId == null
      ? null
      : {
          id: payload.categoryId,
          name: categories.find((candidate) => candidate.id === payload.categoryId)?.name ?? '',
          type: 'EXPENSE' as const,
        }
  const options = entries
    .filter(
      (candidate) =>
        candidate.resourceType === 'PURCHASE_OPTION'
        && candidate.operation === 'CREATE'
        && candidate.dependencies.includes(entry.clientResourceId),
    )
    .flatMap((candidate) => {
      const option = optionFrom(null, asEdited(candidate, entries))
      return option ? [option] : []
    })

  return {
    id: localId(entry.clientResourceId),
    name: String(payload.name ?? item.label),
    notes: payload.notes ?? null,
    category,
    currency,
    referencePrice: payload.referencePrice ?? null,
    targetPrice: payload.targetPrice ?? null,
    priority: payload.priority ?? 'MEDIUM',
    desiredDate: payload.desiredDate ?? null,
    status: payload.status ?? 'PLANNING',
    options,
    version: 0,
  }
}

/**
 * A server item as its queued edit left it, for its page and for the form whose
 * save replaces that edit. The payload is the whole record, except for the
 * status, which an edit that does not name it leaves alone.
 *
 * `pending` names the state of that edit, so a refused one is shown as refused
 * rather than as saved. `categories` is the cached list: the queue holds only
 * the category's id.
 */
export function projectItem(
  item: WishlistItemDetail,
  entries: readonly OutboxEntry[],
  categories: readonly Category[] = [],
  mappings: readonly ResourceMapping[] = [],
): Projected<WishlistItemDetail> {
  const edits = entries.filter((entry) => entry.operation === 'UPDATE')
  const [projected] = projectList([item], edits, 'WISHLIST_ITEM', (saved, entry) => {
    const payload = entry.payload as Partial<WishlistItemRequest>
    const categoryId = payload.categoryId ?? null
    return {
      ...saved!,
      name: payload.name ?? saved!.name,
      notes: payload.notes ?? null,
      category:
        categoryId === null
          ? null
          : saved!.category?.id === categoryId
            ? saved!.category
            : {
                id: categoryId,
                name: categories.find((candidate) => candidate.id === categoryId)?.name ?? '',
                type: 'EXPENSE' as const,
              },
      referencePrice: payload.referencePrice ?? null,
      targetPrice: payload.targetPrice ?? null,
      priority: payload.priority ?? saved!.priority,
      desiredDate: payload.desiredDate ?? null,
      status: payload.status ?? saved!.status,
    }
  }, mappings)
  return projected
}

/**
 * The options of a server-backed item with the queue laid over them.
 *
 * Only creations that name *this* item are folded in, so a pending option for a
 * different item never leaks onto the wrong page. One queued while the item was
 * still local names it by client id: `mappings` says which server item that is.
 */
export function projectOptions(
  serverOptions: readonly PurchaseOption[],
  entries: readonly OutboxEntry[],
  itemId: number,
  mappings: readonly ResourceMapping[] = [],
): Projected<PurchaseOption>[] {
  const serverIds = new Set(serverOptions.map((option) => option.id))
  const relevant = entries.filter((entry) => {
    if (entry.resourceType !== 'PURCHASE_OPTION') return false
    if (entry.operation === 'CREATE') {
      const parent = (entry.payload as { item?: ParentRef }).item
      if (parent?.clientResourceId === undefined) return parent?.serverId === itemId
      return mappings.some(
        (mapping) =>
          mapping.resourceType === 'WISHLIST_ITEM'
          && mapping.clientResourceId === parent.clientResourceId
          && mapping.serverId === itemId,
      )
    }
    return entry.target.serverId != null && serverIds.has(entry.target.serverId)
  })
  // An edit of a queued option has no server id, so it is not among the
  // relevant entries: it is read onto its creation here.
  const shown = relevant.map((entry) =>
    entry.operation === 'CREATE' ? asEdited(entry, entries) : entry,
  )
  return projectList(serverOptions, shown, 'PURCHASE_OPTION', optionFrom, mappings)
}
