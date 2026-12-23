import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  MutationCache,
  onlineManager,
  QueryCache,
  QueryClient,
  type DefaultOptions,
  type Query,
} from '@tanstack/react-query'
import { AUTH_ME_KEY } from '../features/auth/api'
import type { AuthUser } from '../features/auth/types'
import { ApiError, NetworkError, probeApi } from '../lib/api'
import { dropAccountData } from './accountCache'
import { advanceSession, isOfflineUnlocked } from './session'

export type ConnectionState = 'ONLINE' | 'OFFLINE' | 'RECONNECTING'

type Listener = (reachable: boolean) => void
const listeners = new Set<Listener>()

export function reportApiReachability(reachable: boolean): void {
  listeners.forEach((listener) => listener(reachable))
}

// What decides is whether the API answers, not whether the computer has a
// network: in the desktop app the API is on localhost. TanStack Query therefore
// stops listening to the browser's events; ConnectionProvider alone tells it.
onlineManager.setEventListener(() => undefined)

// The pause before asking again while the API is not answering.
const PROBE_PAUSE_MS = 3_000

// True from the browser's `offline` event to its `online` one.
let networkDropped = false
// Session checks that failed, and stay failed until one succeeds.
const failedSessionChecks = new WeakSet<Query<unknown, unknown, unknown>>()

/**
 * Data already on screen stays there when a refresh cannot reach the API; the
 * connection banner says why. A query with nothing to show keeps its error, and
 * so does `null`, which is /auth/me saying "signed out" rather than data.
 *
 * RequireAuth reads a successful /auth/me as a live session and turns a copy
 * unlocked offline back to online. So a failed session check is never shown as a
 * good one, unless the session was good when the network dropped and no copy is
 * unlocked offline.
 */
function keepDataOnNetworkError(error: Error, query: Query<unknown, unknown, unknown>): void {
  const unreachable = error instanceof NetworkError
  const isSession = query.queryKey[0] === AUTH_ME_KEY[0]
  if (isSession && !(unreachable && networkDropped && !isOfflineUnlocked())) {
    failedSessionChecks.add(query)
  }
  if (unreachable && query.state.data != null && !failedSessionChecks.has(query)) {
    query.setState({ status: 'success', error: null })
  }
}

/**
 * A 401 on a mutation ends the session, as on a query, except where it refuses
 * the credentials sent (`meta.refusesCredentials`). It only ends the session
 * that sent the request: by the time of the answer this tab may show another
 * account, or the same one signed in again, which emptied this cache.
 */
function sessionEndingMutations(client: () => QueryClient): MutationCache {
  const askedBy = new WeakMap<object, number>()
  const signedIn = () => client().getQueryData<AuthUser | null>(AUTH_ME_KEY)?.id
  return new MutationCache({
    onMutate: (_variables, mutation) => {
      const account = signedIn()
      if (account !== undefined) askedBy.set(mutation, account)
    },
    onError: (error, _variables, _context, mutation) => {
      if (!(error instanceof ApiError && error.isUnauthenticated)) return
      if (mutation.meta?.refusesCredentials) return
      const account = askedBy.get(mutation)
      if (account === undefined || signedIn() !== account) return
      if (!client().getMutationCache().getAll().some((kept) => kept === mutation)) return
      client().setQueryData(AUTH_ME_KEY, null)
    },
  })
}

/**
 * For a request a screen sends itself: it goes through the mutation cache, so a
 * 401 ends the session by the rule above. The answer, which may be a whole
 * exported file, is not kept there.
 */
export async function sendAsMutation<T>(client: QueryClient, request: () => Promise<T>): Promise<T> {
  const cache = client.getMutationCache()
  const mutation = cache.build<T, Error, void, unknown>(client, {
    mutationFn: request,
    // As a plain request: sent or failed, never paused.
    networkMode: 'always',
  })
  try {
    return await mutation.execute()
  } finally {
    cache.remove(mutation)
  }
}

/**
 * The one place a change of session is noticed: the account known to this tab
 * becoming nobody or another one, or somebody signing in where nobody was. The
 * first answer, a failed read and a cleared cache are not changes.
 *
 * What another account had cached is dropped here too, whoever learned of it.
 */
function followSession(client: QueryClient): void {
  let known: number | null | undefined
  let lastSignedIn: number | undefined
  client.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return
    if (event.query.queryKey[0] !== AUTH_ME_KEY[0]) return
    const answer = event.query.state.data as AuthUser | null | undefined
    if (answer === undefined) return
    const account = answer?.id ?? null
    if (account === known) return
    if (known !== undefined) advanceSession()
    known = account
    if (account === null) return
    if (lastSignedIn !== undefined && lastSignedIn !== account) dropAccountData(client)
    lastSignedIn = account
  })
}

