import 'fake-indexeddb/auto'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VaultProvider, useVault } from './VaultProvider'
import { deleteVault } from './vaultStorage'
import { resetCoordination } from './outbox/coordination'
import { useOfflineOutbox } from './outbox/useOutbox'

const password = 'senha-local-segura'
const user = {
  id: 7,
  displayName: 'Dona',
  username: 'dona.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}

/**
 * The vault stays unlocked for 15 minutes, but a cached query with no observer
 * is collected after 5. The outbox reads the observed base currency from that
 * cache, so a page that never subscribes to settings (budgets, goals,
 * wishlist) must not make the base disappear from what gets queued.
 */
function harness(send: (envelopes: unknown[]) => Promise<unknown[]> = async () => []) {
  const api = {
    vault: null as ReturnType<typeof useVault> | null,
    outbox: null as ReturnType<typeof useOfflineOutbox> | null,
    client: null as unknown as QueryClient,
  }
  function Probe() {
    api.vault = useVault()
    api.outbox = useOfflineOutbox()
    return null
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  api.client = client
  render(
    <QueryClientProvider client={client}>
      <VaultProvider send={send as never}>
        <Probe />
      </VaultProvider>
    </QueryClientProvider>,
  )
  return api
}

/** The base the stubbed server currently reports; tests move it between calls. */
let serverBase = 'USD'
let settingsRequests = 0

function stubServer() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      if (String(input).endsWith('/auth/me')) return new Response(JSON.stringify(user))
      const isSettings = String(input).includes('/settings')
      if (isSettings) settingsRequests += 1
      const body = isSettings ? { baseCurrency: serverBase } : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  serverBase = 'USD'
  settingsRequests = 0
  stubServer()
})

const updateRequest = {
  resourceType: 'TRANSACTION',
  operation: 'UPDATE',
  clientResourceId: '11',
  serverId: 11,
  baseVersion: 0,
  payload: { amount: 25 },
  label: 'Mercado',
} as const

/** A root create follows the base, so saving it is the one place the base is re-read. */
const createRequest = {
  resourceType: 'TRANSACTION',
  operation: 'CREATE',
  clientResourceId: 'tx-1',
  baseVersion: null,
  payload: { amount: 25 },
  label: 'Mercado',
} as const

async function enabled(api: ReturnType<typeof harness>) {
  await waitFor(() => expect(api.vault?.state).toBe('ABSENT'))
  await act(async () => {
    await api.vault!.enable(user, password)
  })
  await waitFor(() => expect(api.vault?.state).toBe('UNLOCKED_ONLINE'))
}

afterEach(() => {
  onlineManager.setOnline(true)
  vi.useRealTimers()
})

