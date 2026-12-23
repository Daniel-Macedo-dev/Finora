import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueueRequest } from '../../offline/outbox/queue'
import type { SendBatch } from '../../offline/outbox/replay'
import type { SyncResourceType } from '../../offline/outbox/types'
import { resetCoordination } from '../../offline/outbox/coordination'
import { deleteVault } from '../../offline/vaultStorage'
import { useVault, VaultProvider } from '../../offline/VaultProvider'

/**
 * Where each action that puts an entry back in the queue leaves it, for every
 * record type: the table in docs/offline-sync.md.
 */

const user = {
  id: 7,
  displayName: 'Dona',
  email: 'owner@example.test',
  createdAt: '2026-07-01T00:00:00.000Z',
}

/** One field a person can type, per record type. */
const FIELD: Record<SyncResourceType, string> = {
  TRANSACTION: 'amount',
  BUDGET: 'limitAmount',
  GOAL: 'targetAmount',
  WISHLIST_ITEM: 'referencePrice',
  PURCHASE_OPTION: 'basePrice',
  PRICE_SNAPSHOT: 'basePrice',
}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** The server changed the record meanwhile. */
const conflict: SendBatch = async (envelopes) =>
  envelopes.map((envelope) => ({
    clientMutationId: envelope.clientMutationId,
    resourceType: envelope.resourceType,
    operation: envelope.operation,
    status: 'CONFLICT' as const,
    clientResourceId: null,
    resourceId: null,
    version: null,
    result: null,
    conflict: {
      conflictType: 'VERSION_MISMATCH' as const,
      localBaseVersion: 0,
      serverVersion: 1,
      serverSnapshot: null,
      resolutionOptions: ['APPLY_LOCAL' as const],
      detail: 'Conflito.',
    },
    error: null,
  }))

/** No answer: the server may hold what was sent. */
const lost: SendBatch = async () => {
  throw new Error('offline')
}

/**
 * A change that was sent and answered as `send` says, and a later one of the
 * same record queued behind it.
 */
async function two(resourceType: SyncResourceType, send: SendBatch, first: 'CREATE' | 'UPDATE') {
  const api = { vault: null as unknown as ReturnType<typeof useVault> }
  function Probe() {
    api.vault = useVault()
    return null
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <VaultProvider send={send}>
        <Probe />
      </VaultProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(api.vault.state).toBe('ABSENT'))
  const run = (action: () => Promise<unknown>) =>
    act(async () => {
      await action()
    })
  await run(() => api.vault.enable(user, 'senha-local-segura'))
  const field = FIELD[resourceType]
  const change = (value: number, operation: 'CREATE' | 'UPDATE'): QueueRequest => ({
    resourceType,
    operation,
    clientResourceId: 'record-9',
    ...(operation === 'UPDATE' && first === 'UPDATE' ? { serverId: 9 } : {}),
    baseVersion: operation === 'CREATE' ? null : 0,
    payload: { [field]: value },
    label: `Registro ${value}`,
  })
  await run(() => api.vault.queue(change(2, first)))
  await run(() => api.vault.replay())
  await run(() => api.vault.queue(change(3, 'UPDATE')))

  const values = () => api.vault.entries.map((entry) => entry.payload[field] ?? entry.operation)
  expect(values()).toEqual([2, 3])
  return { api, run, values, field, older: api.vault.entries[0] }
}

describe.each(Object.keys(FIELD) as SyncResourceType[])('re-queuing a %s', (resourceType) => {
  it('keeps its place on "Tentar novamente"', async () => {
    const { api, run, values, older } = await two(resourceType, lost, 'UPDATE')

    await run(() => api.vault.retry(older.clientMutationId))

    expect(api.vault.entries[0].status).toBe('PENDING')
    expect(values()).toEqual([2, 3])
  }, 30_000)

  it('keeps its place on "Aplicar minha alteração"', async () => {
    const { api, run, values, older } = await two(resourceType, conflict, 'UPDATE')

    await run(() => api.vault.resolve(older.clientMutationId, 'APPLY_LOCAL'))

    expect(api.vault.entries[0].status).toBe('PENDING')
    expect(values()).toEqual([2, 3])
  }, 30_000)

  it('keeps its place on a revision that changes nothing', async () => {
    const { api, run, values, older } = await two(resourceType, conflict, 'UPDATE')

    await run(() => api.vault.reviseAndRetry(
      older.clientMutationId, { ...older.payload }, { expectedCurrency: null }))

    expect(api.vault.entries[0].status).toBe('PENDING')
    expect(values()).toEqual([2, 3])
  }, 30_000)

  it('goes after the later change on a revision with a new value', async () => {
    const { api, run, values, field, older } = await two(resourceType, conflict, 'UPDATE')

    await run(() => api.vault.reviseAndRetry(
      older.clientMutationId, { ...older.payload, [field]: 4 }, { expectedCurrency: null }))

    expect(values()).toEqual([3, 4])
    const [later, revised] = api.vault.entries
    expect(Date.parse(revised.createdAt)).toBeGreaterThan(Date.parse(later.createdAt))
    // It waits for the later one, which is sent first.
    expect(revised.waiting).toBe(true)
  }, 30_000)

  it('keeps its place when a discard finds that the server may hold it', async () => {
    const { api, run, values, older } = await two(resourceType, lost, 'UPDATE')

    await run(() => api.vault.discard(older.clientMutationId))

    expect(values()).toEqual([2, 3])
  }, 30_000)

  it('keeps a discarded creation the server may hold ahead of its deletion', async () => {
    const { api, run, values, older } = await two(resourceType, lost, 'CREATE')

    await run(() => api.vault.discard(older.clientMutationId))

    // The unsent edit leaves with the record; the deletion is the newest input.
    expect(values()).toEqual([2, 'DELETE'])
  }, 30_000)
})
