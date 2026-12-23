import { describe, expect, it, vi } from 'vitest'
import { emptyPayload, type VaultPayload } from '../vaultCrypto'
import { fakeServer, type FakeServer } from './fakeServer'
import {
  discardEntry,
  orderForReplay,
  queueMutation,
  QueueRejectedError,
  reviseQueued,
  sameResource,
  type QueueRequest,
} from './queue'
import { claimBatch, mergeReplay, replayOnce, type SendBatch } from './replay'
import { newId, type OutboxEntry, type OutboxStatus, type SyncResourceType } from './types'

/** A change whose record's creation is still queued is neither sent nor dropped before it. */

const owner = { id: 1, displayName: 'Dona', email: 'owner@example.test' }
const ITEM = { serverId: 3 }

function vault(): VaultPayload {
  return emptyPayload(owner, '2026-07-01T00:00:00.000Z', [])
}

function queued(requests: QueueRequest[], from = vault()): VaultPayload {
  return requests.reduce((current, request) => queueMutation(current, request).payload, from)
}

function option(own = 'option-b', basePrice = 10): QueueRequest {
  return {
    resourceType: 'PURCHASE_OPTION',
    operation: 'CREATE',
    clientResourceId: own,
    baseVersion: null,
    payload: { item: ITEM, merchant: own, basePrice },
    label: own,
  }
}

/** A new price; `on` is the queued option it names, null for none. */
function price(basePrice: number, on: string | null = 'option-b', own = 'price-new'): QueueRequest {
  return {
    resourceType: 'PRICE_SNAPSHOT',
    operation: 'CREATE',
    clientResourceId: own,
    baseVersion: null,
    payload: { item: ITEM, ...(on ? { purchaseOption: { clientResourceId: on } } : {}), basePrice },
    dependencies: on ? [on] : [],
    label: own,
  }
}

const edit = (basePrice: number, on: string | null = null, own = 'price-new'): QueueRequest => ({
  ...price(basePrice, on, own),
  operation: 'UPDATE',
})

const removal = (own = 'price-new'): QueueRequest => ({
  ...price(0, null, own),
  operation: 'DELETE',
  payload: {},
})

/** Every change handed to the transport while its record's creation was still queued. */
let early: string[] = []

async function round(current: VaultPayload, send: SendBatch): Promise<VaultPayload> {
  const claimed = claimBatch(current) ?? current
  const watched: SendBatch = (envelopes) => {
    for (const envelope of envelopes) {
      const entry = claimed.outbox.find((one) => one.clientMutationId === envelope.clientMutationId)!
      const creating = claimed.outbox.some(
        (one) => one !== entry && one.operation === 'CREATE' && sameResource(one, entry),
      )
      if (creating) early.push(`${entry.operation} ${entry.resourceType} ${entry.clientResourceId}`)
    }
    return send(envelopes)
  }
  return mergeReplay(claimed, claimed, await replayOnce(claimed, watched))
}

/** One send whose answer is lost: the server got only the types named. */
function lost(current: VaultPayload, server: FakeServer, reached: SyncResourceType[] = []) {
  return round(current, async (envelopes) => {
    await server.send(envelopes.filter((envelope) => reached.includes(envelope.resourceType)))
    throw new Error('offline')
  })
}

/** The server gets the whole batch; only the answers about `heard` come back. */
function partly(current: VaultPayload, server: FakeServer, heard: SyncResourceType) {
  return round(current, async (envelopes) =>
    (await server.send(envelopes)).filter((result) => result.resourceType === heard))
}

async function settle(current: VaultPayload, server: FakeServer): Promise<VaultPayload> {
  let next = current
  for (let count = 0; count < 10; count += 1) {
    next = await round(next, server.send)
    if (orderForReplay(next.outbox, next.resourceMappings).ready.length === 0) break
  }
  return next
}

/** "Descartar" on a queued option creation, when there is one. */
function discardOption(current: VaultPayload, own?: string): VaultPayload {
  const entry = current.outbox.find(
    (one) =>
      one.resourceType === 'PURCHASE_OPTION'
      && one.operation === 'CREATE'
      && (own === undefined || one.clientResourceId === own),
  )
  return entry ? discardEntry(current, entry, 'DISCARDED') : current
}

