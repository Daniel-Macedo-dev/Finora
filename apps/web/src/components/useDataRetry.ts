import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient, type Query, type QueryClient } from '@tanstack/react-query'
import { AUTH_ME_KEY } from '../features/auth/api'
import { useConnection } from '../offline/connection'

/** How long the screen waits: the API client itself never gives up on a request. */
const ANSWER_LIMIT_MS = 8_000

const isSession = (query: Query) => query.queryKey[0] === AUTH_ME_KEY[0]

/**
 * Asks for one entry again. The vault saves only successful entries, so a good
 * copy stays one when the server answers with an error; it remains invalidated,
 * and the page that reads it asks again. A failed session check keeps its error:
 * `offline/connection` decides what that means.
 */
async function refetchKeepingCopy(client: QueryClient, query: Query): Promise<void> {
  const hadCopy = query.state.status === 'success' && !isSession(query)
  await client.refetchQueries({ predicate: (candidate) => candidate === query })
  if (hadCopy && query.state.status === 'error' && query.state.data !== undefined) {
    query.setState({ status: 'success', error: null })
  }
}

/**
 * Asks the server again for what is in the cache, and says whether anything
 * changed. Nothing is removed. An entry without a `queryFn` (restored from the
 * vault and not read yet) cannot be asked for, and trying would mark it as
 * failed.
 */
async function askAgain(client: QueryClient, includeSession: boolean): Promise<boolean> {
  const queries: Query[] = client.getQueryCache().findAll({
    predicate: (query) => typeof query.options.queryFn === 'function' && (includeSession || !isSession(query)),
  })
  const before = queries.map((query) => query.state.data)
  let limit: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    Promise.all(queries.map((query) => refetchKeepingCopy(client, query))),
    new Promise((resolve) => {
      limit = setTimeout(resolve, ANSWER_LIMIT_MS)
    }),
  ])
  clearTimeout(limit)
  return queries.some((query, index) => query.state.data !== before[index])
}

/**
 * The way out of a crash caused by the data itself. The bad answer is cached as
 * a success and the content throws before anything can ask for it again, so
 * drawing it once more is not enough.
 *
 * `retry` is the button: ask, then draw. When the screen appears it may also
 * ask by itself, and draws only if something came back different: that is how
 * leaving and coming back recovers.
 */
export function useDataRetry(reset: () => void, claimSecondChance: () => boolean) {
  const client = useQueryClient()
  // A session check that fails replaces the whole shell with a connection error.
  const includeSession = useConnection().state === 'ONLINE'
  const [retrying, setRetrying] = useState(false)
  const shown = useRef(false)
  const pending = useRef<Promise<boolean> | null>(null)
  // A question still on its way is joined, not cancelled and sent again. Once it
  // is answered or given up on, the next one restarts whatever is stuck.
  const ask = useCallback(() => {
    pending.current ??= askAgain(client, includeSession).finally(() => {
      pending.current = null
    })
    return pending.current
  }, [client, includeSession])

  useEffect(() => {
    shown.current = true
    if (claimSecondChance()) {
      void ask().then((changed) => {
        if (changed && shown.current) reset()
      })
    }
    return () => {
      shown.current = false
    }
  }, [ask, claimSecondChance, reset])

  const retry = () => {
    setRetrying(true)
    void ask().then(() => {
      // Gone already when the person went elsewhere while it was asking.
      if (shown.current) reset()
    })
  }

  return { retry, retrying }
}
