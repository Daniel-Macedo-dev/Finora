import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localId } from '../../offline/outbox/projection'
import { queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import { replayOnce, type WireEnvelope, type WireResult } from '../../offline/outbox/replay'
import type { OutboxEntry, SyncResourceType } from '../../offline/outbox/types'
import { emptyPayload, type VaultPayload } from '../../offline/vaultCrypto'
import EditAndRetryDialog from '../offline-sync/EditAndRetryDialog'
import {
  useAddOption,
  useCreatePriceSnapshot,
  useCreateWishlistItem,
  useUpdateOption,
  useUpdatePriceSnapshot,
} from './api'

/**
 * How a queued change names its parents: a server id when the server named the
 * parent, the client id of one created offline, and never a local list number.
 * The queue and the replay are the real ones.
 */

const WAITING =
  'Este registro ainda está aguardando envio. Envie-o pela central de sincronização e tente de novo.'

const store = vi.hoisted(() => ({
  payload: null as unknown,
  queue: null as unknown,
  reviseAndRetry: null as unknown,
}))

vi.mock('../../offline/VaultProvider', () => {
  const vault = () => {
    const payload = store.payload as VaultPayload
    return {
      state: 'UNLOCKED_OFFLINE',
      entries: payload.outbox,
      mappings: payload.resourceMappings,
      queue: store.queue,
      reviseAndRetry: store.reviseAndRetry,
    }
  }
  return { useVault: vault, useOptionalVault: vault }
})

const vaultPayload = () => store.payload as VaultPayload
let client: QueryClient

beforeEach(() => {
  store.payload = emptyPayload(
    { id: 1, displayName: 'Dona', email: 'owner@example.test' },
    '2026-07-01T00:00:00.000Z',
    [],
  )
  store.queue = async (request: QueueRequest) => {
    const result = queueMutation(vaultPayload(), request)
    store.payload = result.payload
    return result.entry
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })),
  )
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  client.setQueryData(['settings'], { baseCurrency: 'BRL' })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

async function run<T>(hook: () => { mutateAsync: (input: T) => Promise<unknown> }, input: T) {
  const rendered = renderHook(hook, { wrapper })
  let result: unknown
  await act(async () => {
    result = await rendered.result.current.mutateAsync(input)
  })
  rendered.unmount()
  return result as { clientResourceId: string }
}

/** Sends the queue once; a server id is unknown unless listed or applied here. */
async function sync(answerOnly?: SyncResourceType) {
  const applied: WireEnvelope[] = []
  const byClientId = new Map(
    vaultPayload().resourceMappings.map((mapping) => [mapping.clientResourceId, mapping.serverId]),
  )
  const serverIds = new Set([7, 11, 21, ...byClientId.values()])
  let nextId = 90
  const outcome = await replayOnce(vaultPayload(), async (envelopes) =>
    envelopes.flatMap((envelope): WireResult[] => {
      if (answerOnly && envelope.resourceType !== answerOnly) return []
      const refs = envelope.payload as Partial<
        Record<'item' | 'purchaseOption', { serverId?: number; clientResourceId?: string }>
      >
      const unresolved = [envelope.operation === 'CREATE' ? refs.item : undefined, refs.purchaseOption]
        .filter((ref) => ref !== undefined)
        .some((ref) =>
          ref.serverId !== undefined
            ? !serverIds.has(ref.serverId)
            : !byClientId.has(ref.clientResourceId ?? ''),
        )
      const resourceId = unresolved ? null : (envelope.target.serverId ?? (nextId += 1))
      if (resourceId !== null) {
        serverIds.add(resourceId)
        if (envelope.target.clientResourceId) byClientId.set(envelope.target.clientResourceId, resourceId)
        applied.push(envelope)
      }
      return [{
        clientMutationId: envelope.clientMutationId,
        resourceType: envelope.resourceType,
        operation: envelope.operation,
        clientResourceId: envelope.target.clientResourceId ?? null,
        status: unresolved ? 'REJECTED' : 'APPLIED',
        resourceId,
        version: unresolved ? null : 0,
        result: null,
        conflict: null,
        error: unresolved ? { code: 'SYNC_DEPENDENCY_NOT_FOUND', detail: 'Referência.' } : null,
      }]
    }),
  )
  store.payload = outcome.payload
  return { applied, outcome }
}

