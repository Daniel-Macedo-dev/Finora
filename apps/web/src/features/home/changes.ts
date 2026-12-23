import type { Query, QueryClient } from '@tanstack/react-query'

const clients = new WeakMap<QueryClient, WeakSet<Query>>()

/**
 * Whether something changed what a query holds since the server last answered it.
 * `isInvalidated` cannot tell: a failed background read sets it too, and a change
 * made after such a failure leaves it as it was, with no event. So the calls that
 * invalidate are followed, from the first time this is asked and for as long as
 * the client lives.
 */
export function followChanges(client: QueryClient): (key: readonly unknown[]) => boolean {
  const cache = client.getQueryCache()
  let changed = clients.get(client)
  if (!changed) {
    const found = new WeakSet<Query>()
    changed = found
    clients.set(client, found)
    // What was invalid before anyone looked may have been changed.
    for (const query of cache.getAll()) if (query.state.isInvalidated) found.add(query)
    const invalidate = client.invalidateQueries.bind(client)
    client.invalidateQueries = (filters, options) => {
      for (const query of cache.findAll(filters)) found.add(query)
      return invalidate(filters, options)
    }
    cache.subscribe((event) => {
      if (event.type !== 'updated') return
      if (event.action.type === 'invalidate') found.add(event.query)
      // A value written by hand is not the server's answer.
      else if (event.action.type === 'success' && !event.action.manual) found.delete(event.query)
    })
  }
  return (key) => {
    const query = cache.find({ queryKey: key, exact: true })
    return !!query && changed.has(query)
  }
}
