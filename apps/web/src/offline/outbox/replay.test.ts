import { describe, expect, it, vi } from 'vitest'
import { emptyPayload, type VaultPayload } from '../vaultCrypto'
import {
  archive,
  discardEntry,
  orderForReplay,
  queueMutation,
  removeUnanswered,
  type QueueRequest,
} from './queue'
import {
  backoffDelay,
  claimBatch,
  isDue,
  mergeReplay,
  replayOnce,
  REPLAY_BATCH_SIZE,
  RETRY_POLICY,
  type SendBatch,
  type WireResult,
} from './replay'
import type { OutboxEntry } from './types'
import type { CurrencyCode } from '../../lib/money'

const owner = { id: 1, displayName: 'Dona', email: 'owner@example.test' }

function vault(entries: OutboxEntry[]): VaultPayload {
  return { ...emptyPayload(owner, '2026-07-01T00:00:00.000Z', []), outbox: entries }
}

function entry(overrides: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    clientMutationId: 'mutation-1',
    resourceType: 'TRANSACTION',
    operation: 'CREATE',
    target: { clientResourceId: 'resource-1' },
    clientResourceId: 'resource-1',
    baseVersion: null,
    payload: { amount: 10 },
    dependencies: [],
    status: 'PENDING',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    conflict: null,
    label: 'Mercado',
    ...overrides,
  }
}

function result(overrides: Partial<WireResult> = {}): WireResult {
  return {
    clientMutationId: 'mutation-1',
    resourceType: 'TRANSACTION',
    operation: 'CREATE',
    status: 'APPLIED',
    clientResourceId: 'resource-1',
    resourceId: 42,
    version: 0,
    result: { id: 42, amount: 10 },
    conflict: null,
    error: null,
    ...overrides,
  }
}

describe('cancelling a queued option that a price edit was tied to', () => {
  it('keeps the price change of the server record, without the tie, and says so', async () => {
    const option = {
      resourceType: 'PURCHASE_OPTION',
      clientResourceId: 'option-1',
      baseVersion: null,
      label: 'Loja A',
    } as const
    let queued = queueMutation(vault([]), {
      ...option,
      operation: 'CREATE',
      payload: { item: { serverId: 3 }, merchant: 'Loja A' },
    }).payload
    queued = queueMutation(queued, {
      resourceType: 'PRICE_SNAPSHOT',
      operation: 'UPDATE',
      clientResourceId: '9',
      serverId: 9,
      baseVersion: 2,
      payload: {
        item: { serverId: 3 },
        purchaseOption: { clientResourceId: 'option-1' },
        basePrice: 80,
      },
      dependencies: ['option-1'],
      label: 'Loja A · 2026-07-01',
    }).payload

    queued = queueMutation(queued, { ...option, operation: 'DELETE', payload: {} }).payload

    expect(queued.outbox).toMatchObject([
      {
        resourceType: 'PRICE_SNAPSHOT',
        status: 'PENDING',
        baseVersion: 2,
        dependencies: [],
        lastError: { detail: expect.stringContaining('sem o vínculo') },
      },
    ])
    const send = vi.fn<SendBatch>(async () => [])
    await replayOnce(queued, send)
    expect(send.mock.calls[0][0][0].payload).toEqual({ item: { serverId: 3 }, basePrice: 80 })
  })
})

