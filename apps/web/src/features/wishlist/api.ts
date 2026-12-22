import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../lib/api'
import {
  currencyFractionDigits,
  isCurrencyCode,
  parseMoneyInput,
  type CurrencyCode,
} from '../../lib/money'
import { localId } from '../../offline/outbox/projection'
import {
  assertServerIds,
  isLocalId,
  isQueued,
  serverRead,
  useOfflineOutbox,
  type QueuedMutation,
} from '../../offline/outbox/useOutbox'
import { useOptionalVault } from '../../offline/VaultProvider'
import { dropDeletedQueries } from '../credit-cards/api'
import type {
  ExecutePurchaseRequest,
  ExecutePurchaseResponse,
  PurchaseAnalysis,
  PurchaseOption,
  PurchaseOptionRequest,
  PageResponse,
  PriceChartResponse,
  PriceHistorySummary,
  PriceSnapshot,
  PriceSnapshotRequest,
  PriceSnapshotUpdateRequest,
  WishlistItemDetail,
  WishlistItemRequest,
  WishlistItemSummary,
} from './types'

/**
 * Money-input helpers shared by the item form and the purchase option form.
 * They live here, not in a form file, so neither form imports the other and the
 * component files keep exporting only components.
 */

/** Shown when a zero-decimal currency receives centavos. */
export const NO_CENTS_MESSAGE = 'O iene não tem centavos: informe um valor inteiro.'

/**
 * A stored amount as the user types it: the currency's own digits, decimal comma.
 * A zero-decimal currency holding a fractional value (legacy data) keeps its two
 * digits, so the value stays visibly wrong and is refused on save instead of being
 * rounded behind the user's back. Without a known currency it shows two digits.
 */
export function amountInput(
  value: number | null | undefined,
  currency: CurrencyCode | undefined,
): string {
  if (value == null) return ''
  const digits = currency === undefined ? 2 : currencyFractionDigits(currency)
  const shown = digits === 0 && !Number.isInteger(value) ? 2 : digits
  return value.toFixed(shown).replace('.', ',')
}

/** True when `raw` is a valid number that only fails because the currency has no centavos. */
export function isFractionOfWholeCurrency(raw: string, currency: CurrencyCode): boolean {
  return (
    currencyFractionDigits(currency) === 0 &&
    parseMoneyInput(raw, currency) === null &&
    parseMoneyInput(raw, 'USD') !== null
  )
}

export function useWishlist() {
  return useQuery({
    queryKey: ['wishlist'],
    queryFn: () => api.get<WishlistItemSummary[]>('/wishlist'),
  })
}

export interface PriceHistoryFilters {
  merchant?: string
  from?: string
  to?: string
  purchaseOptionId?: number
  paymentKind?: 'CASH' | 'INSTALLMENT'
  sort?: 'NEWEST' | 'OLDEST' | 'LOWEST' | 'HIGHEST'
}

function priceHistoryParams(filters: PriceHistoryFilters) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') params.set(key, String(value))
  }
  return params
}

export function usePriceHistory(itemId: number, page = 0, filters: PriceHistoryFilters = {}) {
  const params = priceHistoryParams({ ...filters, sort: filters.sort ?? 'NEWEST' })
  params.set('page', String(page)); params.set('size', '20')
  return useQuery({
    queryKey: ['wishlist', itemId, 'price-history', page, filters],
    // A queued option has no observation on the server: nothing to ask about.
    ...serverRead([itemId], () => isLocalId(filters.purchaseOptionId)
      ? Promise.resolve<PageResponse<PriceSnapshot>>({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 1 })
      : api.get<PageResponse<PriceSnapshot>>(`/wishlist/${itemId}/price-snapshots?${params}`)),
  })
}

export function usePriceHistorySummary(itemId: number, enabled = true) {
  return useQuery({
    queryKey: ['wishlist', itemId, 'price-history-summary'],
    ...serverRead([itemId], () => api.get<PriceHistorySummary>(`/wishlist/${itemId}/price-history-summary`)),
    enabled,
  })
}