describe('base currency while the vault is unlocked offline', () => {
  it('still stamps the hydrated base after the unobserved settings outlive the default gcTime', async () => {
    const api = harness()
    await waitFor(() => expect(api.vault?.state).toBe('ABSENT'))
    await act(async () => {
      await api.vault!.enable(user, password)
    })
    await waitFor(() => expect(api.vault?.state).toBe('UNLOCKED_ONLINE'))
    act(() => api.vault!.lock())
    expect(api.vault!.state).toBe('LOCKED')

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => {
      await api.vault!.unlock(password, false)
    })
    expect(api.vault!.state).toBe('UNLOCKED_OFFLINE')

    // Six minutes with nothing observing settings: past the 5 min default gcTime.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6 * 60 * 1000)
    })

    await act(async () => {
      await api.outbox!.enqueue({
        resourceType: 'TRANSACTION',
        operation: 'CREATE',
        clientResourceId: 'resource-1',
        baseVersion: null,
        payload: { amount: 10 },
        label: 'Mercado',
      })
    })

    expect(api.vault!.entries).toHaveLength(1)
    expect(api.vault!.entries[0].baseCurrency).toBe('USD')

    // Only settings are exempt from collection: any other unobserved allowed
    // query is still dropped after the default gcTime.
    expect(api.client.getQueryData(['goals'])).toBeUndefined()
    expect(api.client.getQueryData(['settings'])).toEqual({ baseCurrency: 'USD' })

    // And locking still clears settings with everything else.
    act(() => api.vault!.lock())
    expect(api.client.getQueryData(['settings'])).toBeUndefined()
  })

  it('keeps settings that were already cached and unobserved before the unlock', async () => {
    const api = harness()
    await waitFor(() => expect(api.vault?.state).toBe('ABSENT'))
    await act(async () => {
      await api.vault!.enable(user, password)
    })
    await waitFor(() => expect(api.vault?.state).toBe('UNLOCKED_ONLINE'))
    act(() => api.vault!.lock())

    // Settings seen online with the vault locked, then left with no observer:
    // built with the client's own 5 min gcTime and its timer already armed.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    api.client.setQueryData(['settings'], { baseCurrency: 'USD' })

    await act(async () => {
      await api.vault!.unlock(password, false)
    })
    expect(api.vault!.state).toBe('UNLOCKED_OFFLINE')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6 * 60 * 1000)
    })

    await act(async () => {
      await api.outbox!.enqueue({
        resourceType: 'TRANSACTION',
        operation: 'CREATE',
        clientResourceId: 'resource-1',
        baseVersion: null,
        payload: { amount: 10 },
        label: 'Mercado',
      })
    })

    expect(api.vault!.entries).toHaveLength(1)
    expect(api.vault!.entries[0].baseCurrency).toBe('USD')
  })
})