describe('a queued creation that is dropped with changes tied to it', () => {
  const option = {
    resourceType: 'PURCHASE_OPTION',
    clientResourceId: 'option-1',
    baseVersion: null,
    label: 'Loja A',
  } as const
  const tie = { clientResourceId: 'option-1' }
  const untiedPrice = {
    resourceType: 'PRICE_SNAPSHOT',
    operation: 'UPDATE',
    status: 'PENDING',
    dependencies: [],
    lastError: { code: 'SYNC_LINK_REMOVED' },
  }

  /** A new option, with a saved price moved to it and a new one noted on it. */
  function queuedOption(): VaultPayload {
    let queued = queueMutation(vault([]), {
      ...option,
      operation: 'CREATE',
      payload: { item: { serverId: 3 }, merchant: 'Loja A' },
    }).payload
    const price = {
      resourceType: 'PRICE_SNAPSHOT',
      payload: { item: { serverId: 3 }, purchaseOption: tie, basePrice: 80 },
      dependencies: ['option-1'] as string[],
      label: 'Loja A · 2026-07-01',
    } as const
    queued = queueMutation(queued, {
      ...price, operation: 'UPDATE', clientResourceId: '9', serverId: 9, baseVersion: 2,
    }).payload
    return queueMutation(queued, {
      ...price, operation: 'CREATE', clientResourceId: 'price-new', baseVersion: null,
    }).payload
  }

  /** The server refuses the option, and so misses it for what was tied to it. */
  const refuse: SendBatch = async (envelopes) =>
    envelopes.map((envelope) =>
      result({
        clientMutationId: envelope.clientMutationId,
        status: envelope.resourceType === 'PURCHASE_OPTION' ? 'REJECTED' : 'DEPENDENCY_MISSING',
        resourceId: null,
        version: null,
      }))

  async function refused(queued: VaultPayload): Promise<VaultPayload> {
    const claimed = claimBatch(queued) ?? queued
    return mergeReplay(claimed, claimed, await replayOnce(claimed, refuse))
  }

  it.each([
    ['never sent', async () => queuedOption()],
    ['refused by the server', async () => refused(queuedOption())],
  ])('discarding a creation %s unties both prices', async (_when, prepare) => {
    const queued = await prepare()

    const next = discardEntry(queued, queued.outbox[0], 'DISCARDED')

    expect(next.outbox).toMatchObject([untiedPrice, { ...untiedPrice, operation: 'CREATE' }])
    expect(next.syncHistory.map((record) => record.outcome)).toEqual(['DISCARDED'])
    const send = vi.fn<SendBatch>(async () => [])
    await replayOnce(next, send)
    expect(send.mock.calls[0][0].map((envelope) => envelope.payload)).toEqual([
      { item: { serverId: 3 }, basePrice: 80 },
      { item: { serverId: 3 }, basePrice: 80 },
    ])
  })

  it('keeps the queued options of a discarded item', () => {
    let queued = queueMutation(vault([]), {
      resourceType: 'WISHLIST_ITEM',
      operation: 'CREATE',
      clientResourceId: 'item-1',
      baseVersion: null,
      payload: { name: 'Notebook' },
      label: 'Notebook',
    }).payload
    queued = queueMutation(queued, {
      ...option,
      operation: 'CREATE',
      payload: { item: { clientResourceId: 'item-1' } },
      dependencies: ['item-1'],
    }).payload

    expect(discardEntry(queued, queued.outbox[0], 'DISCARDED').outbox).toEqual([queued.outbox[1]])
  })

  it('unties the price when the server refuses a creation cancelled during its send', async () => {
    // Sent with no answer: the option may be on the server, and so may the prices.
    const claimed = claimBatch(queuedOption())!
    const cancelled = queueMutation(claimed, { ...option, operation: 'DELETE', payload: {} }).payload

    const after = await refused(cancelled)

    expect(after.outbox).toMatchObject([untiedPrice])
  })

  /** Everything sent with no answer, then the saved price edited again. */
  function editedAgain(purchaseOption?: { serverId: number }): VaultPayload {
    return queueMutation(claimBatch(queuedOption())!, {
      resourceType: 'PRICE_SNAPSHOT',
      operation: 'UPDATE',
      clientResourceId: '9',
      serverId: 9,
      baseVersion: 2,
      payload: { item: { serverId: 3 }, ...(purchaseOption ? { purchaseOption } : {}), basePrice: 200 },
      dependencies: [],
      label: 'Loja A · 2026-07-01',
    }).payload
  }

  const drops: [string, (queued: VaultPayload) => VaultPayload][] = [
    ['cancelling the option', (queued) =>
      queueMutation(queued, { ...option, operation: 'DELETE', payload: {} }).payload],
    ['discarding its creation', (queued) => discardEntry(queued, queued.outbox[0], 'DISCARDED')],
    ['removing its unanswered creation', (queued) => removeUnanswered(queued, queued.outbox[0])],
  ]

  it('sends the newer edit when the server refuses the cancelled creation', async () => {
    const cancelled = queueMutation(editedAgain(), { ...option, operation: 'DELETE', payload: {} })

    const after = await refused(cancelled.payload)

    expect(after.outbox).toMatchObject([
      { operation: 'UPDATE', status: 'PENDING', baseVersion: 2, payload: { basePrice: 200 } },
    ])
  })

  /** A new price sent with no answer, then edited onto an option queued after it. */
  function repricedOnOption(): VaultPayload {
    const price = {
      resourceType: 'PRICE_SNAPSHOT',
      clientResourceId: 'price-new',
      baseVersion: null,
      label: 'Loja A · 2026-07-01',
    } as const
    const sent = claimBatch(queueMutation(vault([]), {
      ...price, operation: 'CREATE', payload: { item: { serverId: 3 }, basePrice: 80 },
    }).payload)!
    const withOption = queueMutation(sent, {
      ...option, operation: 'CREATE', payload: { item: { serverId: 3 }, merchant: 'Loja A' },
    }).payload
    return queueMutation(withOption, {
      ...price,
      operation: 'UPDATE',
      payload: { item: { serverId: 3 }, purchaseOption: tie, basePrice: 200 },
      dependencies: ['option-1'],
    }).payload
  }

  describe.each(drops.slice(0, 2))('%s', (_way, drop) => {
    it.each([
      ['never sent', (queued: VaultPayload) => queued],
      ['sent with no answer', (queued: VaultPayload) => claimBatch(queued)!],
    ])('unties the edit of an unanswered new price, option %s', (_when, send) => {
      const queued = send(repricedOnOption())

      // The drop helpers take the option's creation from the head of the queue.
      const [price, creation, edit] = queued.outbox
      const next = drop({ ...queued, outbox: [creation, price, edit] })

      const kept = next.outbox.find((candidate) => candidate.operation === 'UPDATE')
      expect(kept).toMatchObject(untiedPrice)
      expect(kept?.payload).toEqual({ item: { serverId: 3 }, basePrice: 200 })
      expect(next.outbox).toContainEqual(price)
    })
  })

  describe('removing an unanswered option creation that ran out of retries', () => {
    function removeExhausted(queued: VaultPayload): VaultPayload {
      const outbox = queued.outbox.map((candidate): OutboxEntry =>
        candidate.resourceType === 'PURCHASE_OPTION'
          ? { ...candidate, status: 'FAILED_RETRYABLE', attemptCount: RETRY_POLICY.maxAttempts }
          : candidate)
      const creation = outbox.find((candidate) => candidate.resourceType === 'PURCHASE_OPTION')!
      return removeUnanswered({ ...queued, outbox }, creation)
    }

    const savedEdit = {
      resourceType: 'PRICE_SNAPSHOT',
      operation: 'UPDATE',
      clientResourceId: '9',
      serverId: 9,
      baseVersion: 2,
      payload: { item: { serverId: 3 }, purchaseOption: tie, basePrice: 200 },
      dependencies: ['option-1'] as string[],
      label: 'Loja A · 2026-07-01',
    } as const

    /** The option sent with no answer, then a saved price edited onto it. */
    function savedOnSentOption(): VaultPayload {
      const sent = claimBatch(queueMutation(vault([]), {
        ...option, operation: 'CREATE', payload: { item: { serverId: 3 }, merchant: 'Loja A' },
      }).payload)!
      return queueMutation(sent, savedEdit).payload
    }

    it.each([
      ['a saved price', savedOnSentOption],
      ['an unanswered new price', () => claimBatch(repricedOnOption())!],
    ])('keeps the never-sent edit of %s, untied', (_record, prepare) => {
      const queued = prepare()
      const others = queued.outbox.filter(
        (candidate) => candidate.operation === 'CREATE' && candidate.resourceType === 'PRICE_SNAPSHOT',
      )

      const next = removeExhausted(queued)

      expect(next.outbox).toHaveLength(others.length + 1)
      expect(next.outbox).toEqual(expect.arrayContaining(others))
      const kept = next.outbox.find((candidate) => candidate.operation === 'UPDATE')
      expect(kept).toMatchObject(untiedPrice)
      expect(kept?.payload).toEqual({ item: { serverId: 3 }, basePrice: 200 })
      expect(next.syncHistory.map((record) => record.outcome)).toEqual(['REMOVED_UNCONFIRMED'])
    })

    it('keeps a newer edit behind a tied one that may be on the server', () => {
      // The option, the saved price tied to it and the new one all went out.
      const queued = queueMutation(claimBatch(queuedOption())!, savedEdit).payload

      const next = removeExhausted(queued)

      expect(next.outbox).toMatchObject([{ ...untiedPrice, payload: { basePrice: 200 } }])
      expect(next.outbox[0].payload).not.toHaveProperty('purchaseOption')
      expect(next.syncHistory.map((record) => record.outcome)).toEqual(
        Array(3).fill('REMOVED_UNCONFIRMED'),
      )
    })
  })

  describe.each(drops)('%s', (_way, drop) => {
    it.each([
      ['no option', undefined],
      ['another option', { serverId: 12 }],
    ])('keeps a newer edit of the saved price with %s', (_link, purchaseOption) => {
      const queued = editedAgain(purchaseOption)
      const newer = queued.outbox.at(-1)!

      expect(drop(queued).outbox).toContainEqual(newer)
    })
  })
})

