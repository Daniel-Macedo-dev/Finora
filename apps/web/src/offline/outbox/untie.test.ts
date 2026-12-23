import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../lib/api'
import { emptyPayload, type VaultPayload } from '../vaultCrypto'
import { discardEntry, queueMutation, removeUnanswered, type QueueRequest } from './queue'
import {
  claimBatch,
  mergeReplay,
  releaseClaim,
  REPLAY_BATCH_SIZE,
  replayOnce,
  RETRY_POLICY,
  type SendBatch,
  type WireResult,
} from './replay'
import { newId, type ConflictType, type OutboxEntry } from './types'

/** What happens to a typed price when the queued option it was tied to is dropped. */

const owner = { id: 1, displayName: 'Dona', email: 'owner@example.test' }
const ITEM = { serverId: 3 }
const TIE = { clientResourceId: 'option-b' }

const OPTION: QueueRequest = {
  resourceType: 'PURCHASE_OPTION',
  operation: 'CREATE',
  clientResourceId: 'option-b',
  baseVersion: null,
  payload: { item: ITEM, merchant: 'Loja B' },
  label: 'Loja B',
}

/** A saved observation (server id 9, version 2) moved onto the queued option. */
const EDIT: QueueRequest = {
  resourceType: 'PRICE_SNAPSHOT',
  operation: 'UPDATE',
  clientResourceId: '9',
  serverId: 9,
  baseVersion: 2,
  payload: { item: ITEM, purchaseOption: TIE, basePrice: 80 },
  dependencies: ['option-b'],
  label: 'Loja B · 2026-07-01',
}

/** A new observation on the queued option. */
const NEW_PRICE: QueueRequest = {
  resourceType: 'PRICE_SNAPSHOT',
  operation: 'CREATE',
  clientResourceId: 'price-new',
  baseVersion: null,
  payload: { item: ITEM, purchaseOption: TIE, basePrice: 70, updateLinkedOption: true },
  dependencies: ['option-b'],
  label: 'Loja B · 2026-07-02',
}

const UNTIED_NEW = {
  resourceType: 'PRICE_SNAPSHOT',
  operation: 'CREATE',
  status: 'PENDING',
  dependencies: [],
  payload: { item: ITEM, basePrice: 70 },
  lastError: { code: 'SYNC_LINK_REMOVED' },
}

/** The cached first history page of the item, as the server sent it. */
function cached(row: { purchaseOptionId: number | null; version: number }) {
  return [{
    queryKey: ['wishlist', 3, 'price-history', 0, {}],
    data: { content: [{ id: 9, ...row }] },
    dataUpdatedAt: 1,
  }]
}

function vault(queries: VaultPayload['queries'] = []): VaultPayload {
  return emptyPayload(owner, '2026-07-01T00:00:00.000Z', queries)
}

function queued(requests: QueueRequest[], from = vault()): VaultPayload {
  return requests.reduce((current, request) => queueMutation(current, request).payload, from)
}

function cancel(current: VaultPayload): VaultPayload {
  return queueMutation(current, { ...OPTION, operation: 'DELETE', payload: {} }).payload
}

async function sent(current: VaultPayload) {
  const send = vi.fn<SendBatch>(async () => [])
  await replayOnce(current, send)
  return send.mock.calls[0]?.[0] ?? []
}

function answer(status: (type: string) => WireResult['status']): SendBatch {
  return async (envelopes) =>
    envelopes.map((envelope) => ({
      clientMutationId: envelope.clientMutationId,
      resourceType: envelope.resourceType,
      operation: envelope.operation,
      status: status(envelope.resourceType),
      clientResourceId: envelope.target.clientResourceId ?? null,
      resourceId: null,
      version: null,
      result: null,
      conflict: null,
      error: null,
    }))
}

async function round(current: VaultPayload, send: SendBatch): Promise<VaultPayload> {
  const claimed = claimBatch(current) ?? current
  return mergeReplay(claimed, claimed, await replayOnce(claimed, send))
}

const optionOf = (current: VaultPayload): OutboxEntry =>
  current.outbox.find((entry) => entry.resourceType === 'PURCHASE_OPTION')!

/** The option sent and never answered, with a price typed after that. */
function sentOption(then: QueueRequest[], exhausted = false): VaultPayload {
  const claimed = claimBatch(queued([OPTION]))!
  return queued(then, {
    ...claimed,
    outbox: claimed.outbox.map((entry) => ({
      ...entry,
      status: 'FAILED_RETRYABLE' as const,
      attemptCount: exhausted ? RETRY_POLICY.maxAttempts : 1,
    })),
  })
}

