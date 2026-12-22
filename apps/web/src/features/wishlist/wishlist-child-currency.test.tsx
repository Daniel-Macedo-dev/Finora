import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localId } from '../../offline/outbox/projection'
import { queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import {
  replayOnce,
  type SendBatch,
  type WireEnvelope,
  type WireResult,
} from '../../offline/outbox/replay'
import type { OutboxEntry } from '../../offline/outbox/types'
import { emptyPayload, type VaultPayload } from '../../offline/vaultCrypto'
import {
  useAddOption,
  useCreatePriceSnapshot,
  useCreateWishlistItem,
  useExecutePurchase,
  useUpdateOption,
  useUpdatePriceSnapshot,
  useUpdateWishlistItem,
} from './api'
import type {
  ExecutePurchaseRequest,
  PriceSnapshotRequest,
  PurchaseOptionRequest,
  WishlistItemDetail,
  WishlistItemRequest,
} from './types'

/**
 * The server checks an offline child purchase option or price snapshot against
 * the currency of its PARENT item. The queue stamps every entry with the cached
 * settings base currency unless the request names one, so a child typed on an
 * EUR item while the base is USD would conflict on replay. These tests hold the
 * child writes to the item's own currency and leave item-level writes (which
 * belong to the base) on the default stamp.
 */

const vault = vi.hoisted(() => ({ current: null as unknown }))

vi.mock('../../offline/VaultProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
  useOptionalVault: () => vault.current,
}))

const queue = vi.fn(async (request: Record<string, unknown>) => ({
  clientMutationId: 'mutation-x',
  ...request,
}))

function parentEntry(overrides: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    clientMutationId: 'mutation-1',
    resourceType: 'WISHLIST_ITEM',
    operation: 'CREATE',
    target: { clientResourceId: 'c1' },
    clientResourceId: 'c1',
    baseVersion: null,
    payload: { name: 'Camera', priority: 'HIGH' },
    dependencies: [],
    status: 'PENDING',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    conflict: null,
    label: 'Camera',
    ...overrides,
  }
}

function setVault(entries: OutboxEntry[] = []) {
  vault.current = { state: 'UNLOCKED_OFFLINE', queue, entries, mappings: [] }
}

function itemDetail(id: number, currency: string): WishlistItemDetail {
  return {
    id,
    name: 'Camera',
    notes: null,
    category: null,
    currency,
    referencePrice: 100,
    targetPrice: 90,
    priority: 'HIGH',
    desiredDate: null,
    status: 'PLANNING',
    options: [],
    version: 1,
  } as WishlistItemDetail
}

function makeClient(settings: unknown = { baseCurrency: 'USD' }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  if (settings !== undefined) client.setQueryData(['settings'], settings)
  return client
}

function wrapperFor(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

const OPTION: PurchaseOptionRequest = {
  merchant: 'Loja A',
  kind: 'CASH',
  basePrice: 100,
} as PurchaseOptionRequest

const SNAPSHOT: PriceSnapshotRequest = {
  clientRequestId: 'snap-1',
  merchant: 'Loja A',
  paymentKind: 'CASH',
  basePrice: 100,
  observedOn: '2026-07-01',
  updateLinkedOption: false,
} as PriceSnapshotRequest

const ITEM_REQUEST: WishlistItemRequest = {
  name: 'Camera',
  priority: 'HIGH',
} as WishlistItemRequest

function lastQueued() {
  const calls = queue.mock.calls
  return calls[calls.length - 1][0] as Record<string, unknown>
}

beforeEach(() => {
  queue.mockClear()
  setVault()
})

afterEach(() => {
  cleanup()
  vault.current = null
})

describe('a purchase recorded from the wish list', () => {
  it('invalidates the cached forecast', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } })),
    )
    const client = makeClient()
    client.setQueryData(['forecast', 30, null], {})
    const { result } = renderHook(() => useExecutePurchase(7), { wrapper: wrapperFor(client) })
    await act(() => result.current.mutateAsync({ optionId: 11 } as ExecutePurchaseRequest))
    expect(client.getQueryState(['forecast', 30, null])?.isInvalidated).toBe(true)
    vi.unstubAllGlobals()
  })
})

