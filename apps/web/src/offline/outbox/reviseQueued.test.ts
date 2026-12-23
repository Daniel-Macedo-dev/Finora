import { describe, expect, it } from 'vitest'
import { emptyPayload, type VaultPayload } from '../vaultCrypto'
import { fakeServer, type FakeServer } from './fakeServer'
import { localId } from './projection'
import { orderForReplay, queueMutation, reviseQueued, type QueueRequest } from './queue'
import { claimBatch, mergeReplay, replayOnce, type SendBatch } from './replay'
import type { OutboxEntry, SyncResourceType } from './types'

/** "Editar e tentar de novo": what counts as a new value, and where it goes. */

const owner = { id: 1, displayName: 'Dona', email: 'owner@example.test' }

const TYPES: SyncResourceType[] = [
  'TRANSACTION', 'BUDGET', 'GOAL', 'WISHLIST_ITEM', 'PURCHASE_OPTION', 'PRICE_SNAPSHOT',
]

const queued = (
  requests: QueueRequest[],
  from: VaultPayload = emptyPayload(owner, '2026-07-01T00:00:00.000Z', []),
) => requests.reduce((current, request) => queueMutation(current, request).payload, from)

function change(
  resourceType: SyncResourceType,
  payload: Record<string, unknown>,
  operation: QueueRequest['operation'] = 'UPDATE',
): QueueRequest {
  return {
    resourceType,
    operation,
    clientResourceId: '9',
    ...(operation === 'CREATE' ? {} : { serverId: 9 }),
    baseVersion: operation === 'CREATE' ? null : 0,
    payload,
    label: 'Registro',
  }
}

/** A sent change and a later one of the record queued behind it. */
function behind(first: QueueRequest, second: QueueRequest): OutboxEntry[] {
  return queued([second], claimBatch(queued([first]))!).outbox
}

/** Whether the revision left the entry where it was. */
function keptItsPlace(
  resourceType: SyncResourceType,
  stored: Record<string, unknown>,
  revised: Record<string, unknown>,
): boolean {
  const outbox = behind(change(resourceType, stored), change(resourceType, { name: 'depois' }))
  return reviseQueued(outbox, outbox[0], revised, 'USD')[0].payload === revised
}

describe('a revision that says nothing new keeps its place', () => {
  const item = 'item-offline'

  it.each<[string, SyncResourceType, Record<string, unknown>, Record<string, unknown>]>([
    ['the same keys in another order', 'GOAL', { name: 'a', targetAmount: 1 },
      { targetAmount: 1, name: 'a' }],
    ['a null field left out', 'WISHLIST_ITEM', { name: 'a', notes: null }, { name: 'a' }],
    ['an absent field sent as null', 'BUDGET', { limitAmount: 5 },
      { limitAmount: 5, note: null }],
    ['a number stored as text', 'PURCHASE_OPTION', { basePrice: '25.00' }, { basePrice: 25 }],
    ['a parent of an old queue named by its client id', 'PRICE_SNAPSHOT',
      { item: { serverId: localId(item) }, basePrice: 2 },
      { item: { clientResourceId: item }, basePrice: 2 }],
    ['a move to an account the form cannot make, dropped', 'TRANSACTION',
      { amount: 2, accountId: 4 }, { amount: 2 }],
    ['a move to an account the form cannot make, undone', 'TRANSACTION',
      { amount: 2, accountId: 4 }, { amount: 2, accountId: 1 }],
    ['only another currency', 'BUDGET', { limitAmount: 5 }, { limitAmount: 5 }],
  ])('%s', (_what, resourceType, stored, revised) => {
    expect(keptItsPlace(resourceType, stored, revised)).toBe(true)
  })
})

describe('a revision with something new goes after the later change', () => {
  it.each<[string, SyncResourceType, Record<string, unknown>, Record<string, unknown>]>([
    ['another value', 'PRICE_SNAPSHOT', { basePrice: 2 }, { basePrice: 4 }],
    ['a field cleared', 'WISHLIST_ITEM', { name: 'a', notes: 'n' }, { name: 'a' }],
    ['a field filled', 'WISHLIST_ITEM', { name: 'a', notes: null }, { name: 'a', notes: 'n' }],
    ['a zero cleared', 'GOAL', { currentAmount: 0 }, {}],
    ['another parent', 'PRICE_SNAPSHOT', { item: { serverId: 3 } }, { item: { serverId: 4 } }],
    ['text that only looks like the same number', 'GOAL', { name: '1.0' }, { name: '1' }],
  ])('%s', (_what, resourceType, stored, revised) => {
    expect(keptItsPlace(resourceType, stored, revised)).toBe(false)
  })
})