describe('a saved price moved to a queued option that is cancelled', () => {
  it('is sent still tied to the option the server has it on', async () => {
    const next = cancel(queued([OPTION, EDIT], vault(cached({ purchaseOptionId: 11, version: 2 }))))

    expect((await sent(next))[0].payload).toEqual({
      item: ITEM,
      purchaseOption: { serverId: 11 },
      basePrice: 80,
    })
    expect(next.outbox[0].lastError?.detail).toContain('mantém a opção que já tinha')
  })

  it.each([
    ['the record has no option', cached({ purchaseOptionId: null, version: 2 }), []],
    ['the cached row is of another version', cached({ purchaseOptionId: 11, version: 1 }), []],
    ['nothing is cached', [], []],
    [
      'the old option is queued for deletion',
      cached({ purchaseOptionId: 11, version: 2 }),
      [{
        resourceType: 'PURCHASE_OPTION' as const,
        operation: 'DELETE' as const,
        clientResourceId: '11',
        serverId: 11,
        baseVersion: 0,
        payload: {},
        label: 'Loja A',
      }],
    ],
  ])('is sent without an option when %s, and says so', (_when, queries, before) => {
    const next = cancel(queued([...before, OPTION, EDIT], vault(queries)))

    const edit = next.outbox.find((entry) => entry.resourceType === 'PRICE_SNAPSHOT')!
    expect(edit.payload).toEqual({ item: ITEM, basePrice: 80 })
    expect(edit.lastError?.detail).toContain('o registro ficará sem opção de compra')
  })

  it('stays without an option when the person had cleared it', async () => {
    const cleared = { ...EDIT, payload: { item: ITEM, basePrice: 80 }, dependencies: [] }
    const next = cancel(
      queued([OPTION, EDIT, cleared], vault(cached({ purchaseOptionId: 11, version: 2 }))),
    )

    expect((await sent(next))[0].payload).toEqual({ item: ITEM, basePrice: 80 })
  })
})

describe('a new price on a queued option discarded from the sync page', () => {
  async function expectKept(next: VaultPayload) {
    expect(next.outbox.filter((entry) => entry.clientResourceId === 'price-new'))
      .toMatchObject([UNTIED_NEW])
    expect((await sent(next)).find((envelope) => envelope.resourceType === 'PRICE_SNAPSHOT'))
      .toMatchObject({ operation: 'CREATE', payload: { item: ITEM, basePrice: 70 } })
  }

  it('is sent without the option when the option was never sent', async () => {
    const current = queued([OPTION, NEW_PRICE])

    await expectKept(discardEntry(current, optionOf(current), 'DISCARDED'))
  })

  it('is sent without the option when the refused option is discarded', async () => {
    const current = await round(
      queued([OPTION, NEW_PRICE]),
      answer((type) => (type === 'PURCHASE_OPTION' ? 'REJECTED' : 'DEPENDENCY_MISSING')),
    )

    await expectKept(discardEntry(current, optionOf(current), 'DISCARDED'))
  })

  it('is sent without the option when the option may be on the server', async () => {
    const current = sentOption([NEW_PRICE])

    await expectKept(discardEntry(current, optionOf(current), 'DISCARDED'))
  })

  it('is kept when the unanswered option is taken off the device', async () => {
    const current = sentOption([NEW_PRICE], true)

    await expectKept(removeUnanswered(current, optionOf(current)))
  })

  it('is kept when it was noted without an option and then moved onto it', async () => {
    const plain = { ...NEW_PRICE, payload: { item: ITEM, basePrice: 70 }, dependencies: [] }
    const moved = {
      ...NEW_PRICE,
      operation: 'UPDATE' as const,
      payload: { item: ITEM, purchaseOption: TIE, basePrice: 70 },
    }
    const current = queued([plain, OPTION, moved])

    await expectKept(discardEntry(current, optionOf(current), 'DISCARDED'))
  })

  it('is still removed by cancelling the option from the item page', () => {
    expect(cancel(queued([OPTION, NEW_PRICE])).outbox).toEqual([])
  })
})

/**
 * The server as replay sees it: a mutation id it has applied answers the same
 * again, a reference to what it does not have is a missing dependency, and
 * deleting an option leaves its prices without one.
 */
