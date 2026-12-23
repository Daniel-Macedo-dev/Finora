import { describe, expect, it, vi } from 'vitest'
import { emptyPayload, type VaultPayload } from '../vaultCrypto'
import { discardEntry, queueMutation, removeUnanswered, type QueueRequest } from './queue'
import {
  claimBatch,
  mergeReplay,
  replayOnce,
  RETRY_POLICY,
  type SendBatch,
  type WireResult,
} from './replay'
import type { OutboxEntry } from './types'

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