function entryOf(resourceType: SyncResourceType): OutboxEntry {
  const found = vaultPayload().outbox.filter((entry) => entry.resourceType === resourceType)
  expect(found).toHaveLength(1)
  return found[0]
}

const ITEM = { name: 'Notebook', priority: 'HIGH' as const }
const OPTION = { merchant: 'Loja A', kind: 'CASH' as const, basePrice: 100, shipping: 0, fees: 0 }
/** What the edit dialog sends for an observation linked to server option 11. */
const OBSERVATION = {
  merchant: 'Loja A',
  paymentKind: 'CASH' as const,
  basePrice: 100,
  observedOn: '2026-07-01',
  purchaseOptionId: 11,
}
const create = (extra: object = {}) => ({
  ...OBSERVATION,
  clientRequestId: 'snapshot-1',
  updateLinkedOption: false,
  ...extra,
})

async function queueOption() {
  const option = await run(() => useAddOption(7), OPTION)
  return { clientResourceId: option.clientResourceId, id: localId(option.clientResourceId) }
}

async function queueItem() {
  const item = await run(useCreateWishlistItem, ITEM)
  return { clientResourceId: item.clientResourceId, id: localId(item.clientResourceId) }
}

const edit = (itemId: number, id: number, request: object) =>
  run(() => useUpdatePriceSnapshot(itemId), { id, request: { ...OBSERVATION, ...request }, version: 1 })

describe('the option link of an observation edited offline', () => {
  it('stays when only the notes change', async () => {
    await edit(7, 21, { notes: 'Frete incluso' })

    expect(entryOf('PRICE_SNAPSHOT').payload).toMatchObject({
      purchaseOption: { serverId: 11 },
      notes: 'Frete incluso',
    })
  })

  it('names a queued option by its client id and waits for it', async () => {
    const option = await queueOption()

    await edit(7, 21, { purchaseOptionId: option.id })

    expect(entryOf('PRICE_SNAPSHOT').payload.purchaseOption).toEqual({
      clientResourceId: option.clientResourceId,
    })
    expect(entryOf('PRICE_SNAPSHOT').dependencies).toEqual([option.clientResourceId])
    const { applied, outcome } = await sync()
    expect(applied.map((envelope) => envelope.resourceType)).toEqual([
      'PURCHASE_OPTION',
      'PRICE_SNAPSHOT',
    ])
    expect(outcome.rejected).toBe(0)
  })

  it.each([
    ['edit', () => edit(7, 21, { purchaseOptionId: -41 })],
    ['creation', () => run(() => useCreatePriceSnapshot(7), create({ purchaseOptionId: -41 }))],
  ])('refuses an %s naming a queued option that is not found', async (_, attempt) => {
    await expect(attempt()).rejects.toThrow(WAITING)

    expect(vaultPayload().outbox).toEqual([])
  })

  it('is cleared, with its wait, when the person removes it', async () => {
    const option = await queueOption()
    await edit(7, 21, { purchaseOptionId: option.id })

    await edit(7, 21, { purchaseOptionId: null })

    expect(entryOf('PRICE_SNAPSHOT').payload).not.toHaveProperty('purchaseOption')
    expect(entryOf('PRICE_SNAPSHOT').dependencies).toEqual([])
  })

  it('is cleared on an observation still waiting to be created too', async () => {
    const option = await queueOption()
    await run(() => useCreatePriceSnapshot(7), create({ purchaseOptionId: option.id }))

    await edit(7, localId('snapshot-1'), { purchaseOptionId: null })

    expect(entryOf('PRICE_SNAPSHOT').operation).toBe('CREATE')
    expect(entryOf('PRICE_SNAPSHOT').payload).not.toHaveProperty('purchaseOption')
    expect(entryOf('PRICE_SNAPSHOT').dependencies).toEqual([])
  })

  it('can be changed on an observation still waiting to be created', async () => {
    const option = await queueOption()
    await run(() => useCreatePriceSnapshot(7), create())

    await edit(7, localId('snapshot-1'), { purchaseOptionId: option.id })

    expect(entryOf('PRICE_SNAPSHOT').payload.purchaseOption).toEqual({
      clientResourceId: option.clientResourceId,
    })
    expect(entryOf('PRICE_SNAPSHOT').dependencies).toEqual([option.clientResourceId])
  })
})