function fakeServer() {
  type Stored = { id: number; type: string; own: string; option: number | null; basePrice: unknown }
  const receipts = new Map<string, WireResult>()
  const records: Stored[] = []
  let nextId = 100
  const server = {
    refusesOptions: false,
    /** Refuses a new price of 70, for a reason of the price's own. */
    refusesPrices: null as 'REJECTED' | ConflictType | null,
    /** Answers a new option with this conflict, naming no record. */
    optionConflict: null as ConflictType | null,
    records,
    of: (type: string) => records.filter((record) => record.type === type),
    send: (async (envelopes) => envelopes.map(apply)) as SendBatch,
  }
  type Envelope = Parameters<SendBatch>[0][number]
  type Ref = { serverId?: number; clientResourceId?: string } | undefined

  const find = (type: string, ref: Ref) =>
    records.find((record) =>
      record.type === type && (record.id === ref?.serverId || record.own === ref?.clientResourceId))

  function apply(envelope: Envelope): WireResult {
    const { clientMutationId, resourceType, operation, target, payload } = envelope
    const answered = (status: WireResult['status'], resourceId: number | null = null) => ({
      clientMutationId,
      resourceType,
      operation,
      status,
      clientResourceId: target.clientResourceId ?? null,
      resourceId,
      version: status === 'APPLIED' && resourceType !== 'PRICE_SNAPSHOT' ? 0 : null,
      result: null,
      conflict: null,
      error: null,
    })
    const receipt = receipts.get(clientMutationId)
    if (receipt) return { ...receipt, status: 'ALREADY_APPLIED' as const }
    const conflicted = (conflictType: ConflictType) => ({
      ...answered('CONFLICT'),
      conflict: {
        conflictType,
        localBaseVersion: null,
        serverVersion: null,
        serverSnapshot: null,
        resolutionOptions: ['DISCARD_LOCAL' as const],
        detail: 'Conflito.',
      },
    })
    if (resourceType === 'PURCHASE_OPTION' && operation === 'CREATE') {
      if (server.refusesOptions) return answered('REJECTED')
      if (server.optionConflict) return conflicted(server.optionConflict)
    }
    if (resourceType === 'PRICE_SNAPSHOT' && operation === 'CREATE' && payload.basePrice === 70) {
      if (server.refusesPrices === 'REJECTED') return answered('REJECTED')
      if (server.refusesPrices) return conflicted(server.refusesPrices)
    }
    const item = payload.item as Ref
    const option = payload.purchaseOption as Ref
    if (item?.clientResourceId && !find('WISHLIST_ITEM', item)) return answered('DEPENDENCY_MISSING')
    if (option && !find('PURCHASE_OPTION', option)) return answered('DEPENDENCY_MISSING')
    const linked = option ? find('PURCHASE_OPTION', option)!.id : null

    let record = operation === 'CREATE' ? undefined : find(resourceType, target)
    if (operation === 'CREATE') {
      nextId += 1
      record = { id: nextId, type: resourceType, own: target.clientResourceId!, option: linked, basePrice: payload.basePrice }
      records.push(record)
    } else if (!record) {
      return conflicted('REMOTE_DELETED')
    } else if (operation === 'UPDATE') {
      Object.assign(record, { option: linked, basePrice: payload.basePrice })
    } else {
      records.splice(records.indexOf(record), 1)
      for (const other of records) if (other.option === record.id) other.option = null
    }
    const result = answered('APPLIED', record.id)
    receipts.set(clientMutationId, result)
    return result
  }
  return server
}

type FakeServer = ReturnType<typeof fakeServer>

/** One send whose answer is lost: the server got only the types named. */
function lost(current: VaultPayload, server: FakeServer, reached: string[] = []) {
  return round(current, async (envelopes) => {
    await server.send(envelopes.filter((envelope) => reached.includes(envelope.resourceType)), owner.id)
    throw new Error('offline')
  })
}

async function settle(current: VaultPayload, server: FakeServer): Promise<VaultPayload> {
  let next = current
  for (let count = 0; count < 10; count += 1) next = await round(next, server.send)
  return next
}

const discardOption = (current: VaultPayload) =>
  discardEntry(current, optionOf(current), 'DISCARDED')

const pricesIn = (current: VaultPayload) =>
  current.outbox.filter((entry) => entry.resourceType === 'PRICE_SNAPSHOT')