describe('edit and retry stamps the currency the form was drawn in', () => {
  it('after going back online, refuses the offline snapshot base and then stamps the server one', async () => {
    serverBase = 'BRL'
    const api = harness()
    await enabled(api)
    act(() => api.vault!.lock())
    await act(async () => {
      await api.vault!.unlock(password, false)
    })
    expect(api.vault!.state).toBe('UNLOCKED_OFFLINE')
    expect(api.client.getQueryData(['settings'])).toEqual({ baseCurrency: 'BRL' })
    await act(async () => {
      await api.vault!.queue(createRequest)
    })

    // The server moved on while the app was offline; no page observes settings.
    serverBase = 'USD'
    act(() => {
      api.vault!.reconcileOnline(user)
    })
    expect(api.vault!.state).toBe('UNLOCKED_ONLINE')

    // The form was drawn from the offline snapshot (BRL): the one fresh read
    // finds the server's USD, so nothing is saved.
    const [entry] = api.vault!.entries
    await act(async () => {
      await expect(
        api.vault!.reviseAndRetry(entry.clientMutationId, { amount: 31 }, { expectedCurrency: 'BRL' }),
      ).rejects.toMatchObject({ name: 'BaseCurrencyChangedError', baseCurrency: 'USD' })
    })
    expect(api.vault!.entries[0]).toEqual(entry)
    // The pinned snapshot entry was replaced, not left stale for the next reader.
    await waitFor(() => expect(api.client.getQueryData(['settings'])).toEqual({ baseCurrency: 'USD' }))

    // Reviewed in the new base, the same entry saves.
    await act(async () => {
      await api.vault!.reviseAndRetry(entry.clientMutationId, { amount: 31 }, { expectedCurrency: 'USD' })
    })
    expect(api.vault!.entries[0].baseCurrency).toBe('USD')
  })

  it('refreshes the cached base when reconciling online, even before anyone edits', async () => {
    serverBase = 'BRL'
    const api = harness()
    await enabled(api)
    act(() => api.vault!.lock())
    await act(async () => {
      await api.vault!.unlock(password, false)
    })
    serverBase = 'USD'
    act(() => {
      api.vault!.reconcileOnline(user)
    })
    await waitFor(() =>
      expect(api.client.getQueryData(['settings'])).toEqual({ baseCurrency: 'USD' }),
    )
  })

  it('after a replay reports BASE_CURRENCY_CHANGED, refreshes the base and stamps it', async () => {
    serverBase = 'BRL'
    const send = vi.fn(async (envelopes: { clientMutationId: string }[]) =>
      envelopes.map((envelope) => ({
        clientMutationId: envelope.clientMutationId,
        resourceType: 'TRANSACTION',
        operation: 'UPDATE',
        status: 'CONFLICT',
        clientResourceId: null,
        resourceId: null,
        version: null,
        result: null,
        conflict: {
          conflictType: 'BASE_CURRENCY_CHANGED',
          localBaseVersion: null,
          serverVersion: null,
          serverSnapshot: null,
          resolutionOptions: ['EDIT_AND_RETRY', 'DISCARD_LOCAL'],
          detail: 'A moeda base mudou de BRL para USD.',
        },
        error: null,
      })),
    )
    const api = harness(send as never)
    await enabled(api)
    await act(async () => {
      await api.vault!.queue(updateRequest)
    })
    expect(api.client.getQueryData(['settings'])).toEqual({ baseCurrency: 'BRL' })

    serverBase = 'USD'
    await act(async () => {
      await api.vault!.replay()
    })
    expect(api.vault!.entries[0].conflict?.conflictType).toBe('BASE_CURRENCY_CHANGED')
    // The conflict proves the cached base is stale: it is refreshed unprompted.
    await waitFor(() =>
      expect(api.client.getQueryData(['settings'])).toEqual({ baseCurrency: 'USD' }),
    )

    await act(async () => {
      await api.vault!.reviseAndRetry(
        api.vault!.entries[0].clientMutationId,
        { amount: 31 },
        { expectedCurrency: 'USD' },
      )
    })
    expect(api.vault!.entries[0].baseCurrency).toBe('USD')
  })

  it('does not refresh settings after a replay that raised no base currency conflict', async () => {
    const api = harness()
    await enabled(api)
    await act(async () => {
      await api.vault!.queue(updateRequest)
    })
    const before = settingsRequests
    await act(async () => {
      await api.vault!.replay()
    })
    expect(settingsRequests).toBe(before)
  })

  it('keeps the cached base when offline, without asking the server', async () => {
    serverBase = 'BRL'
    const api = harness()
    await enabled(api)
    await act(async () => {
      await api.vault!.queue(createRequest)
    })
    act(() => api.vault!.lock())
    await act(async () => {
      await api.vault!.unlock(password, false)
    })
    expect(api.vault!.state).toBe('UNLOCKED_OFFLINE')

    serverBase = 'USD'
    const before = settingsRequests
    const [entry] = api.vault!.entries
    await act(async () => {
      await api.vault!.reviseAndRetry(entry.clientMutationId, { amount: 31 }, { expectedCurrency: 'BRL' })
    })
    expect(api.vault!.entries[0].baseCurrency).toBe('BRL')
    expect(settingsRequests).toBe(before)
  })

  it('offline, refuses a form drawn in a currency the cache no longer holds', async () => {
    serverBase = 'BRL'
    const api = harness()
    await enabled(api)
    await act(async () => {
      await api.vault!.queue(createRequest)
    })
    act(() => api.vault!.lock())
    await act(async () => {
      await api.vault!.unlock(password, false)
    })
    api.client.setQueryData(['settings'], { baseCurrency: 'JPY' })

    const before = settingsRequests
    const [entry] = api.vault!.entries
    await act(async () => {
      await expect(
        api.vault!.reviseAndRetry(entry.clientMutationId, { amount: 31 }, { expectedCurrency: 'BRL' }),
      ).rejects.toMatchObject({ name: 'BaseCurrencyChangedError', baseCurrency: 'JPY' })
    })
    expect(api.vault!.entries[0]).toEqual(entry)
    expect(settingsRequests).toBe(before)
  })

  it('falls back to the cached base when the online fetch fails', async () => {
    const api = harness()
    await enabled(api)
    await act(async () => {
      await api.vault!.queue(createRequest)
    })
    expect(api.client.getQueryData(['settings'])).toEqual({ baseCurrency: 'USD' })

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    const [entry] = api.vault!.entries
    await act(async () => {
      await api.vault!.reviseAndRetry(entry.clientMutationId, { amount: 31 }, { expectedCurrency: 'USD' })
    })
    expect(api.vault!.entries[0].baseCurrency).toBe('USD')
  })

  it('does not hang when the browser is offline while the vault is still online', async () => {
    const api = harness()
    await enabled(api)
    await act(async () => {
      await api.vault!.queue(createRequest)
    })
    expect(api.client.getQueryData(['settings'])).toEqual({ baseCurrency: 'USD' })
    const [entry] = api.vault!.entries

    onlineManager.setOnline(false)
    try {
      let timer: ReturnType<typeof setTimeout> | undefined
      const bounded = Promise.race([
        api.vault!.reviseAndRetry(entry.clientMutationId, { amount: 31 }, { expectedCurrency: 'USD' }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('reviseAndRetry hung while offline')), 1500)
        }),
      ])
      await act(async () => {
        await bounded.finally(() => clearTimeout(timer))
      })
    } finally {
      onlineManager.setOnline(true)
    }
    expect(api.vault!.entries[0].baseCurrency).toBe('USD')
  })

  it('does not refetch settings for an old base currency conflict on a later replay', async () => {
    let call = 0
    const send = vi.fn(async (envelopes: { clientMutationId: string }[]) => {
      call += 1
      return envelopes.map((envelope) =>
        call === 1
          ? {
              clientMutationId: envelope.clientMutationId,
              resourceType: 'TRANSACTION',
              operation: 'UPDATE',
              status: 'CONFLICT',
              clientResourceId: null,
              resourceId: null,
              version: null,
              result: null,
              conflict: {
                conflictType: 'BASE_CURRENCY_CHANGED',
                localBaseVersion: null,
                serverVersion: null,
                serverSnapshot: null,
                resolutionOptions: ['EDIT_AND_RETRY', 'DISCARD_LOCAL'],
                detail: 'A moeda base mudou.',
              },
              error: null,
            }
          : {
              clientMutationId: envelope.clientMutationId,
              resourceType: 'TRANSACTION',
              operation: 'CREATE',
              status: 'APPLIED',
              clientResourceId: null,
              resourceId: 99,
              version: 0,
              result: { id: 99 },
              conflict: null,
              error: null,
            },
      )
    })
    const api = harness(send as never)
    await enabled(api)
    await act(async () => {
      await api.vault!.queue(updateRequest)
    })
    await act(async () => {
      await api.vault!.replay()
    })
    expect(api.vault!.entries[0].conflict?.conflictType).toBe('BASE_CURRENCY_CHANGED')
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    // The old conflict stays unresolved; a later replay raises nothing new.
    await act(async () => {
      await api.vault!.queue({
        resourceType: 'TRANSACTION',
        operation: 'CREATE',
        clientResourceId: 'resource-2',
        baseVersion: null,
        payload: { amount: 10 },
        label: 'Padaria',
      })
    })
    const before = settingsRequests
    await act(async () => {
      await api.vault!.replay()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(send).toHaveBeenCalledTimes(2)
    expect(api.vault!.entries.some((e) => e.conflict?.conflictType === 'BASE_CURRENCY_CHANGED')).toBe(true)
    expect(settingsRequests).toBe(before)
  })

  it('stamps no base at all when online, the fetch fails and nothing is cached', async () => {
    const api = harness()
    await enabled(api)
    await act(async () => {
      await api.vault!.queue(createRequest)
    })
    api.client.removeQueries({ queryKey: ['settings'] })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    const [entry] = api.vault!.entries
    await act(async () => {
      await api.vault!.reviseAndRetry(entry.clientMutationId, { amount: 31 }, { expectedCurrency: null })
    })
    expect(Object.keys(api.vault!.entries[0])).not.toContain('baseCurrency')
  })
})
