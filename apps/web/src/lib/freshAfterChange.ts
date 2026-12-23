import type { Query, QueryClient } from '@tanstack/react-query'
import { AUTH_ME_KEY } from '../features/auth/api'
import { UnconfirmedSaveError } from './api'

/**
 * Keeps a change from being forgotten when a request made before it answers
 * after it: that success would replace what the change wrote and clear the
 * invalidation. When such an answer is used, the entry is invalidated again, so
 * it is asked once more now if something reads it, or else when something does.
 *
 * The older request is not cancelled: that would reject whoever awaits it, such
 * as the preparation of the offline copy.
 */
export function keepFreshAfterChange(queryClient: QueryClient): void {
  const cache = queryClient.getQueryCache()
  const invalidate = queryClient.invalidateQueries.bind(queryClient)
  const watched = new WeakSet<Promise<unknown>>()

  function watch(query: Query) {
    const older = query.state.fetchStatus === 'idle' ? undefined : query.promise
    if (!older || watched.has(older)) return
    watched.add(older)
    // Rejects when the request fails or is replaced by a newer one; neither
    // leaves an old answer marked as current.
    older.then(
      () => void invalidate({ queryKey: query.queryKey, exact: true }),
      () => undefined,
    )
  }

  queryClient.invalidateQueries = (filters, options) => {
    // Before invalidating, which may start the requests that are not older.
    cache.findAll(filters).forEach(watch)
    return invalidate(filters, options)
  }

  // A save whose answer was lost may have been recorded, so the person has to
  // be able to check: everything read is read again. While the API is still out
  // the reads fail and stay invalidated, and go again once it answers. The
  // session is left alone: a failed check of it would close the screen.
  queryClient.getMutationCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'error') return
    if (!(event.action.error instanceof UnconfirmedSaveError)) return
    void queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] !== AUTH_ME_KEY[0] })
  })

  // A save may also write its answer straight into the cache.
  cache.subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'success' && event.action.manual) {
      watch(event.query)
    }
  })
}