describe.each(TYPES)('a revised %s', (resourceType) => {
  it('stays before the edits of the record it creates', () => {
    const outbox = behind(
      change(resourceType, { basePrice: 2 }, 'CREATE'),
      { ...change(resourceType, { basePrice: 3 }, 'CREATE'), operation: 'UPDATE' },
    )

    const next = reviseQueued(outbox, outbox[0], { basePrice: 4 }, null)

    expect(next.map((entry) => [entry.operation, entry.payload.basePrice]))
      .toEqual([['CREATE', 4], ['UPDATE', 3]])
  })

  it('goes after a later deletion, and waits for it', () => {
    const outbox = behind(
      change(resourceType, { basePrice: 2 }), change(resourceType, {}, 'DELETE'),
    )

    const next = reviseQueued(outbox, outbox[0], { basePrice: 4 }, null)

    expect(next.map((entry) => entry.operation)).toEqual(['DELETE', 'UPDATE'])
    expect(orderForReplay(next, []).ready).toEqual([next[0]])
  })
})

/** The price conflicts, a later change is queued, and the conflict is revised to 4. */
async function revisedBehind(server: FakeServer, later: QueueRequest) {
  server.records.push(
    { id: 9, type: 'PRICE_SNAPSHOT', own: '9', option: null, basePrice: 1, version: 1 },
  )
  const conflicted = await settle(queued([change('PRICE_SNAPSHOT', { basePrice: 2 })]), server.send)
  const both = queued([later], conflicted)
  return {
    ...both,
    outbox: reviseQueued(both.outbox, both.outbox[0], { basePrice: 4 }, null),
  }
}

async function settle(current: VaultPayload, send: SendBatch): Promise<VaultPayload> {
  let next = current
  for (let count = 0; count < 5; count += 1) {
    const claimed = claimBatch(next) ?? next
    next = mergeReplay(claimed, claimed, await replayOnce(claimed, send))
  }
  return next
}

describe('what happens to the revised value when the change it moved behind', () => {
  const later = (baseVersion: number): QueueRequest => ({
    ...change('PRICE_SNAPSHOT', { basePrice: 3 }), baseVersion,
  })
  const deletion = (baseVersion: number): QueueRequest => ({
    ...change('PRICE_SNAPSHOT', {}, 'DELETE'), baseVersion,
  })
  const left = (vault: VaultPayload) =>
    vault.outbox.map((entry) => [entry.payload.basePrice, entry.status, entry.conflict?.conflictType])
  const prices = (server: FakeServer) => server.records.map((record) => record.basePrice)

  it('is applied: it is sent after, and wins', async () => {
    const server = fakeServer()

    const done = await settle(await revisedBehind(server, later(1)), server.send)

    expect(prices(server)).toEqual([4])
    expect(done.outbox).toEqual([])
  })

  it('is refused: it takes that place and reaches the server', async () => {
    const server = fakeServer()
    const current = await revisedBehind(server, later(1))
    server.refuses = (envelope) => envelope.payload.basePrice === 3

    const done = await settle(current, server.send)

    expect(prices(server)).toEqual([4])
    expect(done.outbox).toEqual([])
  })

  it('is in conflict: it stays in the queue, in conflict', async () => {
    const server = fakeServer()

    const done = await settle(await revisedBehind(server, later(0)), server.send)

    expect(prices(server)).toEqual([1])
    expect(left(done)).toEqual([[4, 'CONFLICT', 'VERSION_MISMATCH']])
  })

  it('deletes the record: it stays in the queue, saying the record is gone', async () => {
    const server = fakeServer()

    const done = await settle(await revisedBehind(server, deletion(1)), server.send)

    expect(prices(server)).toEqual([])
    expect(left(done)).toEqual([[4, 'CONFLICT', 'REMOTE_DELETED']])
  })

  it('is a deletion in conflict: it stays in the queue, in conflict', async () => {
    const server = fakeServer()

    const done = await settle(await revisedBehind(server, deletion(0)), server.send)

    expect(prices(server)).toEqual([1])
    expect(left(done)).toEqual([[4, 'CONFLICT', 'VERSION_MISMATCH']])
  })
})
