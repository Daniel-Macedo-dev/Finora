import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, queryString, type PageResponse } from '../../lib/api'
import { useOfflineOutbox, type QueuedMutation } from '../../offline/outbox/useOutbox'
import type { Transaction, TransactionFilters, TransactionRequest } from './types'

const PAGE_SIZE = 20

export function useTransactions(filters: TransactionFilters) {
  return useQuery({
    queryKey: ['transactions', filters],
    queryFn: () =>
      api.get<PageResponse<Transaction>>(
        `/transactions${queryString({
          month: filters.month,
          type: filters.type,
          categoryId: filters.categoryId,
          search: filters.search,
          page: filters.page,
          size: PAGE_SIZE,
        })}`,
      ),
  })
}

/**
 * Every query root whose answer the server computes from transactions. A write
 * can start from the frame over any page, so each one that may be on screen has
 * to be asked for again. `settings` is here for `baseCurrencyChangeable`.
 */
const DERIVED_FROM_TRANSACTIONS = [
  'transactions',
  'dashboard',
  'insights',
  'budgets',
  'accounts',
  'accounts-overview',
  'forecast',
  'reports',
  'wishlist',
  'settings',
  'legacy-conversions',
  'statement-imports',
]

function invalidateFinancialData(queryClient: ReturnType<typeof useQueryClient>) {
  for (const root of DERIVED_FROM_TRANSACTIONS) {
    queryClient.invalidateQueries({ queryKey: [root] })
  }
}

/** The queued form of a request: plain JSON, exactly what the endpoint expects. */
function toPayload(request: TransactionRequest): Record<string, unknown> {
  return {
    type: request.type,
    amount: request.amount,
    description: request.description,
    date: request.date,
    categoryId: request.categoryId,
    ...(request.accountId != null ? { accountId: request.accountId } : {}),
    ...(request.paymentMethod ? { paymentMethod: request.paymentMethod } : {}),
    ...(request.notes ? { notes: request.notes } : {}),
  }
}

export function useCreateTransaction() {
  const queryClient = useQueryClient()
  const outbox = useOfflineOutbox()
  return useMutation({
    mutationFn: async (request: TransactionRequest): Promise<Transaction | QueuedMutation> => {
      if (outbox.enabled) {
        // No CSRF bootstrap and no fetch: the change goes straight into the
        // encrypted queue and the app stays entirely offline.
        return outbox.enqueue({
          resourceType: 'TRANSACTION',
          operation: 'CREATE',
          clientResourceId: outbox.newResourceId(),
          baseVersion: null,
          payload: toPayload(request),
          label: request.description,
        })
      }
      return api.post<Transaction>('/transactions', request)
    },
    onSuccess: () => invalidateFinancialData(queryClient),
  })
}

export interface UpdateTransactionInput {
  id: number
  request: TransactionRequest
  /** The version the user was looking at; the conflict check depends on it. */
  version?: number
  /** Set when editing something this device created offline. */
  clientResourceId?: string
}

export function useUpdateTransaction() {
  const queryClient = useQueryClient()
  const outbox = useOfflineOutbox()
  return useMutation({
    mutationFn: async ({
      id,
      request,
      version,
      clientResourceId,
    }: UpdateTransactionInput): Promise<Transaction | QueuedMutation> => {
      if (outbox.enabled) {
        const local = clientResourceId ?? outbox.localResourceId(id)
        return outbox.enqueue({
          resourceType: 'TRANSACTION',
          operation: 'UPDATE',
          clientResourceId: local ?? String(id),
          ...(local ? {} : { serverId: id }),
          baseVersion: local ? null : (version ?? 0),
          payload: toPayload(request),
          label: request.description,
        })
      }
      return api.put<Transaction>(`/transactions/${id}`, request)
    },
    onSuccess: () => invalidateFinancialData(queryClient),
  })
}

export function useDeleteTransaction() {
  const queryClient = useQueryClient()
  const outbox = useOfflineOutbox()
  return useMutation({
    mutationFn: async (transaction: Transaction): Promise<void | QueuedMutation> => {
      if (outbox.enabled) {
        // A row still waiting in the queue is addressed by the identity it was
        // created with, never by its placeholder id.
        const local = outbox.localResourceId(transaction.id)
        return outbox.enqueue({
          resourceType: 'TRANSACTION',
          operation: 'DELETE',
          clientResourceId: local ?? String(transaction.id),
          ...(local ? {} : { serverId: transaction.id }),
          baseVersion: local ? null : (transaction.version ?? 0),
          payload: {},
          label: transaction.description,
        })
      }
      return api.delete(`/transactions/${transaction.id}`)
    },
    onSuccess: () => invalidateFinancialData(queryClient),
  })
}