/** The application's query client, with the network policy that goes with the provider below. */
export function createQueryClient(options: {
  queries?: DefaultOptions['queries']
  onQueryError?: (error: Error) => void
} = {}): QueryClient {
  const client: QueryClient = new QueryClient({
    mutationCache: sessionEndingMutations(() => client),
    queryCache: new QueryCache({
      onSuccess: (_data, query) => {
        failedSessionChecks.delete(query)
      },
      onError: (error, query) => {
        keepDataOnNetworkError(error, query)
        options.onQueryError?.(error)
      },
    }),
    defaultOptions: {
      queries: {
        ...options.queries,
        // Always attempt: a paused query loads for ever.
        networkMode: 'always',
        // 'always' would turn this off.
        refetchOnReconnect: true,
      },
      // A paused write looks like a save in progress and is sent later on its own.
      mutations: { networkMode: 'always' },
    },
  })
  // Subscribed first, so every other reader of the session sees it counted.
  followSession(client)
  return client
}

interface ConnectionContextValue {
  state: ConnectionState
  lastOnlineAt: string | null
  retry(): void
}

const ConnectionContext = createContext<ConnectionContextValue | null>(null)

export function ConnectionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ConnectionState>('ONLINE')
  const [lastOnlineAt, setLastOnlineAt] = useState<string | null>(null)
  const current = useRef<ConnectionState>('ONLINE')
  // Bumped by every newer piece of news, so that a late probe answer is dropped.
  const news = useRef(0)
  // Only the latest question of `ask` counts.
  const latestQuestion = useRef(0)

  const move = useCallback((next: ConnectionState) => {
    current.current = next
    setState(next)
    onlineManager.setOnline(next === 'ONLINE')
  }, [])

  const report = useCallback((reachable: boolean) => {
    news.current += 1
    if (reachable) {
      setLastOnlineAt(new Date().toISOString())
      move('ONLINE')
    } else {
      // The API not answering decided; the browser's flag only picks the wording.
      move(current.current === 'OFFLINE' || !navigator.onLine ? 'OFFLINE' : 'RECONNECTING')
    }
  }, [move])

  /** Asks the API, again if news arrives that the silence may be newer than. */
  const ask = useCallback((onSilence: () => void) => {
    const send = () => {
      const question = ++latestQuestion.current
      const asked = ++news.current
      void probeApi().then((answers) => {
        if (question !== latestQuestion.current) return
        if (asked !== news.current) {
          // The news may answer a request sent before this question, and while
          // online nothing else would ask again.
          if (!answers && current.current === 'ONLINE') send()
          return
        }
        if (answers) report(true)
        else onSilence()
      })
    }
    send()
  }, [report])

  /** The browser says the network is gone: a reason to ask, not an answer. */
  const onNetworkLost = useCallback(() => ask(() => move('OFFLINE')), [ask, move])

  const retry = useCallback(() => {
    if (current.current !== 'ONLINE') move('RECONNECTING')
    window.dispatchEvent(new Event('finora:retry-connection'))
    ask(() => report(false))
  }, [ask, move, report])

  useEffect(() => {
    const onOffline = () => {
      networkDropped = true
      onNetworkLost()
    }
    const onOnline = () => {
      networkDropped = false
      retry()
    }
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    listeners.add(report)
    if (!navigator.onLine) onNetworkLost()
    return () => {
      latestQuestion.current += 1
      networkDropped = false
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
      listeners.delete(report)
    }
  }, [onNetworkLost, report, retry])

  // While the API is not answering, nothing else may ask it for a long while,
  // and a dialog may cover the button. So it is asked here, one question at a
  // time. Silence changes nothing; an answer does what the button does.
  const down = state !== 'ONLINE'
  useEffect(() => {
    if (!down) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const askLater = () => {
      timer = setTimeout(() => {
        // Not counted as news, so the button's own question still counts.
        const asked = news.current
        void probeApi().then((answers) => {
          if (stopped) return
          if (answers && asked === news.current) {
            window.dispatchEvent(new Event('finora:retry-connection'))
            report(true)
          }
          // Also after an answer: a failure may arrive before this stops.
          askLater()
        })
      }, PROBE_PAUSE_MS)
    }
    askLater()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [down, report])

  useEffect(() => () => onlineManager.setOnline(true), [])

  const value = useMemo(() => ({ state, lastOnlineAt, retry }), [lastOnlineAt, retry, state])
  return <ConnectionContext.Provider value={value}>{children}</ConnectionContext.Provider>
}

export function useConnection(): ConnectionContextValue {
  const value = useContext(ConnectionContext)
  if (!value) throw new Error('useConnection must be used within ConnectionProvider')
  return value
}
