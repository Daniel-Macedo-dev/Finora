import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OutboxEntry } from '../../offline/outbox/types'
import { useEntryCurrency } from './ConflictComparison'

/**
 * A change that takes its currency from a creation still in the queue reads an
 * unstamped one as reais, as the server does, whatever the base is today.
 */

const vault = vi.hoisted(() => ({ current: null as unknown }))

vi.mock('../../offline/VaultProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
  useOptionalVault: () => vault.current,
}))

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const body = String(input).includes('/settings') ? { baseCurrency: 'JPY' } : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function entry(overrides: Partial<OutboxEntry>): OutboxEntry {
  return {
    clientMutationId: 'mutation-1',
    resourceType: 'GOAL',
    operation: 'CREATE',
    target: { clientResourceId: 'parent-1' },
    clientResourceId: 'parent-1',
    baseVersion: null,
    payload: { name: 'Viagem' },
    dependencies: [],
    status: 'PENDING',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    conflict: null,
    label: 'Viagem',
    ...overrides,
  }
}

function currencyOf(change: OutboxEntry, creation: OutboxEntry) {
  vault.current = { state: 'UNLOCKED_OFFLINE', entries: [creation, change], mappings: [] }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['settings'], { baseCurrency: 'JPY' })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return renderHook(() => useEntryCurrency(change), { wrapper }).result.current
}

describe('the currency taken from an unstamped queued creation', () => {
  it.each(['PURCHASE_OPTION', 'PRICE_SNAPSHOT'] as const)(
    'is reais for a %s of a queued item',
    (resourceType) => {
      const item = entry({ resourceType: 'WISHLIST_ITEM' })
      const child = entry({
        clientMutationId: 'mutation-2',
        resourceType,
        clientResourceId: 'child-1',
        target: { clientResourceId: 'child-1' },
        payload: { item: { clientResourceId: 'parent-1' }, merchant: 'Loja', basePrice: 100.5 },
      })

      expect(currencyOf(child, item)).toBe('BRL')
    },
  )

  it.each(['GOAL', 'WISHLIST_ITEM'] as const)(
    'is reais for an edit waiting behind a queued %s',
    (resourceType) => {
      const creation = entry({ resourceType })
      const edit = entry({ clientMutationId: 'mutation-2', resourceType, operation: 'UPDATE' })

      expect(currencyOf(edit, creation)).toBe('BRL')
    },
  )
})