describe('claiming a batch from a damaged queue', () => {
  it('returns when the marks never settle', () => {
    // Neither is a creation: an edit behind a queued one waits, whatever the marks.
    const damaged = vault([
      entry({ operation: 'UPDATE', dependencies: ['resource-1'], notOnServer: true }),
      entry({ clientMutationId: 'mutation-2', operation: 'UPDATE', notOnServer: true }),
    ])
    // Read once per round: a loop with no end fails here instead of hanging.
    let rounds = 0
    damaged.resourceMappings.map = () => {
      rounds += 1
      if (rounds > 50) throw new Error('claimBatch did not return')
      return []
    }

    const claimed = claimBatch(damaged)!

    expect(claimed.outbox).toHaveLength(2)
    expect(claimed.outbox.some((candidate) => candidate.notOnServer)).toBe(false)
  })
})

describe('a deletion of what the server no longer has', () => {
  const deletion = () =>
    entry({
      resourceType: 'PURCHASE_OPTION',
      operation: 'DELETE',
      target: { serverId: 7 },
      clientResourceId: '7',
      baseVersion: 3,
      payload: {},
    })
  const conflict = (conflictType: 'REMOTE_DELETED' | 'VERSION_MISMATCH'): SendBatch =>
    async () => [
      result({
        status: 'CONFLICT',
        resourceId: null,
        version: null,
        conflict: {
          conflictType,
          localBaseVersion: 3,
          serverVersion: null,
          serverSnapshot: null,
          resolutionOptions: ['DISCARD_LOCAL'],
          detail: 'Mudou no servidor.',
        },
      }),
    ]

  it('leaves the queue as done', async () => {
    const queued = vault([deletion()])
    const outcome = await replayOnce(queued, conflict('REMOTE_DELETED'))
    const merged = mergeReplay(queued, queued, outcome)

    expect(merged.outbox).toEqual([])
    expect(merged.syncHistory).toMatchObject([{ outcome: 'APPLIED' }])
    expect(outcome.conflicts).toBe(0)
  })

  it('stays in conflict when the record was changed there', async () => {
    const queued = vault([deletion()])
    const outcome = await replayOnce(queued, conflict('VERSION_MISMATCH'))

    expect(mergeReplay(queued, queued, outcome).outbox).toMatchObject([{ status: 'CONFLICT' }])
  })
})

describe('a creation edited while it is being sent', () => {
  it('sends the edit with the version the server answered, and it is accepted', async () => {
    const creation = {
      resourceType: 'TRANSACTION',
      clientResourceId: 'resource-1',
      baseVersion: null,
      label: 'Mercado',
    } as const
    const queued = queueMutation(vault([]), {
      ...creation,
      operation: 'CREATE',
      payload: { amount: 10 },
    }).payload
    const claimed = claimBatch(queued)!
    const id = claimed.outbox[0].clientMutationId
    const outcome = await replayOnce(claimed, async () => [result({ clientMutationId: id })])
    const edited = queueMutation(claimed, {
      ...creation,
      operation: 'UPDATE',
      payload: { amount: 12 },
    }).payload
    const merged = mergeReplay(edited, claimed, outcome)

    const send = vi.fn<SendBatch>(async ([envelope]) => [
      result({ clientMutationId: envelope.clientMutationId, operation: 'UPDATE', version: 1 }),
    ])
    const second = await replayOnce(merged, send)

    expect(send.mock.calls[0][0]).toMatchObject([
      { operation: 'UPDATE', target: { serverId: 42 }, baseVersion: 0, payload: { amount: 12 } },
    ])
    expect(second.payload.outbox).toEqual([])
  })
})