describe('child writes on an item cached by react-query', () => {
  function cachedClient(currency: string) {
    const client = makeClient()
    client.setQueryData(['wishlist', 7], itemDetail(7, currency))
    return client
  }

  it.each(['EUR', 'JPY'])('queues an option CREATE with the item currency %s', async (currency) => {
    const { result } = renderHook(() => useAddOption(7), {
      wrapper: wrapperFor(cachedClient(currency)),
    })
    await act(() => result.current.mutateAsync(OPTION))
    expect(lastQueued()).toMatchObject({ resourceType: 'PURCHASE_OPTION', operation: 'CREATE' })
    expect(lastQueued().baseCurrency).toBe(currency)
  })

  it.each(['EUR', 'JPY'])('queues an option UPDATE with the item currency %s', async (currency) => {
    const { result } = renderHook(() => useUpdateOption(7), {
      wrapper: wrapperFor(cachedClient(currency)),
    })
    await act(() => result.current.mutateAsync({ optionId: 11, request: OPTION, version: 1 }))
    expect(lastQueued()).toMatchObject({ resourceType: 'PURCHASE_OPTION', operation: 'UPDATE' })
    expect(lastQueued().baseCurrency).toBe(currency)
  })

  it.each(['EUR', 'JPY'])('queues a snapshot CREATE with the item currency %s', async (currency) => {
    const { result } = renderHook(() => useCreatePriceSnapshot(7), {
      wrapper: wrapperFor(cachedClient(currency)),
    })
    await act(() => result.current.mutateAsync(SNAPSHOT))
    expect(lastQueued()).toMatchObject({ resourceType: 'PRICE_SNAPSHOT', operation: 'CREATE' })
    expect(lastQueued().baseCurrency).toBe(currency)
  })

  it.each(['EUR', 'JPY'])('queues a snapshot UPDATE with the item currency %s', async (currency) => {
    const { result } = renderHook(() => useUpdatePriceSnapshot(7), {
      wrapper: wrapperFor(cachedClient(currency)),
    })
    await act(() => result.current.mutateAsync({ id: 21, request: SNAPSHOT, version: 1 }))
    expect(lastQueued()).toMatchObject({ resourceType: 'PRICE_SNAPSHOT', operation: 'UPDATE' })
    expect(lastQueued().baseCurrency).toBe(currency)
  })

  it('ignores a cached currency that is not a known one and keeps the default stamp', async () => {
    const client = makeClient()
    client.setQueryData(['wishlist', 7], itemDetail(7, 'XXX'))
    const { result } = renderHook(() => useAddOption(7), { wrapper: wrapperFor(client) })
    await act(() => result.current.mutateAsync(OPTION))
    expect(lastQueued().baseCurrency).toBe('USD')
  })
})

