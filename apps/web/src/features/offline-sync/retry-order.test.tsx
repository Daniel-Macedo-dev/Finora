import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import { fakeServer } from '../../offline/outbox/fakeServer'
import type { QueueRequest } from '../../offline/outbox/queue'
import type { SendBatch } from '../../offline/outbox/replay'
import { deleteVault } from '../../offline/vaultStorage'
import { useVault, VaultProvider } from '../../offline/VaultProvider'

/** Changes to one record reach the server in the order typed, whatever re-queues one. */

const password = 'senha-local-segura'
const user = {
  id: 7,
  displayName: 'Dona',
  email: 'owner@example.test',
  createdAt: '2026-07-01T00:00:00.000Z',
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

async function open() {
  const server = fakeServer()
  const net = { send: server.send as SendBatch }
  const api = { vault: null as unknown as ReturnType<typeof useVault> }
  function Probe() {
    api.vault = useVault()
    return null
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <VaultProvider send={(envelopes) => net.send(envelopes)}>
        <ConnectionProvider>
          <Probe />
        </ConnectionProvider>
      </VaultProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(api.vault.state).toBe('ABSENT'))
  await act(async () => {
    await api.vault.enable(user, password)
  })
  const run = (action: () => Promise<unknown>) =>
    act(async () => {
      await action()
    })
  const queue = (request: QueueRequest) => run(() => api.vault.queue(request))
  const sync = async (times = 3) => {
    for (let count = 0; count < times; count += 1) await run(() => api.vault.replay())
  }
  return { server, net, api, run, queue, sync }
}

/** Saved price 9, moved to `on` (a queued option) or left without one. */
const edit = (basePrice: number, on?: string, baseVersion = 0): QueueRequest => ({
  resourceType: 'PRICE_SNAPSHOT',
  operation: 'UPDATE',
  clientResourceId: '9',
  serverId: 9,
  baseVersion,
  payload: {
    item: { serverId: 3 },
    ...(on ? { purchaseOption: { clientResourceId: on } } : {}),
    basePrice,
  },
  dependencies: on ? [on] : [],
  label: `Preço ${basePrice}`,
})

const goal = (own: string): QueueRequest => ({
  resourceType: 'GOAL',
  operation: 'CREATE',
  clientResourceId: own,
  baseVersion: null,
  payload: {},
  label: own,
})

describe('a later edit of a price whose earlier edit waits on a refused option', () => {
  it.each([
    ['pressing "Tentar novamente" on the earlier one', true],
    ['leaving it blocked', false],
  ])('ends with the later value, %s', async (_how, press) => {
    const { server, net, api, run, queue, sync } = await open()
    server.records.push(
      { id: 9, type: 'PRICE_SNAPSHOT', own: '9', option: null, basePrice: 1 },
      { id: 50, type: 'GOAL', own: '50', option: null, basePrice: 0, version: 1 },
    )
    // An older entry in conflict: it was based on a version the server left behind.
    await queue({
      ...goal('50'), operation: 'UPDATE', serverId: 50, baseVersion: 0, label: 'Meta antiga',
    })
    await sync(1)
    for (let index = 0; index < 18; index += 1) await queue(goal(`goal-${index}`))
    await queue({
      resourceType: 'PURCHASE_OPTION',
      operation: 'CREATE',
      clientResourceId: 'option-b',
      baseVersion: null,
      payload: { item: { serverId: 3 } },
      label: 'Loja B',
    })
    await queue(edit(2, 'option-b'))
    net.send = async () => {
      throw new Error('offline')
    }
    await sync(1)

    await queue(edit(3))
    const old = api.vault.entries.find((entry) => entry.status === 'CONFLICT')!
    await run(() => api.vault.resolve(old.clientMutationId, 'APPLY_LOCAL'))
    server.refuses = (envelope) => envelope.resourceType === 'PURCHASE_OPTION'
    net.send = server.send
    await sync()
    const earlier = () => api.vault.entries.find((entry) => entry.payload.basePrice === 2)!
    expect(earlier().status).toBe('BLOCKED')
    if (press) await run(() => api.vault.retry(earlier().clientMutationId))
    await sync()
    const option = api.vault.entries.find((entry) => entry.resourceType === 'PURCHASE_OPTION')!
    await run(() => api.vault.discard(option.clientMutationId))
    await sync()

    expect(server.of('PRICE_SNAPSHOT').map((price) => price.basePrice)).toEqual([3])
    expect(api.vault.entries).toEqual([])
  }, 30_000)
})

describe('a conflicted edit revised to a new value, with a later edit queued', () => {
  it.each([
    ['its option refused and then discarded', true],
    ['no option', false],
  ])('ends with the value typed last: %s', async (_how, withOption) => {
    const { server, api, run, queue, sync } = await open()
    server.records.push(
      { id: 9, type: 'PRICE_SNAPSHOT', own: '9', option: null, basePrice: 1, version: 1 },
    )
    server.refuses = (envelope) => envelope.resourceType === 'PURCHASE_OPTION'
    if (withOption) {
      await queue({
        resourceType: 'PURCHASE_OPTION',
        operation: 'CREATE',
        clientResourceId: 'option-b',
        baseVersion: null,
        payload: { item: { serverId: 3 } },
        label: 'Loja B',
      })
    }
    await queue(edit(2, withOption ? 'option-b' : undefined))
    await sync(1)
    await queue(edit(3, undefined, 1))
    const old = api.vault.entries.find((entry) => entry.status === 'CONFLICT')!

    await run(() => api.vault.reviseAndRetry(
      old.clientMutationId, { ...old.payload, basePrice: 4 }, { expectedCurrency: null }))
    await sync()
    if (withOption) {
      const option = api.vault.entries.find((entry) => entry.resourceType === 'PURCHASE_OPTION')!
      await run(() => api.vault.discard(option.clientMutationId))
      await sync()
    }

    expect(server.of('PRICE_SNAPSHOT').map((price) => price.basePrice)).toEqual([4])
    expect(api.vault.entries).toEqual([])
  }, 30_000)
})

describe('an older edit re-queued from a conflict, with a later one queued', () => {
  it.each(['APPLY_LOCAL', 'revise'] as const)('is sent first: %s', async (how) => {
    const { server, api, run, queue, sync } = await open()
    server.records.push(
      { id: 9, type: 'PRICE_SNAPSHOT', own: '9', option: null, basePrice: 1, version: 1 },
    )
    await queue(edit(2))
    await sync(1)
    await queue(edit(3, undefined, 1))
    const old = api.vault.entries.find((entry) => entry.status === 'CONFLICT')!
    await run(() =>
      how === 'APPLY_LOCAL'
        ? api.vault.resolve(old.clientMutationId, 'APPLY_LOCAL')
        : api.vault.reviseAndRetry(old.clientMutationId, old.payload, { expectedCurrency: null }))

    await sync()

    expect(server.of('PRICE_SNAPSHOT').map((price) => price.basePrice)).toEqual([3])
    expect(api.vault.entries).toEqual([])
  }, 30_000)
})