describe('replay', () => {
  it('applies a mutation, maps its server id and archives it', async () => {
    const outcome = await replayOnce(vault([entry()]), async () => [result()])

    expect(outcome.applied).toBe(1)
    expect(outcome.payload.outbox).toHaveLength(0)
    expect(outcome.payload.syncHistory[0]).toMatchObject({
      clientMutationId: 'mutation-1',
      outcome: 'APPLIED',
      label: 'Mercado',
    })
    expect(outcome.payload.resourceMappings[0]).toMatchObject({
      clientResourceId: 'resource-1',
      serverId: 42,
    })
  })

  it('treats an already-applied result exactly like a success', async () => {
    const outcome = await replayOnce(vault([entry()]), async () => [
      result({ status: 'ALREADY_APPLIED' }),
    ])
    expect(outcome.applied).toBe(1)
    expect(outcome.payload.outbox).toHaveLength(0)
    expect(outcome.payload.resourceMappings[0].serverId).toBe(42)
  })

  it('sends the same mutation id on every attempt', async () => {
    const send = vi.fn(async () => {
      throw new Error('conexão perdida')
    })
    const first = await replayOnce(vault([entry()]), send)
    const retried = first.payload.outbox.map((item) => ({ ...item, status: 'PENDING' as const }))
    await replayOnce({ ...first.payload, outbox: retried }, send)

    const [firstBatch] = send.mock.calls[0] as unknown as [{ clientMutationId: string }[]]
    const [secondBatch] = send.mock.calls[1] as unknown as [{ clientMutationId: string }[]]
    expect(secondBatch[0].clientMutationId).toBe(firstBatch[0].clientMutationId)
  })

  it('marks a lost connection retryable rather than failed', async () => {
    const outcome = await replayOnce(vault([entry()]), async () => {
      throw new Error('conexão perdida')
    })

    // The batch may or may not have been applied — assuming failure would be a
    // guess, and assuming success would hide real work.
    expect(outcome.transportError).toBe('conexão perdida')
    const [only] = outcome.payload.outbox
    expect(only.status).toBe('FAILED_RETRYABLE')
    expect(only.attemptCount).toBe(1)
    expect(only.nextAttemptAt).not.toBeNull()
  })

  it('stops scheduling automatic attempts after the cap', async () => {
    const exhausted = entry({ attemptCount: RETRY_POLICY.maxAttempts - 1 })
    const outcome = await replayOnce(vault([exhausted]), async () => {
      throw new Error('sem rede')
    })

    const [only] = outcome.payload.outbox
    expect(only.attemptCount).toBe(RETRY_POLICY.maxAttempts)
    expect(only.nextAttemptAt).toBeNull()
    expect(only.lastError?.code).toBe('SYNC_RETRIES_EXHAUSTED')
  })

  it('never auto-retries a permanent rejection', async () => {
    const outcome = await replayOnce(vault([entry()]), async () => [
      result({
        status: 'REJECTED',
        resourceId: null,
        result: null,
        error: { code: 'CATEGORY_TYPE_MISMATCH', detail: 'Categoria incompatível.' },
      }),
    ])

    const [only] = outcome.payload.outbox
    expect(only.status).toBe('FAILED_PERMANENT')
    expect(only.nextAttemptAt).toBeNull()
    expect(only.lastError?.code).toBe('CATEGORY_TYPE_MISMATCH')
    expect(isDue(only)).toBe(false)
  })

  it('pauses a conflicting mutation and keeps the server snapshot for the user', async () => {
    const outcome = await replayOnce(vault([entry({ operation: 'UPDATE', baseVersion: 0 })]), async () => [
      result({
        status: 'CONFLICT',
        operation: 'UPDATE',
        resourceId: null,
        result: null,
        conflict: {
          conflictType: 'VERSION_MISMATCH',
          localBaseVersion: 0,
          serverVersion: 3,
          serverSnapshot: { amount: 80, description: 'Do servidor' },
          resolutionOptions: ['KEEP_SERVER', 'APPLY_LOCAL', 'EDIT_AND_RETRY', 'DISCARD_LOCAL'],
          detail: 'Alterado em outro dispositivo.',
        },
      }),
    ])

    expect(outcome.conflicts).toBe(1)
    const [only] = outcome.payload.outbox
    expect(only.status).toBe('CONFLICT')
    expect(only.conflict?.serverVersion).toBe(3)
    expect(only.conflict?.serverSnapshot).toEqual({ amount: 80, description: 'Do servidor' })
    expect(isDue(only)).toBe(false)
  })

  it('sends the observed base currency on the wire when present and omits it otherwise', async () => {
    const send = vi.fn(async () => [
      result({ clientMutationId: 'with-base' }),
      result({ clientMutationId: 'without-base' }),
    ])
    await replayOnce(
      vault([
        entry({ clientMutationId: 'with-base', clientResourceId: 'r1', baseCurrency: 'JPY' }),
        entry({ clientMutationId: 'without-base', clientResourceId: 'r2' }),
      ]),
      send,
    )

    const [batch] = send.mock.calls[0] as unknown as [Record<string, unknown>[]]
    const withBase = batch.find((item) => item.clientMutationId === 'with-base')
    const withoutBase = batch.find((item) => item.clientMutationId === 'without-base')
    expect(withBase?.baseCurrency).toBe('JPY')
    expect(Object.keys(withoutBase ?? {})).not.toContain('baseCurrency')
  })

  it('turns BASE_CURRENCY_CHANGED into a conflict with the server options and detail', async () => {
    const options = ['EDIT_AND_RETRY', 'DISCARD_LOCAL'] as const
    const outcome = await replayOnce(
      vault([entry({ baseCurrency: 'USD' })]),
      async () => [
        result({
          status: 'CONFLICT',
          resourceId: null,
          result: null,
          conflict: {
            conflictType: 'BASE_CURRENCY_CHANGED',
            localBaseVersion: null,
            serverVersion: null,
            serverSnapshot: null,
            resolutionOptions: [...options],
            detail: 'A moeda base mudou de USD para BRL.',
          },
        }),
      ],
    )

    expect(outcome.conflicts).toBe(1)
    const [only] = outcome.payload.outbox
    expect(only.status).toBe('CONFLICT')
    expect(only.conflict?.conflictType).toBe('BASE_CURRENCY_CHANGED')
    expect(only.conflict?.resolutionOptions).toEqual(options)
    expect(only.conflict?.detail).toBe('A moeda base mudou de USD para BRL.')
    expect(only.baseCurrency).toBe('USD')
    // A refused create is not retried on its own: the user has to resolve it.
    expect(isDue(only)).toBe(false)
  })

  it('does not give a legacy entry a base currency after a retryable transport error', async () => {
    const legacy = entry()
    const before = JSON.stringify(legacy)
    const outcome = await replayOnce(vault([legacy]), async () => {
      throw new Error('conexão perdida')
    })
    const [only] = outcome.payload.outbox
    expect(Object.keys(only)).not.toContain('baseCurrency')
    expect(only.status).toBe('FAILED_RETRYABLE')
    expect(JSON.stringify({ ...only, status: legacy.status, updatedAt: legacy.updatedAt, attemptCount: 0, nextAttemptAt: null, lastError: null })).toBe(before)
  })

  it('holds a child whose parent has not landed rather than failing it', async () => {
    const child = entry({ dependencies: [] })
    const outcome = await replayOnce(vault([child]), async () => [
      result({
        status: 'DEPENDENCY_MISSING',
        resourceId: null,
        result: null,
        error: { code: 'SYNC_DEPENDENCY_MISSING', detail: 'O item ainda não foi sincronizado.' },
      }),
    ])

    const [only] = outcome.payload.outbox
    expect(only.status).toBe('BLOCKED')
    expect(only.lastError?.code).toBe('SYNC_DEPENDENCY_MISSING')
  })

  it('retries when the server skips a result instead of assuming success', async () => {
    const outcome = await replayOnce(vault([entry()]), async () => [])
    const [only] = outcome.payload.outbox
    expect(only.status).toBe('FAILED_RETRYABLE')
    expect(only.lastError?.detail).toContain('não respondeu')
  })

  it('turns a dependency cycle into a permanent, explained failure', async () => {
    const left = entry({ clientMutationId: 'm-a', clientResourceId: 'a', dependencies: ['b'] })
    const right = entry({ clientMutationId: 'm-b', clientResourceId: 'b', dependencies: ['a'] })
    const send = vi.fn(async () => [] as WireResult[])

    const outcome = await replayOnce(vault([left, right]), send)

    expect(send).not.toHaveBeenCalled()
    expect(outcome.sent).toBe(false)
    expect(outcome.payload.outbox.every((item) => item.status === 'FAILED_PERMANENT')).toBe(true)
    expect(outcome.payload.outbox[0].lastError?.code).toBe('SYNC_DEPENDENCY_CYCLE')
  })

  it('sends a bounded batch and leaves the rest queued', async () => {
    const many = Array.from({ length: REPLAY_BATCH_SIZE + 5 }, (_, index) =>
      entry({
        clientMutationId: `m-${index}`,
        clientResourceId: `r-${index}`,
        createdAt: `2026-07-01T00:00:${String(index).padStart(2, '0')}.000Z`,
      }),
    )
    const send = vi.fn(async (envelopes: { clientMutationId: string }[]) =>
      envelopes.map((envelope) =>
        result({ clientMutationId: envelope.clientMutationId, resourceId: 1 }),
      ),
    )

    const outcome = await replayOnce(vault(many), send)
    expect(send.mock.calls[0][0]).toHaveLength(REPLAY_BATCH_SIZE)
    expect(outcome.payload.outbox).toHaveLength(5)
  })

  it('sends a parent ahead of its child in the same batch', async () => {
    const child = entry({
      clientMutationId: 'm-option',
      clientResourceId: 'option',
      dependencies: ['item'],
      createdAt: '2026-07-01T00:00:01.000Z',
    })
    const parent = entry({
      clientMutationId: 'm-item',
      clientResourceId: 'item',
      createdAt: '2026-07-01T00:00:02.000Z',
    })
    const send = vi.fn(async (envelopes: { clientMutationId: string }[]) =>
      envelopes.map((envelope) => result({ clientMutationId: envelope.clientMutationId })),
    )

    await replayOnce(vault([child, parent]), send)
    expect(send.mock.calls[0][0].map((envelope) => envelope.clientMutationId)).toEqual([
      'm-item',
      'm-option',
    ])
  })
})