export function usePriceHistoryChart(itemId: number, filters: PriceHistoryFilters = {}) {
  const params = priceHistoryParams(filters)
  return useQuery({
    queryKey: ['wishlist', itemId, 'price-history-chart', filters],
    ...serverRead([itemId], () => isLocalId(filters.purchaseOptionId)
      ? Promise.resolve<PriceChartResponse>({ from: '', to: '', points: [] })
      : api.get<PriceChartResponse>(`/wishlist/${itemId}/price-history-series?${params}`)),
  })
}

function invalidatePriceHistory(client: ReturnType<typeof useQueryClient>, itemId: number,
                                analysis: boolean) {
  client.invalidateQueries({ queryKey: ['wishlist'] })
  client.invalidateQueries({ queryKey: ['wishlist', itemId] })
  client.invalidateQueries({ queryKey: ['wishlist', itemId, 'price-history'] })
  client.invalidateQueries({ queryKey: ['wishlist', itemId, 'price-history-summary'] })
  client.invalidateQueries({ queryKey: ['wishlist', itemId, 'price-history-chart'] })
  if (analysis) client.invalidateQueries({ queryKey: ['wishlist', itemId, 'analysis'] })
}

/**
 * Resolves the currency a child write (purchase option, price snapshot) must be
 * stamped with.
 *
 * The server checks a child against its PARENT item's currency, while the queue
 * stamps every entry with the cached settings base unless the request names a
 * currency. So the child names its parent's: the cached item detail when the
 * item is on the server, otherwise the currency stamped on the item's queued
 * CREATE. Nothing known returns undefined and the queue's default stamp stays.
 */
function useParentItemCurrency(itemId: number, itemClientResourceId?: string) {
  const client = useQueryClient()
  const entries = useOptionalVault()?.entries
  return (): { baseCurrency?: CurrencyCode } => {
    const cached = client.getQueryData<WishlistItemDetail>(['wishlist', itemId])
    if (cached && isCurrencyCode(cached.currency)) return { baseCurrency: cached.currency }
    const queuedParent = (entries ?? []).find(
      (entry) =>
        entry.resourceType === 'WISHLIST_ITEM' &&
        entry.operation === 'CREATE' &&
        (itemClientResourceId
          ? entry.clientResourceId === itemClientResourceId
          : itemId < 0 && localId(entry.clientResourceId) === itemId),
    )
    return queuedParent?.baseCurrency ? { baseCurrency: queuedParent.baseCurrency } : {}
  }
}

function snapshotPayload(
  request: PriceSnapshotUpdateRequest,
  item: { serverId?: number; clientResourceId?: string },
  purchaseOption: { serverId?: number; clientResourceId?: string } | null,
): Record<string, unknown> {
  return {
    item,
    ...(purchaseOption ? { purchaseOption } : {}),
    merchant: request.merchant,
    paymentKind: request.paymentKind,
    basePrice: request.basePrice,
    ...(request.shipping != null ? { shipping: request.shipping } : {}),
    ...(request.fees != null ? { fees: request.fees } : {}),
    ...(request.installmentCount != null ? { installmentCount: request.installmentCount } : {}),
    ...(request.installmentAmount != null
      ? { installmentAmount: request.installmentAmount }
      : {}),
    observedOn: request.observedOn,
    ...(request.offerUrl ? { offerUrl: request.offerUrl } : {}),
    ...(request.notes ? { notes: request.notes } : {}),
  }
}

/**
 * Offline references to a parent that may not exist on the server yet.
 *
 * Both are client resource ids, set only when the item or the option was itself
 * created offline. The queue resolves them to server ids as the parents apply.
 */
export interface OfflineSnapshotParents {
  itemClientResourceId?: string
  optionClientResourceId?: string
}