describe('a parent sent while its form was open', () => {
  it('is named by its client id when an option is added under it', async () => {
    const item = await queueItem()
    await sync()

    await run(() => useAddOption(item.id), OPTION)

    expect(entryOf('PURCHASE_OPTION').payload.item).toEqual({
      clientResourceId: item.clientResourceId,
    })
    expect((await sync()).outcome.rejected).toBe(0)
  })

  it('is named by its client id when an observation is recorded under it', async () => {
    const item = await queueItem()
    const option = await run(() => useAddOption(item.id, item.clientResourceId), OPTION)
    await sync()

    await run(
      () => useCreatePriceSnapshot(item.id),
      create({ purchaseOptionId: localId(option.clientResourceId) }),
    )

    expect(entryOf('PRICE_SNAPSHOT').payload).toMatchObject({
      item: { clientResourceId: item.clientResourceId },
      purchaseOption: { clientResourceId: option.clientResourceId },
    })
    expect((await sync()).outcome.rejected).toBe(0)
  })
})

/** A queue saved by an older version can name a parent by its list number. */
describe('a queued record naming its parent by a local number', () => {
  function spoil(resourceType: SyncResourceType, refs: Record<string, number>) {
    store.payload = {
      ...vaultPayload(),
      outbox: vaultPayload().outbox.map((entry) =>
        entry.resourceType === resourceType
          ? {
              ...entry,
              payload: {
                ...entry.payload,
                ...Object.fromEntries(
                  Object.entries(refs).map(([key, serverId]) => [key, { serverId }]),
                ),
              },
            }
          : entry,
      ),
    }
  }

  it('names the item by its client id when the option is edited', async () => {
    const item = await queueItem()
    const option = await run(() => useAddOption(item.id, item.clientResourceId), OPTION)
    spoil('PURCHASE_OPTION', { item: item.id })

    await run(() => useUpdateOption(item.id), {
      optionId: localId(option.clientResourceId),
      request: { ...OPTION, basePrice: 150 },
    })

    expect(entryOf('PURCHASE_OPTION').payload.item).toEqual({
      clientResourceId: item.clientResourceId,
    })
    expect((await sync()).outcome.rejected).toBe(0)
  })

  it('names both parents by client id when the observation is edited', async () => {
    const item = await queueItem()
    const option = await run(() => useAddOption(item.id, item.clientResourceId), OPTION)
    await run(
      () =>
        useCreatePriceSnapshot(item.id, {
          itemClientResourceId: item.clientResourceId,
          optionClientResourceId: option.clientResourceId,
        }),
      create({ purchaseOptionId: localId(option.clientResourceId) }),
    )
    spoil('PRICE_SNAPSHOT', { item: item.id, purchaseOption: localId(option.clientResourceId) })

    await edit(item.id, localId('snapshot-1'), { purchaseOptionId: undefined })

    expect(entryOf('PRICE_SNAPSHOT').payload).toMatchObject({
      item: { clientResourceId: item.clientResourceId },
      purchaseOption: { clientResourceId: option.clientResourceId },
    })
    expect((await sync()).outcome.rejected).toBe(0)
  })

  it('is refused when no such parent can be found', async () => {
    const option = await queueOption()
    spoil('PURCHASE_OPTION', { item: -41 })

    await expect(
      run(() => useUpdateOption(-41), { optionId: option.id, request: OPTION }),
    ).rejects.toThrow(WAITING)
  })

  it('names the item by its client id when a refused option is edited and retried', async () => {
    const item = await queueItem()
    await run(() => useAddOption(item.id, item.clientResourceId), OPTION)
    spoil('PURCHASE_OPTION', { item: item.id })
    const reviseAndRetry = vi.fn().mockResolvedValue(undefined)
    store.reviseAndRetry = reviseAndRetry
    render(
      <EditAndRetryDialog entry={entryOf('PURCHASE_OPTION')} onClose={vi.fn()} />,
      { wrapper },
    )

    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Salvar e tentar de novo' }))

    await waitFor(() => expect(reviseAndRetry).toHaveBeenCalled())
    expect(reviseAndRetry.mock.calls[0][1]).toMatchObject({
      item: { clientResourceId: item.clientResourceId },
    })
  })
})