const edited = (basePrice: number): QueueRequest => ({
  ...NEW_PRICE,
  operation: 'UPDATE',
  payload: { item: ITEM, purchaseOption: TIE, basePrice },
})

/** Both sent and not received; the price no longer fits the option's batch. */
async function inALaterBatch(server: FakeServer, reached: string[] = []) {
  const current = await lost(queued([OPTION, NEW_PRICE]), server, reached)
  const fillers = Array.from({ length: REPLAY_BATCH_SIZE - 1 }, (_, index): QueueRequest => ({
    resourceType: 'GOAL',
    operation: 'CREATE',
    clientResourceId: `goal-${index}`,
    baseVersion: null,
    payload: {},
    label: 'Meta',
  }))
  return queued(fillers, {
    ...current,
    outbox: current.outbox.map((entry) =>
      entry.resourceType === 'PRICE_SNAPSHOT'
        ? { ...entry, createdAt: '2999-01-01T00:00:00.000Z' }
        : entry),
  })
}

/** Both sent and not received, in one batch. */
const inTheSameBatch = (server: FakeServer) => lost(queued([OPTION, NEW_PRICE]), server)

/** What "Editar e tentar de novo" does: the same payload, revised, under a new key. */
function revised(current: VaultPayload, basePrice: number): VaultPayload {
  return {
    ...current,
    outbox: current.outbox.map((entry): OutboxEntry =>
      entry.resourceType === 'PRICE_SNAPSHOT'
        ? {
            ...entry,
            clientMutationId: newId(),
            payload: { ...entry.payload, basePrice },
            status: 'PENDING',
            attemptCount: 0,
            nextAttemptAt: null,
            lastError: null,
            conflict: null,
            notOnServer: true,
          }
        : entry),
  }
}

describe('a sent and unanswered new price on a discarded option', () => {
  it.each([
    ['both creations', ['PURCHASE_OPTION', 'PRICE_SNAPSHOT']],
    ['neither creation', []],
    ['the option and not the price', ['PURCHASE_OPTION']],
  ])('is on the server once, without an option, when the server got %s', async (_what, reached) => {
    const server = fakeServer()
    const current = await lost(queued([OPTION, NEW_PRICE]), server, reached)
    const [before] = pricesIn(current)

    const discarded = discardOption(current)

    expect(pricesIn(discarded)).toHaveLength(1)
    expect(pricesIn(discarded)[0]).toMatchObject({
      clientMutationId: before.clientMutationId,
      operation: 'CREATE',
      payload: before.payload,
      dependencies: before.dependencies,
    })
    const done = await settle(discarded, server)
    expect(server.of('PRICE_SNAPSHOT')).toMatchObject([{ option: null, basePrice: 70 }])
    expect(server.of('PURCHASE_OPTION')).toEqual([])
    expect(done.outbox).toEqual([])
  })

  it.each([
    ['both creations', ['PURCHASE_OPTION', 'PRICE_SNAPSHOT']],
    ['neither creation', []],
  ])('keeps a queued edit of it when the server got %s', async (_what, reached) => {
    const server = fakeServer()
    const current = queued([edited(60)], await lost(queued([OPTION, NEW_PRICE]), server, reached))

    const done = await settle(discardOption(current), server)

    expect(server.of('PRICE_SNAPSHOT')).toMatchObject([{ option: null, basePrice: 60 }])
    expect(server.of('PURCHASE_OPTION')).toEqual([])
    expect(done.outbox).toEqual([])
  })

  it('leaves a second price that was never sent untied, as before', async () => {
    const server = fakeServer()
    const second = { ...NEW_PRICE, clientResourceId: 'price-two' }
    const current = queued([second], await lost(queued([OPTION, NEW_PRICE]), server))

    const discarded = discardOption(current)

    expect(discarded.outbox.filter((entry) => entry.clientResourceId === 'price-two'))
      .toMatchObject([UNTIED_NEW])
    await settle(discarded, server)
    expect(server.of('PRICE_SNAPSHOT').map((price) => [price.own, price.option]).sort())
      .toEqual([['price-new', null], ['price-two', null]])
  })

  it('is not brought back when the person had deleted it', async () => {
    const server = fakeServer()
    const sentBoth = await lost(
      queued([OPTION, NEW_PRICE]), server, ['PURCHASE_OPTION', 'PRICE_SNAPSHOT'],
    )
    const deleted = queued([{ ...NEW_PRICE, operation: 'DELETE', payload: {} }], sentBoth)

    const done = await settle(discardOption(deleted), server)

    expect(server.records).toEqual([])
    expect(done.outbox).toEqual([])
  })

  it('is on the server once when its item is still queued too', async () => {
    const server = fakeServer()
    const item = { clientResourceId: 'item-x' }
    const current = await lost(queued([
      {
        resourceType: 'WISHLIST_ITEM',
        operation: 'CREATE',
        clientResourceId: 'item-x',
        baseVersion: null,
        payload: { name: 'Câmera' },
        label: 'Câmera',
      },
      { ...OPTION, payload: { item, merchant: 'Loja B' }, dependencies: ['item-x'] },
      {
        ...NEW_PRICE,
        payload: { item, purchaseOption: TIE, basePrice: 70 },
        dependencies: ['item-x', 'option-b'],
      },
    ]), server)

    const done = await settle(discardOption(current), server)

    expect(server.of('WISHLIST_ITEM')).toHaveLength(1)
    expect(server.of('PRICE_SNAPSHOT')).toMatchObject([{ option: null }])
    expect(server.of('PURCHASE_OPTION')).toEqual([])
    expect(done.outbox).toEqual([])
  })

  it('is deleted, as asked, by cancelling the option from the item page', async () => {
    const server = fakeServer()
    const current = await lost(
      queued([OPTION, NEW_PRICE]), server, ['PURCHASE_OPTION', 'PRICE_SNAPSHOT'],
    )

    const cancelled = cancel(current)

    expect(pricesIn(cancelled).map((entry) => entry.operation)).toEqual(['CREATE', 'DELETE'])
    const done = await settle(cancelled, server)
    expect(server.records).toEqual([])
    expect(done.outbox).toEqual([])
  })
})