describe('merging a round into the queue as it is now', () => {
  const sent = vault([entry({ operation: 'UPDATE', target: { serverId: 42 }, baseVersion: 3 })])
  const applied = () => replayOnce(sent, async () => [result({ operation: 'UPDATE', version: 4 })])
  const refused = () =>
    replayOnce(sent, async () => [
      result({
        status: 'REJECTED',
        resourceId: null,
        error: { code: 'INVALID', detail: 'Recusada.' },
      }),
    ])
  const queuedSince = entry({ clientMutationId: 'm-new', clientResourceId: 'other' })

  it('takes the result of what was sent and leaves every other entry alone', async () => {
    const current = { ...sent, outbox: [...sent.outbox, queuedSince] }

    const merged = mergeReplay(current, sent, await refused())

    expect(merged.outbox.map((item) => item.status)).toEqual(['FAILED_PERMANENT', 'PENDING'])
    expect(merged.outbox[1]).toBe(queuedSince)
  })

  it('records the time of the send without touching a preference changed meanwhile', async () => {
    const current = { ...sent, syncPreferences: { autoSync: false, lastSyncAt: null } }
    const outcome = await applied()

    expect(mergeReplay(current, sent, outcome).syncPreferences).toEqual({
      autoSync: false,
      lastSyncAt: outcome.payload.syncPreferences.lastSyncAt,
    })
  })

  it('replaces the record of a discard when the server did apply it', async () => {
    const current = archive(sent, sent.outbox[0], 'DISCARDED')

    const merged = mergeReplay(current, sent, await applied())

    expect(merged.outbox).toHaveLength(0)
    expect(merged.syncHistory.map((record) => record.outcome)).toEqual(['APPLIED'])
    expect(merged.resourceMappings[0]).toMatchObject({ serverId: 42, serverVersion: 4 })
  })

  it('leaves the queue as it is when what was not applied is gone', async () => {
    const current = archive(sent, sent.outbox[0], 'DISCARDED')

    const merged = mergeReplay(current, sent, await refused())

    expect(merged.outbox).toEqual([])
    expect(merged.syncHistory).toEqual(current.syncHistory)
  })

  it.each(['UPDATE', 'DELETE'] as const)(
    'rebases an %s folded meanwhile onto the version that was applied',
    async (operation) => {
      const fold = entry({
        clientMutationId: 'm-fold',
        operation,
        target: { serverId: 42 },
        baseVersion: 3,
      })

      const merged = mergeReplay({ ...sent, outbox: [fold] }, sent, await applied())

      expect(merged.outbox).toEqual([{ ...fold, baseVersion: 4 }])
    },
  )

  it('does not queue a second deletion of what the server just deleted', async () => {
    const deletion = vault([
      entry({ operation: 'DELETE', target: { serverId: 42 }, baseVersion: 3 }),
    ])
    const outcome = await replayOnce(deletion, async () => [
      result({ operation: 'DELETE', resourceId: 42, version: null }),
    ])
    const again = { ...deletion.outbox[0], clientMutationId: 'm-again' }

    expect(mergeReplay({ ...deletion, outbox: [again] }, deletion, outcome).outbox).toEqual([])
  })

  // A record the server named is identified by its id, which other types repeat.
  const numbered = (
    resourceType: OutboxEntry['resourceType'],
    operation: OutboxEntry['operation'],
  ) =>
    entry({
      clientMutationId: `m-${resourceType}`,
      resourceType,
      operation,
      clientResourceId: '5',
      target: { serverId: 5 },
      baseVersion: 0,
    })

  it.each([
    ['DELETE', null],
    ['UPDATE', 3],
  ] as const)(
    'leaves a queued %s of another type with the same id as it was',
    async (operation, version) => {
      const goal = vault([numbered('GOAL', operation)])
      const outcome = await replayOnce(goal, async () => [
        result({
          clientMutationId: 'm-GOAL',
          resourceType: 'GOAL',
          operation,
          resourceId: 5,
          version,
        }),
      ])
      const transaction = numbered('TRANSACTION', operation)

      const merged = mergeReplay({ ...goal, outbox: [transaction] }, goal, outcome)

      expect(merged.outbox).toEqual([transaction])
    },
  )

  // Attempt 8 is the last one: landing it on what the person asked for again
  // would end the automatic sending of it.
  const lastAttempt = vault([
    entry({
      status: 'FAILED_RETRYABLE',
      attemptCount: RETRY_POLICY.maxAttempts - 1,
      nextAttemptAt: '2026-07-01T00:00:00.000Z',
      lastError: { code: 'SYNC_TRANSPORT_FAILED', detail: 'sem rede' },
    }),
  ])
  const retriedSince: OutboxEntry = {
    ...lastAttempt.outbox[0],
    status: 'PENDING',
    nextAttemptAt: null,
    lastError: null,
    updatedAt: '2026-07-01T00:00:05.000Z',
  }
  const editedSince: OutboxEntry = {
    ...lastAttempt.outbox[0],
    payload: { amount: 12 },
    updatedAt: '2026-07-01T00:00:05.000Z',
  }
  const lost = async (): Promise<WireResult[]> => {
    throw new Error('conexão perdida')
  }
  const unanswered = async (): Promise<WireResult[]> => []
  /** What storage hands back: the same content in other objects. */
  const reread = (payload: VaultPayload) => JSON.parse(JSON.stringify(payload)) as VaultPayload

  it.each([
    ['a retry', 'the transport failed', retriedSince, lost],
    ['a retry', 'there was no answer', retriedSince, unanswered],
    ['an edit', 'the transport failed', editedSince, lost],
    ['an edit', 'there was no answer', editedSince, unanswered],
  ])('keeps %s made during a send when %s', async (_action, _failure, since, send) => {
    const outcome = await replayOnce(lastAttempt, send)

    const merged = mergeReplay(reread({ ...lastAttempt, outbox: [since] }), lastAttempt, outcome)

    expect(merged.outbox).toEqual([since])
  })

  it('counts a failed send against an entry nobody touched, though read again', async () => {
    const outcome = await replayOnce(lastAttempt, lost)

    const [only] = mergeReplay(reread(lastAttempt), lastAttempt, outcome).outbox

    expect(only.attemptCount).toBe(RETRY_POLICY.maxAttempts)
    expect(only.nextAttemptAt).toBeNull()
  })

  it('still takes a conflict the server reports for an entry changed during the send', async () => {
    const outcome = await replayOnce(lastAttempt, async () => [
      result({
        status: 'CONFLICT',
        resourceId: null,
        result: null,
        conflict: {
          conflictType: 'VERSION_MISMATCH',
          localBaseVersion: null,
          serverVersion: 3,
          serverSnapshot: null,
          resolutionOptions: ['KEEP_SERVER', 'DISCARD_LOCAL'],
          detail: 'Alterado em outro dispositivo.',
        },
      }),
    ])

    const merged = mergeReplay({ ...lastAttempt, outbox: [retriedSince] }, lastAttempt, outcome)

    expect(merged.outbox[0].status).toBe('CONFLICT')
    expect(merged.outbox[0].conflict?.serverVersion).toBe(3)
  })

  // Verdicts reached on this device, before anything is sent.
  const orphan = entry({
    clientMutationId: 'm-orphan',
    clientResourceId: 'orphan',
    dependencies: ['gone'],
  })
  const left = entry({ clientMutationId: 'm-a', clientResourceId: 'a', dependencies: ['b'] })
  const right = entry({ clientMutationId: 'm-b', clientResourceId: 'b', dependencies: ['a'] })
  const bystander = entry({ clientMutationId: 'm-sent', clientResourceId: 'sent' })

  it.each([
    ['a missing parent', [orphan], 'BLOCKED'],
    ['a dependency cycle', [left, right], 'FAILED_PERMANENT'],
  ] as const)(
    'puts the verdict for %s only on what nobody changed during the send',
    async (_cause, held, verdict) => {
      const queued = vault([...held, bystander])
      const outcome = await replayOnce(queued, async () => [
        result({ clientMutationId: 'm-sent' }),
      ])
      const [first, ...others] = held
      const changed: OutboxEntry = {
        ...first,
        payload: { amount: 12 },
        updatedAt: '2026-07-01T00:00:05.000Z',
      }

      const untouched = mergeReplay(reread(queued), queued, outcome)
      const merged = mergeReplay(
        reread({ ...queued, outbox: [changed, ...others, bystander] }),
        queued,
        outcome,
      )

      expect(untouched.outbox.map((item) => item.status)).toEqual(held.map(() => verdict))
      expect(merged.outbox[0]).toEqual(changed)
      expect(merged.outbox.slice(1).map((item) => item.status)).toEqual(others.map(() => verdict))
    },
  )

  it.each([
    ['DEPENDENCY_MISSING', 'BLOCKED'],
    ['REJECTED', 'FAILED_PERMANENT'],
  ] as const)(
    'still takes a %s answer from the server for an entry changed during the send',
    async (status, expected) => {
      const outcome = await replayOnce(lastAttempt, async () => [
        result({
          status,
          resourceId: null,
          result: null,
          error: { code: 'SYNC_ANSWER', detail: 'Resposta do servidor.' },
        }),
      ])

      const merged = mergeReplay({ ...lastAttempt, outbox: [retriedSince] }, lastAttempt, outcome)

      expect(merged.outbox[0].status).toBe(expected)
      expect(merged.outbox[0].lastError?.code).toBe('SYNC_ANSWER')
    },
  )

  it('deletes the option first although the edited item was stored after it', async () => {
    // Editing a pending creation moves it to the end and keeps its creation time.
    const created = vault([
      entry({
        clientMutationId: 'm-option',
        resourceType: 'PURCHASE_OPTION',
        clientResourceId: 'option',
        dependencies: ['item'],
        createdAt: '2026-07-01T00:00:02.000Z',
      }),
      entry({
        clientMutationId: 'm-item',
        resourceType: 'WISHLIST_ITEM',
        clientResourceId: 'item',
        createdAt: '2026-07-01T00:00:01.000Z',
      }),
    ])
    const outcome = await replayOnce(created, async () => [
      result({ clientMutationId: 'm-item', resourceId: 1 }),
      result({ clientMutationId: 'm-option', resourceId: 2 }),
    ])

    const merged = mergeReplay({ ...created, outbox: [] }, created, outcome)
    const send = vi.fn(async () => [] as WireResult[])
    await replayOnce(merged, send)

    const [batch] = send.mock.calls[0] as unknown as [Record<string, unknown>[]]
    expect(batch).toMatchObject([
      { operation: 'DELETE', resourceType: 'PURCHASE_OPTION', target: { serverId: 2 } },
      { operation: 'DELETE', resourceType: 'WISHLIST_ITEM', target: { serverId: 1 } },
    ])
  })

  // item -> option -> price snapshot; the snapshot names only its option.
  const item = entry({
    clientMutationId: 'm-item',
    resourceType: 'WISHLIST_ITEM',
    clientResourceId: 'item',
  })
  const option = entry({
    clientMutationId: 'm-option',
    resourceType: 'PURCHASE_OPTION',
    clientResourceId: 'option',
    dependencies: ['item'],
  })
  const snapshot = entry({
    clientMutationId: 'm-snapshot',
    resourceType: 'PRICE_SNAPSHOT',
    clientResourceId: 'snapshot',
    dependencies: ['option'],
  })

  it.each([
    ['the whole chain was', [], ['PRICE_SNAPSHOT', 'PURCHASE_OPTION', 'WISHLIST_ITEM']],
    ['all but the item was', [item], ['PRICE_SNAPSHOT', 'PURCHASE_OPTION']],
  ])(
    'deletes by dependency, children first, when %s cancelled meanwhile',
    async (_cancelled, kept, expected) => {
      const created = vault([snapshot, item, option])
      const outcome = await replayOnce(created, async (envelopes) =>
        envelopes.map((envelope, index) =>
          result({ clientMutationId: envelope.clientMutationId, resourceId: index + 1 }),
        ),
      )
      // Held in another order than sent: only the dependencies may decide.
      const shuffled = { ...outcome, accepted: [...outcome.accepted].reverse() }

      const merged = mergeReplay({ ...created, outbox: kept }, created, shuffled)

      expect(merged.outbox.map((item) => [item.operation, item.resourceType])).toEqual(
        expected.map((resourceType) => ['DELETE', resourceType]),
      )
    },
  )

  it('deletes children before their parent when both creations were cancelled meanwhile', async () => {
    const created = vault([
      entry({
        clientMutationId: 'm-item',
        resourceType: 'WISHLIST_ITEM',
        clientResourceId: 'item',
      }),
      entry({
        clientMutationId: 'm-option',
        resourceType: 'PURCHASE_OPTION',
        clientResourceId: 'option',
        dependencies: ['item'],
      }),
    ])
    const outcome = await replayOnce(created, async () => [
      result({ clientMutationId: 'm-item', resourceId: 1 }),
      result({ clientMutationId: 'm-option', resourceId: 2 }),
    ])

    const merged = mergeReplay({ ...created, outbox: [] }, created, outcome)

    expect(orderForReplay(merged.outbox, merged.resourceMappings).ready).toMatchObject([
      { operation: 'DELETE', resourceType: 'PURCHASE_OPTION', target: { serverId: 2 } },
      { operation: 'DELETE', resourceType: 'WISHLIST_ITEM', target: { serverId: 1 } },
    ])
  })
})