export function useCreatePriceSnapshot(itemId: number, parents: OfflineSnapshotParents = {}) {
  const client = useQueryClient()
  const outbox = useOfflineOutbox()
  const parentCurrency = useParentItemCurrency(itemId, parents.itemClientResourceId)
  return useMutation({
    mutationFn: async (request: PriceSnapshotRequest): Promise<PriceSnapshot | QueuedMutation> => {
      if (outbox.enabled) {
        const item = parents.itemClientResourceId
          ? { clientResourceId: parents.itemClientResourceId }
          : { serverId: itemId }
        const purchaseOption = parents.optionClientResourceId
          ? { clientResourceId: parents.optionClientResourceId }
          : request.purchaseOptionId != null && !isLocalId(request.purchaseOptionId)
            ? { serverId: request.purchaseOptionId }
            : null
        return outbox.enqueue({
          resourceType: 'PRICE_SNAPSHOT',
          operation: 'CREATE',
          // The snapshot endpoint already treats clientRequestId as an
          // owner-scoped idempotency key, so it doubles as this resource's
          // stable client identity rather than adding a second UUID that would
          // have to be kept in step with it.
          clientResourceId: request.clientRequestId,
          baseVersion: null,
          ...parentCurrency(),
          payload: snapshotPayload(request, item, purchaseOption),
          dependencies: [
            parents.itemClientResourceId,
            parents.optionClientResourceId,
          ].filter((value): value is string => value != null),
          label: `${request.merchant} · ${request.observedOn}`,
        })
      }
      assertServerIds(itemId, request.purchaseOptionId)
      return api.post<PriceSnapshot>(`/wishlist/${itemId}/price-snapshots`, request)
    },
    onSuccess: (_data, request) => invalidatePriceHistory(client, itemId, request.updateLinkedOption),
  })
}

export function useCaptureOptionPrice(itemId: number, optionId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (request: Pick<PriceSnapshotRequest, 'clientRequestId' | 'observedOn' | 'offerUrl' | 'notes'>) => {
      assertServerIds(itemId, optionId)
      return api.post<PriceSnapshot>(`/wishlist/${itemId}/options/${optionId}/price-snapshots`, request)
    },
    onSuccess: () => invalidatePriceHistory(client, itemId, false),
  })
}

export function useUpdatePriceSnapshot(itemId: number) {
  const client = useQueryClient()
  const outbox = useOfflineOutbox()
  const parentCurrency = useParentItemCurrency(itemId)
  return useMutation({
    mutationFn: async ({
      id,
      request,
      version,
    }: {
      id: number
      request: PriceSnapshotUpdateRequest
      version?: number
    }): Promise<PriceSnapshot | QueuedMutation> => {
      if (outbox.enabled) {
        const local = outbox.localResourceId(id)
        return outbox.enqueue({
          resourceType: 'PRICE_SNAPSHOT',
          operation: 'UPDATE',
          clientResourceId: local ?? String(id),
          ...(local ? {} : { serverId: id }),
          baseVersion: local ? null : (version ?? 0),
          ...parentCurrency(),
          payload: snapshotPayload(request, { serverId: itemId }, null),
          label: `${request.merchant} · ${request.observedOn}`,
        })
      }
      assertServerIds(itemId, id, request.purchaseOptionId)
      return api.put<PriceSnapshot>(`/wishlist/${itemId}/price-snapshots/${id}`, request)
    },
    onSuccess: () => invalidatePriceHistory(client, itemId, false),
  })
}

export function useDeletePriceSnapshot(itemId: number) {
  const client = useQueryClient()
  const outbox = useOfflineOutbox()
  return useMutation({
    mutationFn: async (
      snapshot: { id: number; merchant: string; observedOn: string; version?: number },
    ): Promise<void | QueuedMutation> => {
      if (outbox.enabled) {
        // A row still waiting in the queue is addressed by the identity it was
        // created with, never by its placeholder id.
        const local = outbox.localResourceId(snapshot.id)
        return outbox.enqueue({
          resourceType: 'PRICE_SNAPSHOT',
          operation: 'DELETE',
          clientResourceId: local ?? String(snapshot.id),
          ...(local ? {} : { serverId: snapshot.id }),
          baseVersion: local ? null : (snapshot.version ?? 0),
          payload: {},
          label: `${snapshot.merchant} · ${snapshot.observedOn}`,
        })
      }
      assertServerIds(itemId, snapshot.id)
      return api.delete(`/wishlist/${itemId}/price-snapshots/${snapshot.id}`)
    },
    onSuccess: () => invalidatePriceHistory(client, itemId, false),
  })
}

