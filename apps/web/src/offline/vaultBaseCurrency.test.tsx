import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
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
  email: 'owner@example.test',
  createdAt: '2026-07-01T00:00:00.000Z',
}

/**
 * The vault stays unlocked for 15 minutes, but a cached query with no observer
 * is collected after 5. The outbox reads the observed base currency from that
 * cache, so a page that never subscribes to settings (budgets, goals,
 * wishlist) must not make the base disappear from what gets queued.
 */
function harness() {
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
      <VaultProvider send={(async () => []) as never}>
        <Probe />
      </VaultProvider>
    </QueryClientProvider>,
  )
  return api
}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      const body = String(input).includes('/settings') ? { baseCurrency: 'USD' } : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
})

afterEach(() => {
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
