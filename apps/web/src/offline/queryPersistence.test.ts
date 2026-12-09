import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  hydrateAllowedQueries,
  isAllowedOfflineKey,
  readCurrentSettings,
  refreshSettingsInBackground,
  serializeAllowedQueries,
} from './queryPersistence'

function serve(baseCurrency: string) {
  const fetchMock = vi.fn(
    async () =>
      new Response(JSON.stringify({ baseCurrency }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  )
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function failing() {
  const fetchMock = vi.fn(async () => {
    throw new TypeError('Failed to fetch')
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('current settings for the base currency', () => {
  it('asks the server when online even though a cached copy exists', async () => {
    const fetchMock = serve('USD')
    const client = new QueryClient()
    client.setQueryData(['settings'], { baseCurrency: 'BRL' })

    await expect(readCurrentSettings(client, true)).resolves.toEqual({ baseCurrency: 'USD' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(client.getQueryData(['settings'])).toEqual({ baseCurrency: 'USD' })
  })

  it('reads the cache without any request when offline', async () => {
    const fetchMock = serve('USD')
    const client = new QueryClient()
    client.setQueryData(['settings'], { baseCurrency: 'BRL' })

    await expect(readCurrentSettings(client, false)).resolves.toEqual({ baseCurrency: 'BRL' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('falls back to the cache when the online fetch fails, and to nothing without one', async () => {
    failing()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['settings'], { baseCurrency: 'BRL' })
    await expect(readCurrentSettings(client, true)).resolves.toEqual({ baseCurrency: 'BRL' })

    client.removeQueries({ queryKey: ['settings'] })
    await expect(readCurrentSettings(client, true)).resolves.toBeUndefined()
  })
})

describe('refreshing settings in the background', () => {
  it('replaces an unobserved entry with the server value', async () => {
    serve('USD')
    const client = new QueryClient()
    client.setQueryData(['settings'], { baseCurrency: 'BRL' })

    refreshSettingsInBackground(client)
    expect(client.getQueryData(['settings'])).toBeUndefined()
    await vi.waitFor(() =>
      expect(client.getQueryData(['settings'])).toEqual({ baseCurrency: 'USD' }),
    )
  })

  it('never throws when the refresh fails', async () => {
    failing()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(['settings'], { baseCurrency: 'BRL' })

    expect(() => refreshSettingsInBackground(client)).not.toThrow()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(client.getQueryData(['settings'])).toBeUndefined()
  })

  it('leaves an observed entry in place', () => {
    serve('USD')
    const client = new QueryClient()
    client.setQueryData(['settings'], { baseCurrency: 'BRL' })
    const observer = new QueryObserver(client, {
      queryKey: ['settings'],
      queryFn: async () => ({ baseCurrency: 'BRL' }),
      staleTime: Infinity,
    })
    const unsubscribe = observer.subscribe(() => {})
    const before = client.getQueryCache().find({ queryKey: ['settings'] })
    const dataBefore = before?.state.data
    const updatedAtBefore = before?.state.dataUpdatedAt
    expect(dataBefore).toEqual({ baseCurrency: 'BRL' })

    // The entry is active, so removal skips it (the invalidation covers it).
    // `toBeDefined` alone would also pass for a removed-and-rebuilt entry, so
    // the entry's identity, data and timestamp are all held to what they were.
    refreshSettingsInBackground(client)
    const after = client.getQueryCache().find({ queryKey: ['settings'] })
    expect(after).toBe(before)
    expect(after?.state.data).toBe(dataBefore)
    expect(after?.state.dataUpdatedAt).toBe(updatedAtBefore)
    unsubscribe()
  })
})

describe('bounded offline query persistence', () => {
  it('allowlists bounded read keys and rejects sensitive or unbounded keys', () => {
    expect(isAllowedOfflineKey(['dashboard', '2026-07'])).toBe(true)
    expect(isAllowedOfflineKey(['transactions', { month: '2026-07', page: 0 }])).toBe(true)
    expect(isAllowedOfflineKey(['transactions', { month: '2026-07', page: 2 }])).toBe(false)
    expect(isAllowedOfflineKey(['statement-imports', 'detail', 1])).toBe(false)
    expect(isAllowedOfflineKey(['wishlist', 1, 'price-history'])).toBe(false)
    expect(isAllowedOfflineKey(['auth', 'me'])).toBe(false)
  })

  it('serializes successful allowlisted queries only and never mutation state or errors', () => {
    const client = new QueryClient()
    client.setQueryData(['accounts'], [{ id: 1 }], { updatedAt: 123 })
    client.setQueryData(['statement-imports', 'detail', 1], { raw: 'excluded' })
    const serialized = serializeAllowedQueries(client)
    expect(serialized).toEqual([{ queryKey: ['accounts'], data: [{ id: 1 }], dataUpdatedAt: 123 }])
  })

  it('rejects unknown keys again during hydration and preserves stale timestamps', () => {
    const client = new QueryClient()
    hydrateAllowedQueries(client, [
      { queryKey: ['goals'], data: [{ id: 2 }], dataUpdatedAt: 456 },
      { queryKey: ['future-secret'], data: 'no', dataUpdatedAt: 999 },
    ])
    expect(client.getQueryData(['goals'])).toEqual([{ id: 2 }])
    expect(client.getQueryState(['goals'])?.dataUpdatedAt).toBe(456)
    expect(client.getQueryData(['future-secret'])).toBeUndefined()
  })
})