/**
 * @param enabled false for an item that exists only in the offline queue: it
 *   is read from the queue, and asking for it here would only be refused
 */
export function useWishlistItem(id: number, enabled = true) {
  return useQuery({
    queryKey: ['wishlist', id],
    ...serverRead([id], () => api.get<WishlistItemDetail>(`/wishlist/${id}`)),
    enabled,
  })
}

export function usePurchaseAnalysis(id: number, enabled: boolean) {
  return useQuery({
    queryKey: ['wishlist', id, 'analysis'],
    ...serverRead([id], () => api.get<PurchaseAnalysis>(`/wishlist/${id}/analysis`)),
    enabled,
  })
}

function invalidateItem(queryClient: ReturnType<typeof useQueryClient>, id?: number) {
  queryClient.invalidateQueries({ queryKey: ['wishlist'] })
  queryClient.invalidateQueries({ queryKey: ['insights'] })
  if (id !== undefined) {
    queryClient.invalidateQueries({ queryKey: ['wishlist', id] })
  }
}

function itemPayload(request: WishlistItemRequest): Record<string, unknown> {
  return {
    name: request.name,
    priority: request.priority,
    ...(request.notes ? { notes: request.notes } : {}),
    ...(request.categoryId != null ? { categoryId: request.categoryId } : {}),
    ...(request.referencePrice != null ? { referencePrice: request.referencePrice } : {}),
    ...(request.targetPrice != null ? { targetPrice: request.targetPrice } : {}),
    ...(request.desiredDate ? { desiredDate: request.desiredDate } : {}),
    ...(request.status ? { status: request.status } : {}),
  }
}

/**
 * The create request may name the item's currency. Offline, the queued entry is
 * then stamped with that currency instead of the cached settings base, so it
 * replays as the currency the user chose even after the base changed. Without a
 * chosen currency the payload carries none and the queue's default stamp stays.
 */
export function useCreateWishlistItem() {
  const queryClient = useQueryClient()
  const outbox = useOfflineOutbox()
  return useMutation({
    mutationFn: async (
      request: WishlistItemRequest & { currency?: CurrencyCode },
    ): Promise<WishlistItemDetail | QueuedMutation> => {
      if (outbox.enabled) {
        return outbox.enqueue({
          resourceType: 'WISHLIST_ITEM',
          operation: 'CREATE',
          clientResourceId: outbox.newResourceId(),
          baseVersion: null,
          ...(request.currency ? { baseCurrency: request.currency } : {}),
          payload: {
            ...itemPayload(request),
            ...(request.currency ? { currency: request.currency } : {}),
          },
          label: request.name,
        })
      }
      return api.post<WishlistItemDetail>('/wishlist', request)
    },
    onSuccess: () => invalidateItem(queryClient),
  })
}

