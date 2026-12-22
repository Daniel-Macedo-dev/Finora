import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorMessage } from '../../components/states'
import { QueueRejectedError, type QueueRequest } from '../../offline/outbox/queue'
import { useDeleteBudget, useUpdateBudget } from '../budgets/api'
import { useContributeToGoal, useDeleteGoal, useUpdateGoal } from '../goals/api'
import { useDeleteTransaction, useUpdateTransaction } from '../transactions/api'
import {
  useAddOption,
  useCaptureOptionPrice,
  useCreatePriceSnapshot,
  useDeleteOption,
  useDeletePriceSnapshot,
  useDeleteWishlistItem,
  useExecutePurchase,
  useUpdateOption,
  useUpdatePriceSnapshot,
  useUpdateWishlistItem,
} from '../wishlist/api'

/** A local id is the queue's own name for a row: it never goes to the API. */

const WAITING =
  'Este registro ainda está aguardando envio. Envie-o pela central de sincronização e tente de novo.'

const vault = vi.hoisted(() => ({
  state: 'UNLOCKED_ONLINE' as string,
  entries: [] as unknown[],
  mappings: [] as unknown[],
  queue: vi.fn(),
}))

vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => vault,
  useOptionalVault: () => vault,
}))

let writes: string[] = []

beforeEach(() => {
  writes = []
  vault.state = 'UNLOCKED_ONLINE'
  vault.entries = []
  vault.queue.mockReset()
  vault.queue.mockResolvedValue(null)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (method !== 'GET') writes.push(`${method} ${String(input)}`)
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** The mutation of a hook, taking whatever variables the case hands it. */
function mutationOf(useHook: () => unknown) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  const { result } = renderHook(useHook, { wrapper })
  return (variables: unknown) =>
    act(async () => {
      await (result.current as { mutateAsync: (value: unknown) => Promise<unknown> }).mutateAsync(
        variables,
      )
    })
}

const LOCAL = -41
const request = { name: 'x', description: 'x', merchant: 'x', observedOn: '2026-07-01' }
const budget = { id: LOCAL, month: '2026-07', category: { name: 'Mercado' } }
const row = { id: LOCAL, name: 'x', description: 'x', merchant: 'x', observedOn: '2026-07-01' }

const CASES: [string, () => unknown, unknown][] = [
  ['transaction edit', useUpdateTransaction, { id: LOCAL, request }],
  ['transaction deletion', useDeleteTransaction, row],
  ['goal edit', useUpdateGoal, { id: LOCAL, request }],
  ['goal deletion', useDeleteGoal, row],
  ['goal contribution', useContributeToGoal, { id: LOCAL, amount: 10 }],
  ['budget edit', useUpdateBudget, { id: LOCAL, request }],
  ['budget deletion', useDeleteBudget, budget],
  ['item edit', useUpdateWishlistItem, { id: LOCAL, request }],
  ['item deletion', useDeleteWishlistItem, row],
  ['option of a local item', () => useAddOption(LOCAL, 'c1'), request],
  ['option edit', () => useUpdateOption(7), { optionId: LOCAL, request }],
  ['option edit under a local item', () => useUpdateOption(LOCAL), { optionId: 11, request }],
  ['option deletion', () => useDeleteOption(7), row],
  ['option deletion under a local item', () => useDeleteOption(LOCAL), { ...row, id: 11 }],
  ['purchase of a local option', () => useExecutePurchase(7), { optionId: LOCAL }],
  ['purchase of a local item', () => useExecutePurchase(LOCAL), { optionId: 11 }],
  ['price capture of a local option', () => useCaptureOptionPrice(7, LOCAL), request],
  ['observation of a local item', () => useCreatePriceSnapshot(LOCAL, { itemClientResourceId: 'c1' }), request],
  [
    'observation linked to a local option',
    () => useCreatePriceSnapshot(7, { optionClientResourceId: 'o1' }),
    { ...request, purchaseOptionId: LOCAL },
  ],
  ['observation edit', () => useUpdatePriceSnapshot(7), { id: LOCAL, request }],
  ['observation edit under a local item', () => useUpdatePriceSnapshot(LOCAL), { id: 3, request }],
  [
    'observation edit linked to a local option',
    () => useUpdatePriceSnapshot(7),
    { id: 3, request: { ...request, purchaseOptionId: LOCAL } },
  ],
  ['observation deletion', () => useDeletePriceSnapshot(7), row],
  ['observation deletion under a local item', () => useDeletePriceSnapshot(LOCAL), { ...row, id: 3 }],
]

describe('a local id while online', () => {
  it.each(CASES)('refuses the %s without sending or queueing', async (_, useHook, variables) => {
    const run = mutationOf(useHook)

    await expect(run(variables)).rejects.toThrow(WAITING)

    expect(writes).toEqual([])
    expect(vault.queue).not.toHaveBeenCalled()
  })
})

describe('offline, a queued option of a queued item', () => {
  it('keeps naming its item by the client id when edited', async () => {
    vault.state = 'UNLOCKED_OFFLINE'
    vault.entries = [
      {
        resourceType: 'PURCHASE_OPTION',
        operation: 'CREATE',
        clientResourceId: 'o1',
        payload: { item: { clientResourceId: 'c1' }, merchant: 'Loja' },
      },
    ]
    const { localId } = await import('../../offline/outbox/projection')

    await mutationOf(() => useUpdateOption(localId('c1')))({ optionId: localId('o1'), request })

    const queued = vault.queue.mock.calls[0][0] as QueueRequest
    expect(queued.payload.item).toEqual({ clientResourceId: 'c1' })
  })
})

describe('the message a screen draws for a mutation', () => {
  it('is the queue’s own when the queue refused', () => {
    const refusal = new QueueRejectedError('QUEUE_FULL', 'A fila offline está cheia.')

    expect(errorMessage(refusal)).toBe('A fila offline está cheia.')
  })

  it('stays generic for an unknown error', () => {
    expect(errorMessage(new Error('boom'))).toBe('Ocorreu um erro inesperado.')
  })
})
