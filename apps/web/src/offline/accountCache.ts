import { hashKey, useQueryClient, type Query, type QueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { AUTH_ME_KEY } from '../features/auth/api'
import { sessionCount, watchSessions } from './session'
import type { VaultPayload } from './vaultCrypto'

/**
 * `keepPreviousData` for one account: the rows of an earlier filter or page stay
 * on screen only while the cache still holds them, which `dropAccountData` ends.
 */
export function useKeepPreviousData() {
  const client = useQueryClient()
  // TanStack goes on showing a placeholder it already has until the screen is
  // drawn again with another function, so a change of session draws it again.
  useSyncExternalStore(watchSessions, sessionCount)
  // A new function on each draw, on purpose.
  return <T>(previous: T | undefined, query: { queryHash: string } | undefined): T | undefined =>
    query && client.getQueryCache().get(query.queryHash) === query ? previous : undefined
}

/**
 * Takes out of the cache what a copy being locked put there, leaving the screens
 * standing. An answer read from the API after the copy's stays.
 *
 * A query a screen is reading is asked again where it is, also a disabled one:
 * removing or resetting it would put the screen back into loading.
 */
export function dropCopyData(client: QueryClient, copy: VaultPayload['queries']): void {
  const copied = new Map(copy.map((entry) => [hashKey(entry.queryKey), entry.dataUpdatedAt]))
  const fromCopy = (query: Query) => {
    const readAt = copied.get(query.queryHash)
    return readAt !== undefined
      && query.state.data !== undefined
      && query.state.dataUpdatedAt <= readAt
  }
  client.removeQueries({ predicate: (query) => fromCopy(query) && query.getObserversCount() === 0 })
  // Invalidating does not ask for a disabled query.
  for (const query of client.getQueryCache().findAll({ predicate: fromCopy })) {
    if (query.isDisabled()) void query.fetch().catch(() => {})
  }
  // A request already on its way brings an answer from the API too.
  void client.invalidateQueries({ predicate: fromCopy }, { cancelRefetch: false })
}

/**
 * Drops what another account had cached. The session answer stays.
 *
 * A query a screen is reading is emptied and, if enabled, asked again. Removing
 * it would tell the screen nothing, and it would go on showing the old answer.
 */
export function dropAccountData(client: QueryClient): void {
  const cached = (query: Query) => query.queryKey[0] !== AUTH_ME_KEY[0]
  client.removeQueries({ predicate: (query) => cached(query) && query.getObserversCount() === 0 })
  void client.resetQueries({ predicate: (query) => cached(query) && query.getObserversCount() > 0 })
  client.getMutationCache().clear()
}