export function useUpdateWishlistItem() {
  const queryClient = useQueryClient()
  const outbox = useOfflineOutbox()
  const entries = useOptionalVault()?.entries
  return useMutation({
    mutationFn: async ({
      id,
      request,
      version,
    }: {
      id: number
      request: WishlistItemRequest
      version?: number
    }): Promise<WishlistItemDetail | QueuedMutation> => {
      if (outbox.enabled) {
        const local = outbox.localResourceId(id)
        // An edit of an item still waiting in the queue folds into its CREATE
        // and replaces that payload. The CREATE's chosen currency would be
        // lost, leaving a base-sensitive create the server may refuse, so the
        // edit carries it forward. A server item's UPDATE never names one.
        const queuedCurrency = local
          ? (entries ?? []).find(
              (entry) =>
                entry.resourceType === 'WISHLIST_ITEM' &&
                entry.operation === 'CREATE' &&
                entry.clientResourceId === local,
            )?.payload.currency
          : undefined
        return outbox.enqueue({
          resourceType: 'WISHLIST_ITEM',
          operation: 'UPDATE',
          clientResourceId: local ?? String(id),
          ...(local ? {} : { serverId: id }),
          baseVersion: local ? null : (version ?? 0),
          payload: {
            ...itemPayload(request),
            ...(isCurrencyCode(queuedCurrency) ? { currency: queuedCurrency } : {}),
          },
          label: request.name,
        })
      }
      assertServerIds(id)
      return api.put<WishlistItemDetail>(`/wishlist/${id}`, request)
    },
    onSuccess: (_data, variables) => invalidateItem(queryClient, variables.id),
  })
}

export function useDeleteWishlistItem() {
  const queryClient = useQueryClient()
  const outbox = useOfflineOutbox()
  return useMutation({
    mutationFn: async (item: {
      id: number
      name: string
      version?: number
    }): Promise<void | QueuedMutation> => {
      if (outbox.enabled) {
        // A row still waiting in the queue is addressed by the identity it was
        // created with, never by its placeholder id.
        const local = outbox.localResourceId(item.id)
        return outbox.enqueue({
          resourceType: 'WISHLIST_ITEM',
          operation: 'DELETE',
          clientResourceId: local ?? String(item.id),
          ...(local ? {} : { serverId: item.id }),
          baseVersion: local ? null : (item.version ?? 0),
          payload: {},
          label: item.name,
        })
      }
      assertServerIds(item.id)
      return api.delete(`/wishlist/${item.id}`)
    },
    onSuccess: (result, item) => {
      // Only queued: the server keeps the item until the queue is replayed.
      if (isQueued(result)) {
        invalidateItem(queryClient)
        return
      }
      // Gone, and its page is still mounted: the ['wishlist'] prefix would
      // refetch what that page observes, so this item is left out of it.
      dropDeletedQueries(queryClient, ['wishlist', item.id])
      queryClient.invalidateQueries({
        queryKey: ['wishlist'],
        predicate: (query) => query.queryKey[1] !== item.id,
      })
      queryClient.invalidateQueries({ queryKey: ['insights'] })
    },
  })
}

function optionPayload(
  request: PurchaseOptionRequest,
  item: { serverId?: number; clientResourceId?: string },
): Record<string, unknown> {
  return {
    item,
    merchant: request.merchant,
    kind: request.kind,
    basePrice: request.basePrice,
    ...(request.shipping != null ? { shipping: request.shipping } : {}),
    ...(request.fees != null ? { fees: request.fees } : {}),
    ...(request.installmentCount != null ? { installmentCount: request.installmentCount } : {}),
    ...(request.installmentAmount != null
      ? { installmentAmount: request.installmentAmount }
      : {}),
    ...(request.creditCardId != null ? { creditCardId: request.creditCardId } : {}),
    ...(request.notes ? { notes: request.notes } : {}),
  }
}

/**
 * @param itemClientResourceId set when the parent item was itself created
 *   offline, so the option can name a parent that has no server id yet
 */
export function useAddOption(itemId: number, itemClientResourceId?: string) {
  const queryClient = useQueryClient()
  const outbox = useOfflineOutbox()
  const parentCurrency = useParentItemCurrency(itemId, itemClientResourceId)
  return useMutation({
    mutationFn: async (
      request: PurchaseOptionRequest,
    ): Promise<PurchaseOption | QueuedMutation> => {
      if (outbox.enabled) {
        const parent = itemClientResourceId
          ? { clientResourceId: itemClientResourceId }
          : { serverId: itemId }
        return outbox.enqueue({
          resourceType: 'PURCHASE_OPTION',
          operation: 'CREATE',
          clientResourceId: outbox.newResourceId(),
          baseVersion: null,
          ...parentCurrency(),
          payload: optionPayload(request, parent),
          // A child queued under an unsynchronized parent must never be sent
          // before it; the replay engine orders on exactly this.
          dependencies: itemClientResourceId ? [itemClientResourceId] : [],
          label: request.merchant,
        })
      }
      assertServerIds(itemId)
      return api.post<PurchaseOption>(`/wishlist/${itemId}/options`, request)
    },
    onSuccess: () => invalidateItem(queryClient, itemId),
  })
}