/** One round as the app runs it: claim, send, then merge into what is stored. */
async function syncOnce(queued: VaultPayload, send: SendBatch): Promise<VaultPayload> {
  const claimed = claimBatch(queued) ?? queued
  const outcome = await replayOnce(claimed, send)
  return mergeReplay(JSON.parse(JSON.stringify(claimed)) as VaultPayload, claimed, outcome)
}

describe('a change taking the place of one refused for the base currency', () => {
  /** Refuses an amount that names no currency when the base it was typed in is gone. */
  function fakeServer() {
    const server = {
      base: 'BRL' as CurrencyCode,
      reachable: false,
      saved: [] as { currency: unknown; payload: Record<string, unknown> }[],
      send: (async (envelopes) => {
        if (!server.reachable) throw new TypeError('Failed to fetch')
        return envelopes.map((envelope) => {
          const about = {
            clientMutationId: envelope.clientMutationId,
            resourceType: envelope.resourceType,
            operation: envelope.operation,
          }
          if (
            envelope.payload.currency === undefined
            && (envelope.baseCurrency ?? 'BRL') !== server.base
          ) {
            return result({
              ...about,
              status: 'CONFLICT',
              resourceId: null,
              result: null,
              conflict: {
                conflictType: 'BASE_CURRENCY_CHANGED',
                localBaseVersion: null,
                serverVersion: null,
                serverSnapshot: null,
                resolutionOptions: ['EDIT_AND_RETRY', 'DISCARD_LOCAL'],
                detail: 'A moeda principal mudou.',
              },
            })
          }
          server.saved.push({
            currency: envelope.payload.currency ?? server.base,
            payload: envelope.payload,
          })
          return result({ ...about, resourceId: 7, version: 1 })
        })
      }) as SendBatch,
    }
    return server
  }

  /**
   * The first send is lost without being applied, the base moves to USD, the
   * person changes only the name, and the queue is synchronized twice.
   */
  async function editedAfterTheBaseChanged(
    first: QueueRequest,
    edit: Record<string, unknown>,
  ) {
    const server = fakeServer()
    let queued = queueMutation(vault([]), first).payload
    queued = await syncOnce(queued, server.send)

    server.base = 'USD'
    server.reachable = true
    queued = queueMutation(queued, {
      ...first,
      operation: 'UPDATE',
      baseCurrency: 'USD',
      payload: edit,
    }).payload
    queued = await syncOnce(queued, server.send)
    queued = await syncOnce(queued, server.send)
    return { server, queued }
  }

  it.each([
    ['TRANSACTION', { description: 'Hotel', amount: 100 }, { description: 'Pousada', amount: 100 }],
    ['GOAL', { name: 'Carro', targetAmount: 100 }, { name: 'Moto', targetAmount: 100 }],
    ['WISHLIST_ITEM', { name: 'Fone', referencePrice: 100 }, { name: 'Caixa', referencePrice: 100 }],
  ] as const)(
    'does not save a %s create in the new base: the person still decides',
    async (resourceType, payload, edit) => {
      const { server, queued } = await editedAfterTheBaseChanged(
        {
          resourceType,
          operation: 'CREATE',
          clientResourceId: 'resource-1',
          baseVersion: null,
          baseCurrency: 'BRL',
          payload,
          label: 'Criação',
        },
        edit,
      )

      expect(server.saved).toEqual([])
      expect(queued.outbox).toMatchObject([
        {
          operation: 'CREATE',
          status: 'CONFLICT',
          baseCurrency: 'BRL',
          payload: edit,
          conflict: { conflictType: 'BASE_CURRENCY_CHANGED' },
        },
      ])
    },
  )

  it('does not save a refused update in the new base either', async () => {
    const { server, queued } = await editedAfterTheBaseChanged(
      {
        resourceType: 'BUDGET',
        operation: 'UPDATE',
        clientResourceId: '7',
        serverId: 7,
        baseVersion: 0,
        baseCurrency: 'BRL',
        payload: { amount: 100 },
        label: 'Orçamento',
      },
      { amount: 100 },
    )

    expect(server.saved).toEqual([])
    expect(queued.outbox).toMatchObject([
      {
        operation: 'UPDATE',
        status: 'CONFLICT',
        target: { serverId: 7 },
        baseCurrency: 'BRL',
        conflict: { conflictType: 'BASE_CURRENCY_CHANGED' },
      },
    ])
  })
})