describe('item-level writes: base stamp unless a currency was chosen', () => {
  it('stamps an item CREATE with the cached base', async () => {
    const client = makeClient()
    client.setQueryData(['wishlist', 7], itemDetail(7, 'EUR'))
    const { result } = renderHook(() => useCreateWishlistItem(), { wrapper: wrapperFor(client) })
    await act(() => result.current.mutateAsync(ITEM_REQUEST))
    expect(lastQueued()).toMatchObject({ resourceType: 'WISHLIST_ITEM', operation: 'CREATE' })
    expect(lastQueued().baseCurrency).toBe('USD')
  })

  it('keeps the currency the user chose on an offline item CREATE, whatever the cached base', async () => {
    const client = makeClient({ baseCurrency: 'BRL' })
    const { result } = renderHook(() => useCreateWishlistItem(), { wrapper: wrapperFor(client) })
    await act(() => result.current.mutateAsync({ ...ITEM_REQUEST, currency: 'USD' }))
    expect(lastQueued()).toMatchObject({ resourceType: 'WISHLIST_ITEM', operation: 'CREATE' })
    expect(lastQueued().payload).toMatchObject({ currency: 'USD' })
    expect(lastQueued().baseCurrency).toBe('USD')

    // The base changing afterwards must not re-stamp an item that named its own currency.
    client.setQueryData(['settings'], { baseCurrency: 'EUR' })
    await act(() => result.current.mutateAsync({ ...ITEM_REQUEST, currency: 'JPY' }))
    expect(lastQueued().payload).toMatchObject({ currency: 'JPY' })
    expect(lastQueued().baseCurrency).toBe('JPY')
  })

  it('sends the chosen currency in the online item CREATE body', async () => {
    vault.current = null
    const bodies: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') bodies.push(JSON.parse(String(init.body)))
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))
    try {
      const { result } = renderHook(() => useCreateWishlistItem(), {
        wrapper: wrapperFor(makeClient()),
      })
      await act(() => result.current.mutateAsync({ ...ITEM_REQUEST, currency: 'JPY' }))
      expect(bodies).toHaveLength(1)
      expect(bodies[0]).toMatchObject({ name: 'Camera', currency: 'JPY' })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('stamps an item CREATE without a chosen currency with the cached base and no currency in the payload', async () => {
    const { result } = renderHook(() => useCreateWishlistItem(), {
      wrapper: wrapperFor(makeClient({ baseCurrency: 'BRL' })),
    })
    await act(() => result.current.mutateAsync(ITEM_REQUEST))
    expect(lastQueued().baseCurrency).toBe('BRL')
    expect(lastQueued().payload).not.toHaveProperty('currency')
  })

  it('stamps an item UPDATE with the cached base, not the item currency', async () => {
    const client = makeClient()
    client.setQueryData(['wishlist', 7], itemDetail(7, 'EUR'))
    const { result } = renderHook(() => useUpdateWishlistItem(), { wrapper: wrapperFor(client) })
    await act(() => result.current.mutateAsync({ id: 7, request: ITEM_REQUEST, version: 1 }))
    expect(lastQueued()).toMatchObject({ resourceType: 'WISHLIST_ITEM', operation: 'UPDATE' })
    expect(lastQueued().baseCurrency).toBe('USD')
  })
})

describe('editing an item that was created offline', () => {
  /** A vault whose queue is the REAL one, so create and update fold exactly as in production. */
  function setRealVault() {
    let payload: VaultPayload = emptyPayload(
      { id: 1, displayName: 'Dona', email: 'owner@example.test' },
      '2026-07-01T00:00:00.000Z',
      [],
    )
    vault.current = {
      state: 'UNLOCKED_OFFLINE',
      mappings: [],
      get entries() {
        return payload.outbox
      },
      queue: async (request: QueueRequest) => {
        const result = queueMutation(payload, request)
        payload = result.payload
        return result.entry
      },
    }
    return { entries: () => payload.outbox, payload: () => payload }
  }

  it('replays an offline create with the chosen currency even after the base changed', async () => {
    const vaultHandle = setRealVault()
    const client = makeClient({ baseCurrency: 'BRL' })
    const created = renderHook(() => useCreateWishlistItem(), { wrapper: wrapperFor(client) })
    await act(() => created.result.current.mutateAsync({ ...ITEM_REQUEST, currency: 'USD' }))

    client.setQueryData(['settings'], { baseCurrency: 'EUR' })

    const sent: WireEnvelope[] = []
    const send: SendBatch = async (envelopes) => {
      sent.push(...envelopes)
      return envelopes.map(
        (envelope, index): WireResult => ({
          clientMutationId: envelope.clientMutationId,
          resourceType: envelope.resourceType,
          operation: envelope.operation,
          status: 'APPLIED',
          clientResourceId: envelope.target.clientResourceId ?? null,
          resourceId: 100 + index,
          version: 1,
          result: null,
          conflict: null,
          error: null,
        }),
      )
    }
    const outcome = await replayOnce(vaultHandle.payload(), send)

    expect(outcome.applied).toBe(1)
    const creates = sent.filter(
      (envelope) => envelope.resourceType === 'WISHLIST_ITEM' && envelope.operation === 'CREATE',
    )
    expect(creates).toHaveLength(1)
    expect(creates[0].baseCurrency).toBe('USD')
    expect(creates[0].payload).toMatchObject({ currency: 'USD' })
  })

  it('keeps the chosen currency on the single folded CREATE', async () => {
    const { entries: outboxEntries } = setRealVault()
    const client = makeClient({ baseCurrency: 'BRL' })
    const created = renderHook(() => useCreateWishlistItem(), { wrapper: wrapperFor(client) })
    let queued: { clientResourceId: string } | undefined
    await act(async () => {
      queued = (await created.result.current.mutateAsync({
        ...ITEM_REQUEST,
        currency: 'USD',
      })) as { clientResourceId: string }
    })

    client.setQueryData(['settings'], { baseCurrency: 'EUR' })
    const updated = renderHook(() => useUpdateWishlistItem(), { wrapper: wrapperFor(client) })
    await act(() =>
      updated.result.current.mutateAsync({
        id: localId(queued!.clientResourceId),
        request: { ...ITEM_REQUEST, name: 'Camera 2' },
      }),
    )

    expect(outboxEntries()).toHaveLength(1)
    expect(outboxEntries()[0]).toMatchObject({
      operation: 'CREATE',
      baseCurrency: 'USD',
      payload: { name: 'Camera 2', currency: 'USD' },
    })
  })

  it('leaves a create without a chosen currency without one after the edit', async () => {
    const { entries: outboxEntries } = setRealVault()
    const client = makeClient({ baseCurrency: 'BRL' })
    const created = renderHook(() => useCreateWishlistItem(), { wrapper: wrapperFor(client) })
    let queued: { clientResourceId: string } | undefined
    await act(async () => {
      queued = (await created.result.current.mutateAsync(ITEM_REQUEST)) as {
        clientResourceId: string
      }
    })

    client.setQueryData(['settings'], { baseCurrency: 'EUR' })
    const updated = renderHook(() => useUpdateWishlistItem(), { wrapper: wrapperFor(client) })
    await act(() =>
      updated.result.current.mutateAsync({
        id: localId(queued!.clientResourceId),
        request: { ...ITEM_REQUEST, name: 'Camera 2' },
      }),
    )

    expect(outboxEntries()).toHaveLength(1)
    expect(outboxEntries()[0].baseCurrency).toBe('BRL')
    expect(outboxEntries()[0].payload).not.toHaveProperty('currency')
  })

  it('never adds a currency to the UPDATE of an item that is on the server', async () => {
    const { entries: outboxEntries } = setRealVault()
    const client = makeClient({ baseCurrency: 'BRL' })
    // A different, local item queued with its own chosen currency: it must not leak into the server item's UPDATE.
    const created = renderHook(() => useCreateWishlistItem(), { wrapper: wrapperFor(client) })
    await act(() => created.result.current.mutateAsync({ ...ITEM_REQUEST, currency: 'USD' }))

    const updated = renderHook(() => useUpdateWishlistItem(), { wrapper: wrapperFor(client) })
    await act(() =>
      updated.result.current.mutateAsync({ id: 7, request: ITEM_REQUEST, version: 1 }),
    )
    expect(outboxEntries()).toHaveLength(2)
    const update = outboxEntries().find((entry) => entry.operation === 'UPDATE')
    expect(update?.target).toMatchObject({ serverId: 7 })
    expect(update?.baseCurrency).toBe('BRL')
    expect(update?.payload).not.toHaveProperty('currency')
  })
})

describe('child writes on an item that exists only in the queue', () => {
  it('queues an option under the queued item currency, not the current base', async () => {
    setVault([parentEntry({ baseCurrency: 'EUR' })])
    const { result } = renderHook(() => useAddOption(-1, 'c1'), {
      wrapper: wrapperFor(makeClient({ baseCurrency: 'USD' })),
    })
    await act(() => result.current.mutateAsync(OPTION))
    expect(lastQueued()).toMatchObject({ resourceType: 'PURCHASE_OPTION', operation: 'CREATE' })
    expect(lastQueued().baseCurrency).toBe('EUR')
  })

  it('queues a snapshot under the queued item currency, not the current base', async () => {
    setVault([parentEntry({ baseCurrency: 'EUR' })])
    const { result } = renderHook(
      () => useCreatePriceSnapshot(-1, { itemClientResourceId: 'c1' }),
      { wrapper: wrapperFor(makeClient({ baseCurrency: 'USD' })) },
    )
    await act(() => result.current.mutateAsync(SNAPSHOT))
    expect(lastQueued()).toMatchObject({ resourceType: 'PRICE_SNAPSHOT', operation: 'CREATE' })
    expect(lastQueued().baseCurrency).toBe('EUR')
  })

  it('finds the queued parent from a negative item id alone', async () => {
    setVault([parentEntry({ baseCurrency: 'EUR' })])
    const { result } = renderHook(() => useUpdateOption(localId('c1')), {
      wrapper: wrapperFor(makeClient()),
    })
    await act(() => result.current.mutateAsync({ optionId: 11, request: OPTION, version: 1 }))
    expect(lastQueued().baseCurrency).toBe('EUR')
  })

  it('matches the parent by client resource id among other entries', async () => {
    setVault([
      parentEntry({ clientResourceId: 'other', baseCurrency: 'JPY' }),
      parentEntry({ clientMutationId: 'mutation-2', baseCurrency: 'EUR' }),
    ])
    const { result } = renderHook(() => useAddOption(-1, 'c1'), {
      wrapper: wrapperFor(makeClient()),
    })
    await act(() => result.current.mutateAsync(OPTION))
    expect(lastQueued().baseCurrency).toBe('EUR')
  })

  it('ignores a queued entry that is not the item CREATE', async () => {
    setVault([parentEntry({ operation: 'UPDATE', baseCurrency: 'EUR' })])
    const { result } = renderHook(() => useAddOption(-1, 'c1'), {
      wrapper: wrapperFor(makeClient()),
    })
    await act(() => result.current.mutateAsync(OPTION))
    expect(lastQueued().baseCurrency).toBe('USD')
  })
})

describe('child writes on an item that is neither cached nor queued', () => {
  it('falls back to the cached base for an option', async () => {
    const { result } = renderHook(() => useAddOption(7), { wrapper: wrapperFor(makeClient()) })
    await act(() => result.current.mutateAsync(OPTION))
    expect(lastQueued().baseCurrency).toBe('USD')
  })

  it('falls back to the cached base for a snapshot', async () => {
    const { result } = renderHook(() => useCreatePriceSnapshot(7), {
      wrapper: wrapperFor(makeClient()),
    })
    await act(() => result.current.mutateAsync(SNAPSHOT))
    expect(lastQueued().baseCurrency).toBe('USD')
  })

  it('falls back to the cached base when the queued parent carries no currency', async () => {
    setVault([parentEntry()])
    const { result } = renderHook(() => useAddOption(-1, 'c1'), {
      wrapper: wrapperFor(makeClient()),
    })
    await act(() => result.current.mutateAsync(OPTION))
    expect(lastQueued().baseCurrency).toBe('USD')
  })
})