describe('an unanswered new price whose option is refused when resent', () => {
  async function apart(server: FakeServer) {
    server.refusesOptions = true
    return inALaterBatch(server)
  }

  async function together(server: FakeServer) {
    server.refusesOptions = true
    return inTheSameBatch(server)
  }

  it.each([['in the same batch', together], ['in a later batch', apart]])(
    'is sent without it when the price is %s',
    async (_where, arrange) => {
      const server = fakeServer()

      const done = await settle(discardOption(await arrange(server)), server)

      expect(server.of('PRICE_SNAPSHOT')).toMatchObject([{ option: null, basePrice: 70 }])
      expect(pricesIn(done)).toEqual([])
      expect(done.outbox).toEqual([])
    },
  )

  it.each([['in the same batch', together], ['in a later batch', apart]])(
    'takes its queued edit along when the price is %s',
    async (_where, arrange) => {
      const server = fakeServer()

      const done = await settle(discardOption(queued([edited(60)], await arrange(server))), server)

      expect(server.of('PRICE_SNAPSHOT')).toMatchObject([{ option: null, basePrice: 60 }])
      expect(done.outbox).toEqual([])
    },
  )

  it.each([['in the same batch', together], ['in a later batch', apart]])(
    'stays deleted when the person had deleted a price %s',
    async (_where, arrange) => {
      const server = fakeServer()
      const gone: QueueRequest = { ...NEW_PRICE, operation: 'DELETE', payload: {} }

      const done = await settle(cancel(queued([gone], await arrange(server))), server)

      expect(server.of('PRICE_SNAPSHOT')).toEqual([])
      expect(done.outbox).toEqual([])
    },
  )

  it('is untied when the refused option is discarded after its answer', async () => {
    const server = fakeServer()
    const refused = await round(await apart(server), server.send)
    expect(optionOf(refused).status).toBe('FAILED_PERMANENT')
    expect(pricesIn(refused)).toMatchObject([{ status: 'FAILED_RETRYABLE' }])

    const done = await settle(discardOption(refused), server)

    expect(server.of('PRICE_SNAPSHOT')).toMatchObject([{ option: null }])
    expect(done.outbox).toEqual([])
  })

  it('takes its edit along when both were left blocked before the discard', async () => {
    const server = fakeServer()
    const blocked = await settle(queued([edited(60)], await apart(server)), server)
    expect(pricesIn(blocked).map((entry) => entry.status)).toEqual(['BLOCKED', 'BLOCKED'])

    const done = await settle(discardOption(blocked), server)

    expect(server.of('PRICE_SNAPSHOT')).toMatchObject([{ option: null, basePrice: 60 }])
    expect(done.outbox).toEqual([])
  })

  it('keeps its key when the refusal leaves open that the option was applied', async () => {
    const current = await lost(queued([OPTION, NEW_PRICE]), fakeServer())
    const [before] = pricesIn(current)
    const reused: VaultPayload = {
      ...current,
      outbox: current.outbox.map((entry) =>
        entry.resourceType === 'PURCHASE_OPTION'
          ? {
              ...entry,
              status: 'CONFLICT',
              conflict: {
                conflictType: 'IDEMPOTENCY_KEY_REUSED',
                localBaseVersion: null,
                serverVersion: null,
                serverSnapshot: null,
                resolutionOptions: ['DISCARD_LOCAL'],
                detail: 'Chave já usada.',
              },
            }
          : entry),
    }

    expect(pricesIn(discardOption(reused))[0].clientMutationId).toBe(before.clientMutationId)
  })
})

