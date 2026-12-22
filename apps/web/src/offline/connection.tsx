import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { onlineManager, QueryCache, QueryClient, type DefaultOptions, type Query } from '@tanstack/react-query'
import { AUTH_ME_KEY } from '../features/auth/api'
import { NetworkError, probeApi } from '../lib/api'
import { isOfflineUnlocked } from './session'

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

/** The application's query client, with the network policy that goes with the provider below. */
export function createQueryClient(options: {
  queries?: DefaultOptions['queries']
  onQueryError?: (error: Error) => void
} = {}): QueryClient {
  return new QueryClient({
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

  /** Asks the API once. */
  const ask = useCallback((onSilence: () => void) => {
    const asked = ++news.current
    void probeApi().then((answers) => {
      if (asked !== news.current) return
      if (answers) report(true)
      else onSilence()
    })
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
      news.current += 1
      networkDropped = false
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
      listeners.delete(report)
    }
  }, [onNetworkLost, report, retry])

  useEffect(() => () => onlineManager.setOnline(true), [])

  const value = useMemo(() => ({ state, lastOnlineAt, retry }), [lastOnlineAt, retry, state])
  return <ConnectionContext.Provider value={value}>{children}</ConnectionContext.Provider>
}

export function useConnection(): ConnectionContextValue {
  const value = useContext(ConnectionContext)
  if (!value) throw new Error('useConnection must be used within ConnectionProvider')
  return value
}