export function useUpdateOption(itemId: number) {
  const queryClient = useQueryClient()
  const outbox = useOfflineOutbox()
  const parentCurrency = useParentItemCurrency(itemId)
  const entries = useOptionalVault()?.entries
  return useMutation({
    mutationFn: async ({
      optionId,
      request,
      version,
    }: {
      optionId: number
      request: PurchaseOptionRequest
      version?: number
    }): Promise<PurchaseOption | QueuedMutation> => {
      if (outbox.enabled) {
        const local = outbox.localResourceId(optionId)
        // The edit of a queued option replaces its payload, so the parent is
        // named as its CREATE named it: under a queued item, by the client id.
        const queuedParent = local
          ? entries?.find(
              (entry) =>
                entry.resourceType === 'PURCHASE_OPTION' &&
                entry.operation === 'CREATE' &&
                entry.clientResourceId === local,
            )?.payload.item
          : undefined
        return outbox.enqueue({
          resourceType: 'PURCHASE_OPTION',
          operation: 'UPDATE',
          clientResourceId: local ?? String(optionId),
          ...(local ? {} : { serverId: optionId }),
          baseVersion: local ? null : (version ?? 0),
          ...parentCurrency(),
          payload: optionPayload(
            request,
            (queuedParent as { serverId?: number; clientResourceId?: string } | undefined)
              ?? { serverId: itemId },
          ),
          label: request.merchant,
        })
      }
      assertServerIds(itemId, optionId)
      return api.put<PurchaseOption>(`/wishlist/${itemId}/options/${optionId}`, request)
    },
    onSuccess: () => invalidateItem(queryClient, itemId),
  })
}

export function useDeleteOption(itemId: number) {
  const queryClient = useQueryClient()
  const outbox = useOfflineOutbox()
  return useMutation({
    mutationFn: async (option: {
      id: number
      merchant: string
      version?: number
    }): Promise<void | QueuedMutation> => {
      if (outbox.enabled) {
        // A row still waiting in the queue is addressed by the identity it was
        // created with, never by its placeholder id.
        const local = outbox.localResourceId(option.id)
        return outbox.enqueue({
          resourceType: 'PURCHASE_OPTION',
          operation: 'DELETE',
          clientResourceId: local ?? String(option.id),
          ...(local ? {} : { serverId: option.id }),
          baseVersion: local ? null : (option.version ?? 0),
          payload: {},
          label: option.merchant,
        })
      }
      assertServerIds(itemId, option.id)
      return api.delete(`/wishlist/${itemId}/options/${option.id}`)
    },
    onSuccess: () => invalidateItem(queryClient, itemId),
  })
}

/**
 * Executes a selected option as a real financial event (expense transaction
 * or card purchase). Every financial aggregate may change, so the whole
 * financial cache is invalidated.
 */
export function useExecutePurchase(itemId: number) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (request: ExecutePurchaseRequest) => {
      assertServerIds(itemId, request.optionId)
      return api.post<ExecutePurchaseResponse>(`/wishlist/${itemId}/purchase`, request)
    },
    onSuccess: () => {
      invalidateItem(queryClient, itemId)
      queryClient.invalidateQueries({ queryKey: ['transactions'] })
      queryClient.invalidateQueries({ queryKey: ['credit-cards'] })
      queryClient.invalidateQueries({ queryKey: ['dashboard'] })
      queryClient.invalidateQueries({ queryKey: ['budgets'] })
      queryClient.invalidateQueries({ queryKey: ['accounts'] })
      queryClient.invalidateQueries({ queryKey: ['forecast'] })
    },
  })
}