describe('a kept price refused for its own reason once the option was created', () => {
  const refusals = [
    ['REJECTED', 'FAILED_PERMANENT', 'in the same batch', inTheSameBatch],
    ['REJECTED', 'FAILED_PERMANENT', 'in a later batch', inALaterBatch],
    ['BASE_CURRENCY_CHANGED', 'CONFLICT', 'in the same batch', inTheSameBatch],
    ['BASE_CURRENCY_CHANGED', 'CONFLICT', 'in a later batch', inALaterBatch],
  ] as const

  it.each(refusals)(
    'stops naming the deleted option when answered %s (%s), %s, and then goes through',
    async (answer, status, _where, arrange) => {
      const server = fakeServer()
      server.refusesPrices = answer
      const current = await arrange(server)
      const [before] = pricesIn(current)

      const refused = await settle(discardOption(current), server)

      expect(server.of('PURCHASE_OPTION')).toEqual([])
      const [price] = pricesIn(refused)
      expect(price).toMatchObject({
        status,
        dependencies: [],
        lastError: { code: 'SYNC_LINK_REMOVED' },
      })
      expect(price.payload).toEqual({ item: ITEM, basePrice: 70 })
      expect(price.clientMutationId).not.toBe(before.clientMutationId)

      const done = await settle(revised(refused, 80), server)

      expect(server.of('PRICE_SNAPSHOT')).toMatchObject([{ option: null, basePrice: 80 }])
      expect(done.outbox).toEqual([])
    },
  )

  /** The option is created and the price, sent with it, gets no answer. */
  async function optionOnlyAnswered(server: FakeServer) {
    const discarded = discardOption(await inTheSameBatch(server))
    return round(discarded, async (envelopes) =>
      server.send(envelopes.filter((envelope) => envelope.resourceType === 'PURCHASE_OPTION'), owner.id))
  }

  it('is not untied while unanswered, even with the deletion applied', async () => {
    const server = fakeServer()
    const current = await optionOnlyAnswered(server)
    const [before] = pricesIn(current)

    const answeredDeletion = await round(current, async (envelopes) =>
      (await server.send(envelopes, owner.id)).filter((result) => result.resourceType === 'PURCHASE_OPTION'))

    expect(server.of('PURCHASE_OPTION')).toEqual([])
    expect(pricesIn(answeredDeletion)).toMatchObject([{
      clientMutationId: before.clientMutationId,
      payload: before.payload,
    }])
    const done = await settle(answeredDeletion, server)
    expect(server.of('PRICE_SNAPSHOT')).toHaveLength(1)
    expect(done.outbox).toEqual([])
  })

  it('is untied when the answers to it and the deletion were lost together', async () => {
    const server = fakeServer()
    const current = await optionOnlyAnswered(server)
    server.refusesPrices = 'REJECTED'
    const both = ['PRICE_SNAPSHOT', 'PURCHASE_OPTION']

    const done = await settle(await lost(current, server, both), server)

    const [price] = pricesIn(done)
    expect(price.dependencies).toEqual([])
    expect(price.payload).toEqual({ item: ITEM, basePrice: 70 })
  })

  it('keeps its key when its own refusal leaves open that it was applied', async () => {
    const server = fakeServer()
    server.refusesPrices = 'IDEMPOTENCY_KEY_REUSED'
    const current = await inTheSameBatch(server)
    const [before] = pricesIn(current)

    const done = await settle(discardOption(current), server)

    expect(server.of('PURCHASE_OPTION')).toEqual([])
    expect(pricesIn(done)).toMatchObject([{
      clientMutationId: before.clientMutationId,
      payload: before.payload,
    }])
  })
})

