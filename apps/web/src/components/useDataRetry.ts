import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient, type Query, type QueryClient, type QueryFunction } from '@tanstack/react-query'
import { AUTH_ME_KEY } from '../features/auth/api'

/** How long the screen waits: the API client itself never gives up on a request. */
const ANSWER_LIMIT_MS = 8_000

const isSession = (query: Query) => query.queryKey[0] === AUTH_ME_KEY[0]

/** The number of the last question asked about each entry. */
const lastQuestion = new WeakMap<Query, number>()

/**
 * Asks for one entry again without going through it: the request runs outside
 * the cache and only an answer is stored. The rest of the application reads the
 * same entries, so a recovery may improve one and never worsen it, not even
 * while the request runs.
 */
async function askOutside(client: QueryClient, query: Query): Promise<void> {
  const cache = client.getQueryCache()
  // The cache's callbacks are typed for any error; the entry comes typed as `Error`.
  const entry = query as Query<unknown, unknown, unknown>
  const asked = query.state.dataUpdateCount
  const question = (lastQuestion.get(query) ?? 0) + 1
  lastQuestion.set(query, question)
  // False once the entry was asked about again, the cache was cleared (another
  // account) or something newer was stored.
  const wanted = () =>
    lastQuestion.get(query) === question && cache.get(query.queryHash) === query && query.state.dataUpdateCount === asked
  try {
    const data = await (query.options.queryFn as QueryFunction)({
      client,
      queryKey: query.queryKey,
      meta: query.meta,
      signal: new AbortController().signal,
    })
    if (!wanted()) return
    const { isInvalidated } = query.state
    client.setQueryData(query.queryKey, data)
    // The answer may be from before the change that invalidated the entry, and
    // storing it cleared the mark.
    if (isInvalidated) query.invalidate()
    // As after any successful request: `offline/connection` forgets the failed checks.
    cache.config.onSuccess?.(data, entry)
  } catch (error) {
    // A failed session check in the entry would replace the whole shell.
    if (isSession(query) || !wanted()) return
    // Still readable, and marked as old: the page that reads it asks again.
    query.invalidate()
    // The application's policy for a failed request: a 401 ends the session.
    cache.config.onError?.(error as Error, entry)
  }
}

/**
 * Asks the server again for what is in the cache, and says whether anything
 * changed. Nothing is removed. An entry without a `queryFn` (restored from the
 * vault and not read yet) cannot be asked for.
 */
async function askAgain(client: QueryClient): Promise<boolean> {
  const queries: Query[] = client.getQueryCache().findAll({
    predicate: (query) => typeof query.options.queryFn === 'function' && !query.isDisabled() && !query.isStatic(),
  })
  const before = queries.map((query) => query.state.data)
  let limit: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    Promise.all(queries.map((query) => askOutside(client, query))),
    new Promise((resolve) => {
      limit = setTimeout(resolve, ANSWER_LIMIT_MS)
    }),
  ])
  clearTimeout(limit)
  return queries.some((query, index) => query.state.data !== before[index])
}

/** For a focus that went away with the error screen: the page's heading, or its region. */
function focusContent(): void {
  if (document.activeElement !== document.body) return
  const target = document.querySelector<HTMLElement>('main h1') ?? document.querySelector<HTMLElement>('main')
  if (!target) return
  if (!target.hasAttribute('tabindex')) target.tabIndex = -1
  target.focus()
}

/**
 * The way out of a crash caused by the data itself. The bad answer is cached as
 * a success and the content throws before anything can ask for it again, so
 * drawing it once more is not enough.
 *
 * `retry` is the button: ask, then draw. When the screen appears it may also
 * ask by itself, and draws only if something came back different: that is how
 * leaving and coming back recovers. The connection's own retry does the same.
 */
export function useDataRetry(reset: () => void, claimSecondChance: () => boolean) {
  const client = useQueryClient()
  const [retrying, setRetrying] = useState(false)
  const shown = useRef(false)
  const redrawn = useRef(false)
  const pending = useRef<Promise<boolean> | null>(null)
  // A question still on its way is joined, not sent again. Once it is answered
  // or given up on, the next one is a new request.
  const ask = useCallback(() => {
    pending.current ??= askAgain(client).finally(() => {
      pending.current = null
    })
    return pending.current
  }, [client])

  const draw = useCallback(() => {
    // Gone already when the person went elsewhere while it was asking.
    if (!shown.current) return
    redrawn.current = true
    reset()
  }, [reset])

  useEffect(() => {
    shown.current = true
    const askAndDrawIfNew = () => void ask().then((changed) => {
      if (changed) draw()
    })
    if (claimSecondChance()) askAndDrawIfNew()
    // The connection banner's "Tentar novamente" sends this, and so does the
    // browser coming back online: the page behind this screen has nothing
    // mounted to ask for its data.
    window.addEventListener('finora:retry-connection', askAndDrawIfNew)
    return () => {
      window.removeEventListener('finora:retry-connection', askAndDrawIfNew)
      shown.current = false
      // The new content is in the document by now.
      if (redrawn.current) focusContent()
    }
  }, [ask, claimSecondChance, draw])

  const retry = () => {
    if (retrying) return
    setRetrying(true)
    void ask().then(draw)
  }

  return { retry, retrying }
}
