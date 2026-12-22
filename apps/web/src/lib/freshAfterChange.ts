import type { Query, QueryClient } from '@tanstack/react-query'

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

  // A save may also write its answer straight into the cache.
  cache.subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'success' && event.action.manual) {
      watch(event.query)
    }
  })
}