describe('an option answered "already exists" without saying which record', () => {
  /** The server has the option, sent once under a key this device no longer uses. */
  function holding(conflict: ConflictType = 'RESOURCE_ALREADY_EXISTS') {
    const server = fakeServer()
    server.optionConflict = conflict
    server.records.push(
      { id: 50, type: 'PURCHASE_OPTION', own: 'option-b', option: null, basePrice: undefined },
    )
    return server
  }

  it.each([
    ['does not have it yet', []],
    ['already has it', ['PRICE_SNAPSHOT']],
  ])('lets a later price through before the deletion when the server %s', async (_has, reached) => {
    const server = holding()

    const done = await settle(discardOption(await inALaterBatch(server, reached)), server)

    expect(server.of('PRICE_SNAPSHOT')).toMatchObject([{ option: null, basePrice: 70 }])
    expect(server.of('PURCHASE_OPTION')).toEqual([])
    expect(done.outbox).toEqual([])
  })

  it('lets a deleted later price be deleted', async () => {
    const server = holding()
    const gone: QueueRequest = { ...NEW_PRICE, operation: 'DELETE', payload: {} }
    const current = queued([gone], await inALaterBatch(server))

    const done = await settle(discardOption(current), server)

    expect(server.records.filter((record) => record.type !== 'GOAL')).toEqual([])
    expect(done.outbox).toEqual([])
  })

  it('unties a later price when the option turns out to be gone', async () => {
    const server = fakeServer()
    server.optionConflict = 'RESOURCE_ALREADY_EXISTS'

    const done = await settle(discardOption(await inALaterBatch(server)), server)

    expect(server.of('PRICE_SNAPSHOT')).toMatchObject([{ option: null }])
    expect(done.outbox).toEqual([])
  })

  it.each(['RESOURCE_ALREADY_EXISTS', 'IDEMPOTENCY_KEY_REUSED'] as const)(
    'asks a later sent price again while the option waits in conflict (%s)',
    async (conflict) => {
      const server = holding(conflict)

      const done = await settle(await inALaterBatch(server), server)

      expect(server.of('PRICE_SNAPSHOT')).toMatchObject([{ option: 50 }])
      expect(done.outbox).toMatchObject([
        { resourceType: 'PURCHASE_OPTION', status: 'CONFLICT' },
      ])
    },
  )

  it.each(['RESOURCE_ALREADY_EXISTS', 'IDEMPOTENCY_KEY_REUSED'] as const)(
    'asks a later sent price again when the conflicted option was discarded first (%s)',
    async (conflict) => {
      const server = holding(conflict)
      const answered = await round(await inALaterBatch(server), server.send)
      expect(pricesIn(answered)).toMatchObject([{ status: 'FAILED_RETRYABLE' }])

      const done = await settle(discardOption(answered), server)

      expect(server.of('PRICE_SNAPSHOT')).toMatchObject([{ option: 50 }])
      expect(done.outbox).toEqual([])
    },
  )

  it.each([
    ['', []],
    [', with its queued edit', [edited(60)]],
  ])('unties a later price when the option discarded first is gone%s', async (_with, then) => {
    const server = fakeServer()
    server.optionConflict = 'RESOURCE_ALREADY_EXISTS'
    const answered = await round(queued(then, await inALaterBatch(server)), server.send)

    const done = await settle(discardOption(answered), server)

    expect(server.of('PRICE_SNAPSHOT'))
      .toMatchObject([{ option: null, basePrice: then.length === 0 ? 70 : 60 }])
    expect(done.outbox).toEqual([])
  })

  it('leaves a never-sent price waiting for the decision on the option', async () => {
    const server = holding()
    const current = await round(queued([OPTION]), server.send)

    const done = await settle(queued([NEW_PRICE], current), server)

    expect(server.of('PRICE_SNAPSHOT')).toEqual([])
    expect(pricesIn(done)).toMatchObject([{ status: 'BLOCKED', dependencies: ['option-b'] }])
  })
})