/** "Descartar minha alteração", the only way out of "no longer on the server". */
function dropConflicts(current: VaultPayload): VaultPayload {
  return current.outbox
    .filter((entry) => entry.status === 'CONFLICT')
    .reduce((next, entry) => discardEntry(next, entry, 'DISCARDED'), current)
}

/** "Tentar novamente" on one row, as the provider does it. */
function retry(current: VaultPayload, wanted: (entry: OutboxEntry) => boolean): VaultPayload {
  return {
    ...current,
    outbox: current.outbox.map((entry): OutboxEntry =>
      wanted(entry) && (entry.status === 'BLOCKED' || entry.status === 'FAILED_RETRYABLE')
        ? {
            ...entry,
            ...(entry.status === 'BLOCKED' ? { notOnServer: true as const } : {}),
            status: 'PENDING',
            nextAttemptAt: null,
            lastError: null,
          }
        : entry),
  }
}

/** "Editar e tentar de novo": the revised payload, under a new key. */
function revise(current: VaultPayload, target: OutboxEntry, change: object = {}): VaultPayload {
  return {
    ...current,
    outbox: current.outbox.map((entry): OutboxEntry =>
      entry === target
        ? {
            ...entry,
            clientMutationId: newId(),
            payload: { ...entry.payload, ...change },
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

/** "Aplicar minha alteração", as the provider does it. */
function applyLocal(current: VaultPayload, target: OutboxEntry): VaultPayload {
  return {
    ...current,
    outbox: current.outbox.map((entry): OutboxEntry =>
      entry.clientMutationId === target.clientMutationId
        ? {
            ...entry,
            clientMutationId: newId(),
            baseVersion: entry.conflict?.serverVersion ?? entry.baseVersion,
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

const pricesOn = (server: FakeServer) => server.of('PRICE_SNAPSHOT').map((one) => one.basePrice)

/** The app closed and opened again. */
const reload = (current: VaultPayload) => JSON.parse(JSON.stringify(current)) as VaultPayload

/**
 * A new option and a new price on it, sent and not answered. On the resend the
 * option is refused and the answer about the price is lost again.
 */
async function refusedOnResend(server: FakeServer, kept: (v: VaultPayload) => VaultPayload) {
  early = []
  const first = kept(await lost(queued([option(), price(1)]), server))
  server.refusesOptions = true
  return kept(await partly(first, server, 'PURCHASE_OPTION'))
}

describe.each([
  ['with the app open', (current: VaultPayload) => current],
  ['with the app reopened between steps', reload],
])('a price edited after its option was refused, %s', (_how, kept) => {
  async function discardAndSend(current: VaultPayload, server: FakeServer) {
    const unanswerable = kept(dropConflicts(current))
    return settle(kept(discardOption(unanswerable)), server)
  }

  it('is on the server once, with the typed value', async () => {
    const server = fakeServer()
    const edited = kept(queued([edit(2)], await refusedOnResend(server, kept)))

    const waiting = kept(await settle(edited, server))

    const done = await discardAndSend(waiting, server)

    expect(pricesOn(server)).toEqual([2])
    expect(done.outbox).toEqual([])
    expect(early).toEqual([])
    expect(waiting.outbox.filter((entry) => entry.resourceType === 'PRICE_SNAPSHOT'))
      .toMatchObject([{ operation: 'CREATE' }, { operation: 'UPDATE', status: 'PENDING' }])
  })

  it('keeps the last of two edits', async () => {
    const server = fakeServer()
    let current = kept(queued([edit(2)], await refusedOnResend(server, kept)))
    current = kept(await settle(current, server))
    current = kept(queued([edit(3)], current))
    current = kept(await settle(current, server))

    const done = await discardAndSend(current, server)

    expect(pricesOn(server)).toEqual([3])
    expect(done.outbox).toEqual([])
    expect(early).toEqual([])
  })

  it('stays deleted when the edit is a deletion', async () => {
    const server = fakeServer()
    let current = kept(queued([removal()], await refusedOnResend(server, kept)))
    current = kept(await settle(current, server))

    const done = await discardAndSend(current, server)

    expect(pricesOn(server)).toEqual([])
    expect(done.outbox).toEqual([])
    expect(early).toEqual([])
  })

  it('shows the refusal and what was typed when the price is refused for good', async () => {
    const server = fakeServer()
    let current = kept(queued([edit(2)], await refusedOnResend(server, kept)))
    current = kept(await settle(current, server))
    server.refuses = (envelope) => envelope.resourceType === 'PRICE_SNAPSHOT'

    const done = kept(await discardAndSend(current, server))

    expect(done.outbox).toMatchObject([{
      resourceType: 'PRICE_SNAPSHOT',
      operation: 'CREATE',
      status: 'FAILED_PERMANENT',
      payload: { basePrice: 2 },
      lastError: { code: 'SYNC_REJECTED' },
    }])
    expect(early).toEqual([])
  })
})

describe('a price edited after the first send reached the server', () => {
  it.each(['PURCHASE_OPTION', 'PRICE_SNAPSHOT', 'none'] as const)(
    'is on the server once, with the typed value, when the resend answers: %s',
    async (heard) => {
      early = []
      const server = fakeServer()
      let current = await lost(
        queued([option(), price(1)]), server, ['PURCHASE_OPTION', 'PRICE_SNAPSHOT'],
      )
      server.refusesOptions = true
      current = heard === 'none'
        ? await lost(current, server)
        : await partly(current, server, heard)

      current = await settle(queued([edit(2)], current), server)
      const done = await settle(discardOption(current), server)

      expect(pricesOn(server)).toEqual([2])
      expect(done.outbox).toEqual([])
      expect(early).toEqual([])
    },
  )
})

describe('a price deleted before its creation was answered', () => {
  it('stays deleted when its still unanswered option is then discarded', async () => {
    early = []
    const server = fakeServer()
    let current = await lost(
      queued([option(), price(1)]), server, ['PURCHASE_OPTION', 'PRICE_SNAPSHOT'],
    )
    current = queued([removal()], current)
    current = await partly(current, server, 'PRICE_SNAPSHOT')

    const done = await settle(discardOption(current), server)

    expect(pricesOn(server)).toEqual([])
    expect(done.outbox).toEqual([])
    expect(early).toEqual([])
  })
})

describe('a saved price moved to a queued option that is then refused', () => {
  it.each([
    ['a later edit', edit(3), [3]],
    ['a later deletion', removal(), []],
  ])('is not overtaken by %s', async (_what, later, expected) => {
    early = []
    const server = fakeServer()
    let current = await settle(queued([price(1, null)]), server)
    current = await lost(queued([option(), edit(2, 'option-b')], current), server)
    current = queued([later], current)
    server.refusesOptions = true
    current = await settle(await partly(current, server, 'PURCHASE_OPTION'), server)

    const done = await settle(discardOption(current), server)

    expect(pricesOn(server)).toEqual(expected)
    expect(done.outbox).toEqual([])
  })
})

describe('an option edited after its item was refused', () => {
  const item: QueueRequest = {
    resourceType: 'WISHLIST_ITEM',
    operation: 'CREATE',
    clientResourceId: 'item-x',
    baseVersion: null,
    payload: { name: 'Câmera' },
    label: 'Câmera',
  }
  const child = (basePrice: number): QueueRequest => ({
    ...option('option-b', basePrice),
    payload: { item: { clientResourceId: 'item-x' }, basePrice },
    dependencies: ['item-x'],
  })

  it('waits for the option to be created, and ends with the typed value', async () => {
    early = []
    const server = fakeServer()
    server.refuses = (envelope) => envelope.payload.name === 'Câmera'
    let current = await lost(queued([item, child(1)]), server)
    current = await partly(current, server, 'WISHLIST_ITEM')
    current = await settle(queued([{ ...child(2), operation: 'UPDATE' }], current), server)

    // "Tentar novamente" on the edit's row alone, once the item was corrected.
    const refused = current.outbox.find((entry) => entry.resourceType === 'WISHLIST_ITEM')!
    current = await settle(revise(current, refused, { name: 'Câmera nova' }), server)
    current = await settle(retry(current, (entry) => entry.operation === 'UPDATE'), server)

    expect(early).toEqual([])
    expect(current.outbox.filter((entry) => entry.resourceType === 'PURCHASE_OPTION'))
      .toHaveLength(2)

    const done = await settle(retry(current, (entry) => entry.operation === 'CREATE'), server)

    expect(server.of('PURCHASE_OPTION').map((one) => one.basePrice)).toEqual([2])
    expect(done.outbox).toEqual([])
    expect(early).toEqual([])
  })
})

const TYPES: SyncResourceType[] = [
  'TRANSACTION', 'BUDGET', 'GOAL', 'WISHLIST_ITEM', 'PURCHASE_OPTION', 'PRICE_SNAPSHOT',
]

function record(resourceType: SyncResourceType, basePrice: number): QueueRequest {
  return {
    resourceType,
    operation: 'CREATE',
    clientResourceId: 'record-1',
    baseVersion: null,
    payload: { basePrice },
    label: 'Registro',
  }
}

/** The states a queued creation can be left in with a later change behind it. */
const STATES: OutboxStatus[] = ['BLOCKED', 'FAILED_PERMANENT', 'CONFLICT', 'FAILED_RETRYABLE']

describe.each(TYPES)('a change behind a queued creation of %s', (resourceType) => {
  const changes: [string, QueueRequest][] = [
    ['an edit', { ...record(resourceType, 2), operation: 'UPDATE' }],
    ['a deletion', { ...record(resourceType, 2), operation: 'DELETE', payload: {} }],
  ]

  it.each(changes.flatMap(([what, change]) => STATES.map((status) => [what, status, change] as const)))(
    'is not sent nor dropped: %s, creation %s',
    async (_what, status, change) => {
      early = []
      const claimed = claimBatch(queued([record(resourceType, 1)]))!
      const behind = queued([change], claimed)
      const stuck: VaultPayload = {
        ...behind,
        outbox: behind.outbox.map((entry) =>
          entry.operation === 'CREATE' ? { ...entry, status, nextAttemptAt: null } : entry),
      }
      const server = fakeServer()
      server.refuses = (envelope) => envelope.operation === 'CREATE'

      const next = await round(stuck, async (envelopes) => {
        if (envelopes.some((envelope) => envelope.operation !== 'CREATE')) {
          return server.send(envelopes)
        }
        throw new Error('offline')
      })

      expect(early).toEqual([])
      expect(next.outbox.map((entry) => entry.operation)).toEqual(['CREATE', change.operation])
    },
  )

  it('reaches the server after the creation whose answer was lost', async () => {
    early = []
    const server = fakeServer()
    let current = await lost(queued([record(resourceType, 1)]), server, [resourceType])
    current = queued([{ ...record(resourceType, 2), operation: 'UPDATE' }], current)

    const done = await settle(reload(current), server)

    expect(server.records.map((one) => one.basePrice)).toEqual([2])
    expect(done.outbox).toEqual([])
    expect(early).toEqual([])
  })
})

describe('the order of two changes of one saved record', () => {
  const saved = (basePrice: number, on: string | null = null): QueueRequest => ({
    ...edit(basePrice, on, '9'),
    serverId: 9,
    baseVersion: 0,
  })
  /** The earlier one sent and unanswered, the later one queued behind it. */
  function two(): VaultPayload {
    const claimed = claimBatch(queued([saved(2, 'option-b')], queued([option()])))!
    return queued([saved(3)], claimed)
  }
  const withFirst = (current: VaultPayload, change: Partial<OutboxEntry>): VaultPayload => ({
    ...current,
    outbox: current.outbox.map((entry) =>
      entry.payload.basePrice === 2 ? { ...entry, ...change } : entry),
  })
  const first = (current: VaultPayload) =>
    current.outbox.find((entry) => entry.payload.basePrice === 2)!

  it.each([
    ['"Tentar novamente" on a blocked one', (current: VaultPayload) =>
      retry(withFirst(current, { status: 'BLOCKED' }), (entry) => entry.payload.basePrice === 2)],
    ['"Tentar novamente" on an unanswered one', (current: VaultPayload) =>
      retry(
        withFirst(current, { status: 'FAILED_RETRYABLE' }),
        (entry) => entry.payload.basePrice === 2,
      )],
    ['a revision or "Aplicar minha alteração"', (current: VaultPayload) =>
      revise(current, first(current))],
  ])('is kept after %s', (_what, requeue) => {
    // Its option is refused, so the earlier one cannot be sent yet.
    const current = requeue(two())
    const refused: VaultPayload = {
      ...current,
      outbox: current.outbox.map((entry) =>
        entry.resourceType === 'PURCHASE_OPTION'
          ? { ...entry, status: 'FAILED_PERMANENT' }
          : entry),
    }

    expect(orderForReplay(refused.outbox, refused.resourceMappings).ready).toEqual([])
  })

  it('does not lift an earlier change to the version a later one made', async () => {
    const conflicted = withFirst(two(), { status: 'CONFLICT' })
    const sent = claimBatch(conflicted)!
    const outcome = await replayOnce(sent, async (envelopes) =>
      envelopes
        .filter((envelope) => envelope.payload.basePrice === 3)
        .map((envelope) => ({
          clientMutationId: envelope.clientMutationId,
          resourceType: envelope.resourceType,
          operation: envelope.operation,
          status: 'APPLIED' as const,
          clientResourceId: null,
          resourceId: 9,
          version: 1,
          result: null,
          conflict: null,
          error: null,
        })))
    // The older one is re-queued while the later one is on its way.
    const meanwhile = revise(sent, first(sent))

    const merged = mergeReplay(meanwhile, sent, outcome)

    expect(first(merged).baseVersion).toBe(0)
  })
})

describe('discarding a creation the server cannot have', () => {
  it.each([
    ['an edit', edit(2)],
    ['a deletion', removal()],
  ])('discards %s waiting behind it too', async (_what, later) => {
    const claimed = claimBatch(queued([price(1, null)]))!
    const behind = queued([later], claimed)
    const blocked: VaultPayload = {
      ...behind,
      outbox: behind.outbox.map((entry) =>
        entry.operation === 'CREATE' ? { ...entry, status: 'BLOCKED' } : entry),
    }

    const next = discardEntry(blocked, blocked.outbox[0], 'DISCARDED')

    expect(next.outbox).toEqual([])
    expect(next.syncHistory).toHaveLength(2)
  })

  it('keeps what waits behind a creation that may be there', () => {
    const behind = queued([edit(2)], claimBatch(queued([price(1, null)]))!)
    const reused: VaultPayload = {
      ...behind,
      outbox: behind.outbox.map((entry) =>
        entry.operation === 'CREATE'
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

    expect(discardEntry(reused, reused.outbox[0], 'DISCARDED').outbox).toHaveLength(1)
  })
})

describe('a change that names an option already discarded', () => {
  /** The option refused and discarded; the price it had is untied. */
  async function discarded(server: FakeServer) {
    server.refusesOptions = true
    const refused = await settle(queued([option()]), server)
    return discardOption(refused)
  }

  it.each([
    ['an edit of a queued price', [price(1, null)], edit(2, 'option-b')],
    ['a new price', [], price(2, 'option-b')],
  ])('stays without it, and says so: %s', async (_what, before, change) => {
    const server = fakeServer()

    const next = queued([change], queued(before, await discarded(server)))

    expect(next.outbox).toMatchObject([{
      resourceType: 'PRICE_SNAPSHOT',
      status: 'PENDING',
      dependencies: [],
      payload: { item: ITEM, basePrice: 2 },
      lastError: { code: 'SYNC_LINK_REMOVED' },
    }])
    expect(next.outbox[0].payload).not.toHaveProperty('purchaseOption')
    const done = await settle(next, server)
    expect(pricesOn(server)).toEqual([2])
    expect(done.outbox).toEqual([])
  })

  it('stays without it when the price is already on the server', async () => {
    const server = fakeServer()
    const applied = await settle(queued([price(1, null)]), server)

    const done = await settle(queued([edit(2, 'option-b')], await (async () => {
      server.refusesOptions = true
      return discardOption(await settle(queued([option()], applied), server))
    })()), server)

    expect(pricesOn(server)).toEqual([2])
    expect(done.outbox).toEqual([])
  })

  it('stays without it when the option was created and then deleted', async () => {
    const server = fakeServer()
    const created = await settle(queued([option()]), server)
    const deleted = await settle(queued([{ ...option(), operation: 'DELETE', payload: {} }], created), server)

    const next = queued([price(2, 'option-b')], deleted)

    expect(next.outbox).toMatchObject([{ dependencies: [], lastError: { code: 'SYNC_LINK_REMOVED' } }])
    await settle(next, server)
    expect(pricesOn(server)).toEqual([2])
  })
})

/** A small seeded generator, so a failing run can be repeated. */
function seeded(seed: number) {
  let state = seed
  return (below: number) => {
    state = (state * 48271) % 2147483647
    return state % below
  }
}

const OPTIONS = ['option-a', 'option-b']

/** What a blocked entry waits for that nothing will ever give. */
function blockedOnGone(current: VaultPayload): string[] {
  return current.outbox
    .filter((entry) => entry.status === 'BLOCKED')
    .flatMap((entry) => entry.dependencies)
    .filter(
      (id) =>
        !current.outbox.some((entry) => entry.operation === 'CREATE' && entry.clientResourceId === id)
        && !current.resourceMappings.some(
          (mapping) => mapping.clientResourceId === id && mapping.serverVersion !== -1,
        ),
    )
}

/** What the person did, unless the app refused to take it and said why. */
function attempt(current: VaultPayload, request: QueueRequest): VaultPayload | null {
  try {
    return queued([request], current)
  } catch (error) {
    if (error instanceof QueueRejectedError) return null
    throw error
  }
}

/**
 * One run fixed by its seed: the mutation ids come from it, which break the ties
 * of the replay order, and so does the clock that stamps the entries. Returns
 * what the queue and the server held after each step.
 */
async function randomRun(seed: number): Promise<string[]> {
  const chance = seeded(seed * 104729)
  let made = 0
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime('2026-07-01T00:00:00.000Z')
  const ids = vi.spyOn(crypto, 'randomUUID').mockImplementation(() => {
    made += 1
    return `${10_000_000 + chance(90_000_000)}-0000-4000-8000-${made}`
  })
  // Only spreads the retry times, which would otherwise differ between runs.
  const jitter = vi.spyOn(Math, 'random').mockReturnValue(0.5)
  // Nothing, one or two milliseconds: entries tie on their timestamp or do not.
  const tick = () => vi.setSystemTime(Date.now() + chance(3))
  try {
    return await steps(seed, tick)
  } finally {
    ids.mockRestore()
    jitter.mockRestore()
    vi.useRealTimers()
  }
}

async function steps(seed: number, tick: () => void): Promise<string[]> {
  early = []
  const next = seeded(seed * 7919)
  const server = fakeServer()
  const refusedOptions = new Set<string>()
  let refusingPrices = false
  server.refuses = (envelope) =>
    envelope.resourceType === 'PURCHASE_OPTION'
      ? envelope.operation === 'CREATE' && refusedOptions.has(envelope.target.clientResourceId!)
      : envelope.operation !== 'DELETE' && refusingPrices

  let current = [
    option('option-a'),
    option('option-b'),
    price(1, 'option-a', 'price-a'),
    price(2, 'option-b', 'price-b'),
  ].reduce((from, request) => {
    tick()
    return queued([request], from)
  }, vault())
  const trace: string[] = []
  const note = () => trace.push(JSON.stringify([current, server.records]))
  // The value last typed for each price; absent once the person deleted it.
  const typed = new Map<string, number>([['price-a', 1], ['price-b', 2]])
  const anyOption = () => (next(3) === 0 ? null : OPTIONS[next(2)])
  const anyPrice = () => [...typed.keys()][next(typed.size)]

  for (let step = 0; step < 12; step += 1) {
    const value = 100 + step
    const act = next(14)
    tick()
    if (act === 0) {
      const got = next(5)
      current = await round(current, async (envelopes) => {
        await server.send(envelopes.slice(0, got))
        throw new Error('offline')
      })
    } else if (act === 1) {
      current = await round(current, server.send)
    } else if (act === 2) {
      current = await round(current, async (envelopes) =>
        (await server.send(envelopes)).filter(() => next(2) === 0))
    } else if (act === 3) {
      const own = `price-${step}`
      const after = attempt(current, price(value, anyOption(), own))
      if (after) {
        current = after
        typed.set(own, value)
      }
    } else if (act === 4 && typed.size > 0) {
      const own = anyPrice()
      const after = attempt(current, edit(value, anyOption(), own))
      if (after) {
        current = after
        typed.set(own, value)
      }
    } else if (act === 5 && typed.size > 0) {
      const own = anyPrice()
      const after = attempt(current, removal(own))
      if (after) {
        current = after
        typed.delete(own)
      }
    } else if (act === 6) {
      current = discardOption(current, OPTIONS[next(2)])
    } else if (act === 7) {
      current = reload(current)
    } else if (act === 8) {
      // "Tentar novamente" on one of the rows that offer it.
      const offered = current.outbox.filter(
        (entry) => entry.status === 'BLOCKED' || entry.status === 'FAILED_RETRYABLE',
      )
      const chosen = offered[next(Math.max(offered.length, 1))]
      current = retry(current, (entry) => entry === chosen)
    } else if (act === 9) {
      refusedOptions.add(OPTIONS[next(2)])
    } else if (act === 10) {
      refusingPrices = !refusingPrices
    } else if (act === 11) {
      // Another device saves the prices as they are: what is queued is now stale.
      for (const record of server.of('PRICE_SNAPSHOT')) record.version = (record.version ?? 0) + 1
    } else if (act >= 12) {
      // "Editar e tentar de novo" with a new value, as the provider does it.
      const offered = current.outbox.filter(
        (entry) =>
          entry.operation === 'UPDATE'
          && (entry.status === 'CONFLICT' || entry.status === 'FAILED_PERMANENT')
          && entry.conflict?.conflictType !== 'REMOTE_DELETED'
          && typed.has(entry.clientResourceId),
      )
      const chosen = offered[next(Math.max(offered.length, 1))]
      if (chosen) {
        const payload = { ...chosen.payload, basePrice: value }
        current = { ...current, outbox: reviseQueued(current.outbox, chosen, payload, null) }
        typed.set(chosen.clientResourceId, value)
      }
    }
    expect(blockedOnGone(current), 'blocked on an id that is gone').toEqual([])
    note()
  }

  // Everything answered; the person then deals with whatever was refused.
  refusingPrices = false
  for (let pass = 0; pass < 6; pass += 1) {
    tick()
    current = await settle(current, server)
    note()
    // A conflict holding what was typed last is applied; an older one is dropped.
    for (const entry of current.outbox.filter((one) => one.status === 'CONFLICT')) {
      const own = entry.clientResourceId
      const last = entry.operation === 'DELETE'
        ? !typed.has(own)
        : entry.payload.basePrice === typed.get(own)
      current = last && entry.conflict?.conflictType === 'VERSION_MISMATCH'
        ? applyLocal(current, entry)
        : discardEntry(current, entry, 'DISCARDED')
    }
    for (const entry of current.outbox.filter((one) => one.status === 'FAILED_PERMANENT')) {
      current = entry.resourceType === 'PURCHASE_OPTION'
        ? discardOption(current, entry.clientResourceId)
        : revise(current, current.outbox.find((one) => one.clientMutationId === entry.clientMutationId)!)
    }
    current = retry(current, () => true)
  }

  expect(early, 'sent before its creation').toEqual([])
  expect(
    server.of('PRICE_SNAPSHOT').map((one) => [one.own, one.basePrice]).sort(),
    'prices on the server',
  ).toEqual([...typed].sort())
  expect(current.outbox, 'left in the queue').toEqual([])
  return trace
}

const asked = (globalThis as { process?: { env: Record<string, string | undefined> } })
  .process?.env.QUEUE_SEEDS
const SEEDS = Number(asked) || 200

describe('any order of sending, losing answers, refusing and changing two options', () => {
  it('takes the same path each time a seed is run', async () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const first = await randomRun(seed)

      expect(await randomRun(seed), `seed ${seed}`).toEqual(first)
    }
  })

  it('ends with the last typed values, each once', async () => {
    const failures: string[] = []
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      try {
        await randomRun(seed)
      } catch (error) {
        failures.push(`seed ${seed}: ${(error as Error).message.split('\n')[0]}`)
      }
    }

    expect(failures.slice(0, 10), `${failures.length} of ${SEEDS} seeds failed`).toEqual([])
  }, asked ? Math.max(30_000, SEEDS * 100) : 30_000)
})