describe('claiming a batch', () => {
  it('marks as sent only what the send then carries', async () => {
    const update: QueueRequest = {
      resourceType: 'TRANSACTION',
      operation: 'UPDATE',
      clientResourceId: '7',
      serverId: 7,
      baseVersion: 0,
      payload: { amount: 20 },
      label: 'Mercado',
    }
    const refused = entry({
      operation: 'UPDATE',
      clientResourceId: '7',
      target: { serverId: 7 },
      baseVersion: 0,
      status: 'CONFLICT',
    })
    const edited = queueMutation(vault([refused]), update, '2026-07-01T00:00:05.000Z').payload
    // "Apply local": the refused change is queued again, as never sent.
    const queued: VaultPayload = {
      ...edited,
      outbox: edited.outbox.map((item) =>
        item.clientMutationId === refused.clientMutationId
          ? { ...item, status: 'PENDING', notOnServer: true }
          : item,
      ),
    }
    expect(queued.outbox.map((item) => item.notOnServer)).toEqual([true, true])

    const claimed = claimBatch(queued)!
    const send = vi.fn<SendBatch>(async () => {
      throw new TypeError('Failed to fetch')
    })
    const outcome = await replayOnce(claimed, send)

    const marked = claimed.outbox
      .filter((item) => !item.notOnServer)
      .map((item) => item.clientMutationId)
    const sent = send.mock.calls[0][0].map((envelope) => envelope.clientMutationId)
    expect(marked).toEqual(sent)

    // The second never left, so it can still be discarded.
    const waiting = outcome.payload.outbox[1]
    expect(discardEntry(outcome.payload, waiting, 'DISCARDED').outbox).toHaveLength(1)
  })
})

