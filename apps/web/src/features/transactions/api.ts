import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, queryString, type PageResponse } from '../../lib/api'
import { invalidateFinancialData } from '../../lib/financialData'
import { isCurrencyCode } from '../../lib/money'
import { useGuardedMutation } from '../../lib/singleFlight'
import { LEGACY_BASE_CURRENCY, type OutboxEntry } from '../../offline/outbox/types'
import {
  assertServerIds,
  useOfflineOutbox,
  useSentId,
  type QueuedMutation,
} from '../../offline/outbox/useOutbox'
import { useOptionalVault } from '../../offline/VaultProvider'
import { useAccounts } from '../shared/api'
import type { Account } from '../shared/types'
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

/** The queued form of a request: plain JSON, exactly what the endpoint expects. */
function toPayload(request: TransactionRequest): Record<string, unknown> {
  return {
    type: request.type,
    amount: request.amount,
    description: request.description,
    date: request.date,
    categoryId: request.categoryId,
    ...(request.accountId != null ? { accountId: request.accountId } : {}),
    ...(request.currency ? { currency: request.currency } : {}),
    ...(request.paymentMethod ? { paymentMethod: request.paymentMethod } : {}),
    ...(request.notes ? { notes: request.notes } : {}),
  }
}

/**
 * The edit of a create still in the queue replaces its payload, and the form
 * never sends a currency on edit: it is carried over from what named it, the
 * queued payload or its account. An entry that named neither keeps following
 * the base currency, so nothing is made up for it.
 */
function keepQueuedCurrency(
  request: TransactionRequest,
  create: OutboxEntry,
  accounts: readonly Account[],
): TransactionRequest {
  const currencyOf = (accountId: unknown) =>
    accounts.find((account) => account.id === accountId)?.currency
  const { currency, accountId } = create.payload
  const named = isCurrencyCode(currency) ? currency : currencyOf(accountId)
  if (request.accountId == null) return named ? { ...request, currency: named } : request
  // With an account the currency is the account's, so only the same one fits.
  // An entry that named neither was typed in the base recorded on it: that is
  // enough to check the account, never to write a currency into the payload.
  const typedIn =
    named ?? (accountId == null ? (create.baseCurrency ?? LEGACY_BASE_CURRENCY) : undefined)
  const target = currencyOf(request.accountId)
  assertAccountCurrency(typedIn, target)
  return request
}

/** The server's refusal, said before the change enters the queue. */
function assertAccountCurrency(currency: string | undefined, target: string | undefined) {
  if (!currency || !target || currency === target) return
  const detail = `Este lançamento é em ${currency} e não pode ser movido para uma conta em ${target}.`
  throw new ApiError(422, 'Moeda diferente', detail, 'ACCOUNT_CURRENCY_MISMATCH')
}

export function useCreateTransaction() {
  const queryClient = useQueryClient()
  const outbox = useOfflineOutbox()
  return useGuardedMutation({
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
  /** The record's own currency, which the server never changes. */
  currency?: string
}

export function useUpdateTransaction() {
  const queryClient = useQueryClient()
  const outbox = useOfflineOutbox()
  const vault = useOptionalVault()
  const accounts = useAccounts()
  const sentId = useSentId()
  return useGuardedMutation({
    mutationFn: async ({
      id,
      request,
      version,
      clientResourceId,
      currency,
    }: UpdateTransactionInput): Promise<Transaction | QueuedMutation> => {
      if (outbox.enabled) {
        const local = clientResourceId ?? outbox.localResourceId(id)
        const create = vault?.entries.find(
          (entry) => entry.operation === 'CREATE' && entry.clientResourceId === local,
        )
        if (!create && request.accountId != null) {
          const target = accounts.data?.find((account) => account.id === request.accountId)
          assertAccountCurrency(currency, target?.currency)
        }
        const queued = create
          ? keepQueuedCurrency(request, create, accounts.data ?? [])
          : request
        return outbox.enqueue({
          resourceType: 'TRANSACTION',
          operation: 'UPDATE',
          clientResourceId: local ?? String(id),
          ...(local ? {} : { serverId: id }),
          baseVersion: local ? null : (version ?? 0),
          payload: toPayload(queued),
          label: request.description,
        })
      }
      const transaction = sentId('TRANSACTION', id)
      assertServerIds(transaction)
      return api.put<Transaction>(`/transactions/${transaction}`, request)
    },
    onSuccess: () => invalidateFinancialData(queryClient),
  })
}

export function useDeleteTransaction() {
  const queryClient = useQueryClient()
  const outbox = useOfflineOutbox()
  const sentId = useSentId()
  return useGuardedMutation({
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
      const id = sentId('TRANSACTION', transaction.id)
      assertServerIds(id)
      return api.delete(`/transactions/${id}`)
    },
    onSuccess: () => invalidateFinancialData(queryClient),
  })
}