describe('any order of sending, losing answers and discarding the option', () => {
  /** A small seeded generator, so a failing run can be repeated. */
  function seeded(seed: number) {
    let state = seed
    return (below: number) => {
      state = (state * 48271) % 2147483647
      return state % below
    }
  }

  it('leaves every typed price on the server exactly once', async () => {
    for (let seed = 1; seed <= 150; seed += 1) {
      const next = seeded(seed * 7919)
      const server = fakeServer()
      server.refusesOptions = next(4) === 0
      let current = queued([OPTION, NEW_PRICE])
      const typed = ['price-new']
      let discarded = false
      for (let step = 0; step < 8; step += 1) {
        const act = next(5)
        if (act === 0) {
          // The server got the first so many of the batch.
          const got = next(3)
          current = await round(current, async (envelopes) => {
            await server.send(envelopes.slice(0, got), owner.id)
            throw new Error('offline')
          })
        } else if (act === 1) {
          current = await round(current, server.send)
        } else if (act === 2 && !discarded) {
          const own = `price-${step}`
          typed.push(own)
          current = queued([{ ...NEW_PRICE, clientResourceId: own }], current)
        } else if (act === 3) {
          const clientResourceId = typed[next(typed.length)]
          const change = discarded
            ? { ...edited(step), clientResourceId, payload: { item: ITEM, basePrice: step }, dependencies: [] }
            : { ...edited(step), clientResourceId }
          current = queued([change], current)
        } else if (act === 4 && !discarded && optionOf(current)) {
          current = discardOption(current)
          discarded = true
          expect(
            pricesIn(current).filter((entry) => entry.operation === 'DELETE'),
            `seed ${seed}`,
          ).toEqual([])
        }
      }
      current = await settle(current, server)
      if (!discarded && optionOf(current)) current = await settle(discardOption(current), server)

      expect(server.of('PRICE_SNAPSHOT').map((price) => price.own).sort(), `seed ${seed}`)
        .toEqual([...typed].sort())
      expect(current.outbox, `seed ${seed}`).toEqual([])
    }
  })
})

describe('an option discarded while its batch is out, then refused whole', () => {
  const refusals = [
    ['the session ended', new ApiError(401, 'Unauthorized', 'Sessão encerrada.')],
    [
      'another account is signed in',
      new ApiError(409, 'Conflict', 'Outra conta.', 'SYNC_ACCOUNT_MISMATCH'),
    ],
  ] as const

  /** What the app does: the discard lands during the send, the marks are then taken back. */
  async function refusedWhole(refusal: ApiError, during: (claimed: VaultPayload) => VaultPayload) {
    const before = queued([OPTION, NEW_PRICE])
    const claimed = claimBatch(before)!
    await expect(replayOnce(claimed, async () => Promise.reject(refusal))).rejects.toBe(refusal)
    return releaseClaim(during(claimed), before)!
  }

  async function expectPriceSent(next: VaultPayload) {
    expect(pricesIn(next)).toMatchObject([UNTIED_NEW])
    expect((await sent(claimBatch(next) ?? next)).map((envelope) => envelope.resourceType))
      .toEqual(['PRICE_SNAPSHOT'])
  }

  it.each(refusals)('sends the price without it when %s', async (_why, refusal) => {
    await expectPriceSent(await refusedWhole(refusal, discardOption))
  })

  it.each(refusals)('control: the same when discarded after the release, %s', async (_why, refusal) => {
    const released = await refusedWhole(refusal, (claimed) => claimed)

    await expectPriceSent(discardOption(released))
  })

  it('leaves the price tied to an option that stays queued', async () => {
    const released = await refusedWhole(refusals[0][1], (claimed) => claimed)

    expect(pricesIn(released)).toMatchObject([{ dependencies: ['option-b'] }])
  })
})

describe('a refused new price with a queued edit onto a queued option', () => {
  it('is not sent before the option exists', async () => {
    const plain = { ...NEW_PRICE, payload: { item: ITEM, basePrice: 70 }, dependencies: [] }
    const claimed = claimBatch(queued([plain]))!
    // The option and the edit are queued while the creation is on its way.
    const current = queued(
      [OPTION, {
        ...NEW_PRICE,
        operation: 'UPDATE',
        payload: { item: ITEM, purchaseOption: TIE, basePrice: 60 },
      }],
      claimed,
    )
    const outcome = await replayOnce(claimed, answer(() => 'REJECTED'))

    const next = mergeReplay(current, claimed, outcome)

    const price = next.outbox.find((entry) => entry.resourceType === 'PRICE_SNAPSHOT')!
    expect(price).toMatchObject({ operation: 'CREATE', dependencies: ['option-b'] })
    expect((await sent(next)).map((envelope) => envelope.resourceType))
      .toEqual(['PURCHASE_OPTION', 'PRICE_SNAPSHOT'])
  })
})