describe('backoff', () => {
  it('grows exponentially and never exceeds the ceiling', () => {
    const noJitter = () => 0.5
    expect(backoffDelay(1, noJitter)).toBe(RETRY_POLICY.baseDelayMs)
    expect(backoffDelay(2, noJitter)).toBe(RETRY_POLICY.baseDelayMs * 2)
    expect(backoffDelay(20, noJitter)).toBe(RETRY_POLICY.maxDelayMs)
  })

  it('spreads reconnect storms with jitter', () => {
    const low = backoffDelay(5, () => 0)
    const high = backoffDelay(5, () => 1)
    expect(low).toBeLessThan(high)
    expect(low).toBeGreaterThanOrEqual(RETRY_POLICY.baseDelayMs)
  })

  it('only considers an entry due once its delay has elapsed', () => {
    const future = entry({
      status: 'FAILED_RETRYABLE',
      nextAttemptAt: new Date(Date.now() + 60_000).toISOString(),
    })
    const past = entry({
      status: 'FAILED_RETRYABLE',
      nextAttemptAt: new Date(Date.now() - 1_000).toISOString(),
    })
    expect(isDue(future)).toBe(false)
    expect(isDue(past)).toBe(true)
    expect(isDue(entry({ status: 'PENDING' }))).toBe(true)
  })
})
