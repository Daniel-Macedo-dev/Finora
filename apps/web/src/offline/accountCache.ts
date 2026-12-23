import type { Query, QueryClient } from '@tanstack/react-query'
import { AUTH_ME_KEY } from '../features/auth/api'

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
