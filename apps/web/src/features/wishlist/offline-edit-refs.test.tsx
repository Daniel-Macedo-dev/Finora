import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, renderHook, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localId } from '../../offline/outbox/projection'
import { queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import {
  mergeReplay,
  replayOnce,
  type WireEnvelope,
  type WireResult,
} from '../../offline/outbox/replay'
import type { OutboxEntry, SyncResourceType } from '../../offline/outbox/types'
import { emptyPayload, type VaultPayload } from '../../offline/vaultCrypto'
import {
  useAddOption,
  useCreatePriceSnapshot,
  useCreateWishlistItem,
  useUpdateOption,
  useUpdatePriceSnapshot,
  useUpdateWishlistItem,
} from './api'
import type { PurchaseOption, WishlistItemDetail, WishlistItemSummary } from './types'
import WishlistItemPage from './WishlistItemPage'
import WishlistPage from './WishlistPage'

/**
 * Editing, without a connection, something that is still waiting to be sent. The
 * queue is the real one and the replay is the real one; only the server on the
 * other side is a stand-in that resolves parents the way the API does.
 */

const store = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  return {
    payload: null as unknown,
    queue: null as unknown,
    listeners,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
})

vi.mock('../../offline/VaultProvider', async (importOriginal) => {
  const { useSyncExternalStore } = await import('react')
  return {
    ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
    useOptionalVault: () => {
      const payload = useSyncExternalStore(store.subscribe, () => store.payload) as VaultPayload
      return {
        state: 'UNLOCKED_OFFLINE',
        entries: payload.outbox,
        mappings: payload.resourceMappings,
        counts: { total: payload.outbox.length },
        queue: store.queue,
      }
    },
  }
})

const vaultPayload = () => store.payload as VaultPayload

function setPayload(next: VaultPayload) {
  store.payload = next
  store.listeners.forEach((listener) => listener())
}

function entryOf(resourceType: SyncResourceType): OutboxEntry {
  const found = vaultPayload().outbox.filter((entry) => entry.resourceType === resourceType)
  expect(found).toHaveLength(1)
  return found[0]
}

const SERVER_OPTION: PurchaseOption = {
  id: 11,
  merchant: 'Loja A',
  kind: 'CASH',
  basePrice: 100,
  shipping: 50,
  fees: 5,
  nominalCost: 155,
  installmentCount: null,
  installmentAmount: null,
  creditCardId: null,
  creditCardName: null,
  notes: null,
  version: 1,
}

function serverItem(options: PurchaseOption[]): WishlistItemDetail {
  return {
    id: 7,
    name: 'Câmera',
    notes: null,
    category: null,
    currency: 'BRL',
    referencePrice: null,
    targetPrice: null,
    priority: 'HIGH',
    desiredDate: null,
    status: 'PLANNING',
    options,
    version: 2,
  }
}

const CATEGORY = { id: 5, name: 'Eletrônicos', type: 'EXPENSE', active: true }

/** GET answers, by path; anything else is a 404. */
let served: Record<string, unknown> = {}
let client: QueryClient

beforeEach(() => {
  setPayload(
    emptyPayload(
      { id: 1, displayName: 'Dona', email: 'owner@example.test' },
      '2026-07-01T00:00:00.000Z',
      [],
    ),
  )
  store.queue = async (request: QueueRequest) => {
    const result = queueMutation(vaultPayload(), request)
    setPayload(result.payload)
    return result.entry
  }
  served = {
    '/settings': { baseCurrency: 'BRL' },
    '/categories?type=EXPENSE': [CATEGORY],
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^\/api/, '')
      const found = (init?.method ?? 'GET') === 'GET' && path in served
      return new Response(JSON.stringify(found ? served[path] : {}), {
        status: found ? 200 : 404,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  })
  client.setQueryData(['settings'], served['/settings'])
  client.setQueryData(['categories', 'EXPENSE'], served['/categories?type=EXPENSE'])
})

afterEach(() => {
  cleanup()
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

function renderItemPage(id: number) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/wishlist/${id}`]}>
        <Routes>
          <Route path="/wishlist/:id" element={<WishlistItemPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/**
 * Sends the queue once. Parents resolve as in the API: by the client id of
 * something already applied, or by a server id that exists. `answerOnly` leaves
 * the other mutations unanswered, so they stay in the queue for later.
 */
async function sync(answerOnly?: SyncResourceType) {
  const sent: WireEnvelope[] = []
  const applied: WireEnvelope[] = []
  const byClientId = new Map<string, number>()
  for (const mapping of vaultPayload().resourceMappings) {
    byClientId.set(mapping.clientResourceId, mapping.serverId)
  }
  const serverIds = new Set([7, 11, 21, ...byClientId.values()])
  let nextId = 90
  const outcome = await replayOnce(vaultPayload(), async (envelopes) =>
    envelopes.flatMap((envelope): WireResult[] => {
      sent.push(envelope)
      if (answerOnly && envelope.resourceType !== answerOnly) return []
      const answer = {
        clientMutationId: envelope.clientMutationId,
        resourceType: envelope.resourceType,
        operation: envelope.operation,
        clientResourceId: envelope.target.clientResourceId ?? null,
        result: null,
        conflict: null,
      }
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
      if (unresolved) {
        return [{
          ...answer,
          status: 'REJECTED',
          resourceId: null,
          version: null,
          error: { code: 'SYNC_DEPENDENCY_NOT_FOUND', detail: 'Referência não encontrada.' },
        }]
      }
      const resourceId = envelope.target.serverId ?? (nextId += 1)
      serverIds.add(resourceId)
      if (envelope.target.clientResourceId) byClientId.set(envelope.target.clientResourceId, resourceId)
      applied.push(envelope)
      return [{ ...answer, status: 'APPLIED', resourceId, version: 0, error: null }]
    }),
  )
  setPayload(outcome.payload)
  return { sent, applied, outcome }
}

const ITEM = { name: 'Notebook', priority: 'HIGH' as const }
const OPTION = { merchant: 'Loja A', kind: 'CASH' as const, basePrice: 100, shipping: 0, fees: 0 }
const SNAPSHOT = {
  merchant: 'Loja A',
  paymentKind: 'CASH' as const,
  basePrice: 100,
  observedOn: '2026-07-01',
}

async function queueItem() {
  const { clientResourceId } = await run(useCreateWishlistItem, ITEM)
  return { clientResourceId, id: localId(clientResourceId) }
}

/** The option row, found by its own control: the store name is also a filter choice. */
const optionRow = async (merchant: string) =>
  (await screen.findByRole('button', { name: `Editar opção de ${merchant}` })).closest('li')!

async function save(dialogName: RegExp | string, label: RegExp, value: string, button: string) {
  const dialog = await screen.findByRole('dialog', { name: dialogName })
  const field = within(dialog).getByLabelText(label)
  await userEvent.clear(field)
  if (value) await userEvent.type(field, value)
  await userEvent.click(within(dialog).getByRole('button', { name: button }))
}

describe('editing something that is still waiting to be sent', () => {
  it('keeps the item of an option added and then edited on an item created offline', async () => {
    const item = await queueItem()
    renderItemPage(item.id)

    await userEvent.click(screen.getByRole('button', { name: 'Nova opção' }))
    const creating = await screen.findByRole('dialog', { name: 'Nova opção de compra' })
    await userEvent.type(within(creating).getByLabelText('Loja / vendedor'), 'Loja A')
    await userEvent.type(within(creating).getByLabelText(/Preço à vista/), '100')
    await userEvent.click(within(creating).getByRole('button', { name: 'Adicionar opção' }))

    await userEvent.click(await screen.findByRole('button', { name: 'Editar opção de Loja A' }))
    await save(/Editar opção/, /Preço à vista/, '150', 'Salvar opção')

    const option = entryOf('PURCHASE_OPTION')
    expect(option.operation).toBe('CREATE')
    expect(option.payload).toMatchObject({
      item: { clientResourceId: item.clientResourceId },
      basePrice: 150,
    })

    const { applied, outcome } = await sync()
    expect(applied.map((envelope) => envelope.resourceType)).toEqual([
      'WISHLIST_ITEM',
      'PURCHASE_OPTION',
    ])
    expect(outcome.rejected).toBe(0)
  })

  // No screen edits a queued price record today: this holds the hook's contract.
  it('keeps the item and the option of a price record on an item created offline', async () => {
    const item = await queueItem()
    const option = await run(() => useAddOption(item.id, item.clientResourceId), OPTION)
    await run(
      () =>
        useCreatePriceSnapshot(item.id, {
          itemClientResourceId: item.clientResourceId,
          optionClientResourceId: option.clientResourceId,
        }),
      { ...SNAPSHOT, clientRequestId: 'snapshot-1', updateLinkedOption: false },
    )

    await run(() => useUpdatePriceSnapshot(item.id), {
      id: localId('snapshot-1'),
      request: { ...SNAPSHOT, basePrice: 90 },
    })

    expect(entryOf('PRICE_SNAPSHOT').payload).toMatchObject({
      item: { clientResourceId: item.clientResourceId },
      purchaseOption: { clientResourceId: option.clientResourceId },
      basePrice: 90,
    })
    const { applied, outcome } = await sync()
    expect(applied).toHaveLength(3)
    expect(outcome.rejected).toBe(0)
  })

  // Same: hook contract only, for an item that is already on the server.
  it('keeps the option of a price record queued on a server item', async () => {
    client.setQueryData(['wishlist', 7], serverItem([SERVER_OPTION]))
    await run(() => useCreatePriceSnapshot(7), {
      ...SNAPSHOT,
      purchaseOptionId: 11,
      clientRequestId: 'snapshot-1',
      updateLinkedOption: false,
    })

    await run(() => useUpdatePriceSnapshot(7), {
      id: localId('snapshot-1'),
      request: { ...SNAPSHOT, basePrice: 90 },
    })

    expect(entryOf('PRICE_SNAPSHOT').payload).toMatchObject({
      item: { serverId: 7 },
      purchaseOption: { serverId: 11 },
      basePrice: 90,
    })
  })

  it('still names a valid item when the item was sent before the option is edited', async () => {
    const item = await queueItem()
    const option = await run(() => useAddOption(item.id, item.clientResourceId), OPTION)
    const unsent = entryOf('PURCHASE_OPTION')
    await sync('WISHLIST_ITEM')
    const serverId = vaultPayload().resourceMappings[0].serverId
    // Only the item left the device: the option is as it was before the send.
    setPayload({
      ...vaultPayload(),
      outbox: vaultPayload().outbox.map((entry) =>
        entry.clientMutationId === unsent.clientMutationId ? unsent : entry,
      ),
    })

    await run(() => useUpdateOption(serverId), {
      optionId: localId(option.clientResourceId),
      request: { ...OPTION, basePrice: 150 },
    })

    expect(entryOf('PURCHASE_OPTION').payload).toMatchObject({
      item: { clientResourceId: item.clientResourceId },
      basePrice: 150,
    })
    const { applied, outcome } = await sync()
    expect(applied.map((envelope) => envelope.resourceType)).toEqual(['PURCHASE_OPTION'])
    expect(outcome.rejected).toBe(0)
  })

  it('names a valid item in an edit waiting behind an option sent and not answered', async () => {
    const item = await queueItem()
    const option = await run(() => useAddOption(item.id, item.clientResourceId), OPTION)
    await sync('WISHLIST_ITEM')
    const serverId = vaultPayload().resourceMappings[0].serverId

    await run(() => useUpdateOption(serverId), {
      optionId: localId(option.clientResourceId),
      request: { ...OPTION, basePrice: 150 },
    })

    // The creation may be on the server, so it is asked again as it was.
    const queued = vaultPayload()
    expect(queued.outbox).toMatchObject([
      { operation: 'CREATE', payload: { basePrice: 100 } },
      {
        operation: 'UPDATE',
        payload: { item: { clientResourceId: item.clientResourceId }, basePrice: 150 },
      },
    ])

    const first = await sync()
    setPayload(mergeReplay(queued, queued, first.outcome))
    const second = await sync()

    expect(second.applied).toMatchObject([{ operation: 'UPDATE', payload: { basePrice: 150 } }])
    expect(first.outcome.rejected + second.outcome.rejected).toBe(0)
  })

  it('leaves the payload of records already on the server as it was', async () => {
    await run(() => useUpdateOption(7), { optionId: 11, request: OPTION, version: 1 })
    await run(() => useUpdatePriceSnapshot(7), {
      id: 21,
      request: { ...SNAPSHOT, purchaseOptionId: 11 },
      version: 1,
    })

    expect(entryOf('PURCHASE_OPTION').payload).toEqual({ item: { serverId: 7 }, ...OPTION })
    // The link the edit states is kept: without it the server would clear it.
    expect(entryOf('PRICE_SNAPSHOT').payload).toEqual({
      item: { serverId: 7 },
      purchaseOption: { serverId: 11 },
      ...SNAPSHOT,
    })
  })
})

describe('a queued change is the whole record', () => {
  it('keeps the category of an item created offline when its name is edited', async () => {
    const { clientResourceId } = await run(useCreateWishlistItem, { ...ITEM, categoryId: 5 })
    renderItemPage(localId(clientResourceId))
    expect(screen.getByText('Eletrônicos', { selector: 'dd' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Editar item' }))
    await save('Editar item', /Nome do item/, 'Notebook novo', 'Salvar')

    expect(entryOf('WISHLIST_ITEM').payload).toMatchObject({ name: 'Notebook novo', categoryId: 5 })
  })

  it('keeps a cleared shipping cleared when the merchant is edited next', async () => {
    served['/wishlist/7'] = serverItem([SERVER_OPTION])
    client.setQueryData(['wishlist', 7], served['/wishlist/7'])
    renderItemPage(7)

    await userEvent.click(screen.getByRole('button', { name: 'Editar opção de Loja A' }))
    await save(/Editar opção/, /Frete/, '', 'Salvar opção')
    await userEvent.click(await screen.findByRole('button', { name: 'Editar opção de Loja A' }))
    await save(/Editar opção/, /Loja \/ vendedor/, 'Loja B', 'Salvar opção')

    expect(entryOf('PURCHASE_OPTION').payload).toMatchObject({ merchant: 'Loja B', shipping: 0 })
    const row = await optionRow('Loja B')
    expect(row).not.toHaveTextContent('frete')
    expect(row).toHaveTextContent(/Custo total\s*R\$\s105,00/)
  })

  it('does not bring back a removed card, installments or note', async () => {
    served['/wishlist/7'] = serverItem([
      {
        ...SERVER_OPTION,
        kind: 'INSTALLMENT',
        installmentCount: 10,
        installmentAmount: 10,
        creditCardId: 3,
        creditCardName: 'Cartão azul',
        notes: 'Entrega expressa',
      },
    ])
    client.setQueryData(['wishlist', 7], served['/wishlist/7'])
    renderItemPage(7)

    await userEvent.click(screen.getByRole('button', { name: 'Editar opção de Loja A' }))
    const clearing = await screen.findByRole('dialog', { name: /Editar opção/ })
    await userEvent.click(within(clearing).getByRole('button', { name: 'À vista' }))
    await save(/Editar opção/, /Observações/, '', 'Salvar opção')

    const row = await optionRow('Loja A')
    expect(row).not.toHaveTextContent('Cartão azul')
    expect(row).not.toHaveTextContent('Entrega expressa')

    await userEvent.click(screen.getByRole('button', { name: 'Editar opção de Loja A' }))
    await save(/Editar opção/, /Loja \/ vendedor/, 'Loja B', 'Salvar opção')

    const { payload } = entryOf('PURCHASE_OPTION')
    expect(payload).toMatchObject({ merchant: 'Loja B', kind: 'CASH' })
    for (const key of ['installmentCount', 'installmentAmount', 'creditCardId', 'notes']) {
      expect(payload).not.toHaveProperty(key)
    }
  })

  it('shows on the list the target and date a queued edit cleared as cleared', async () => {
    const listed: WishlistItemSummary = {
      ...serverItem([]),
      notes: 'Antiga',
      referencePrice: 1500,
      targetPrice: 900,
      desiredDate: '2027-03-10',
      optionCount: 0,
      bestNominalCost: null,
      priceObservationCount: 1,
      latestObservedPrice: 1000,
      latestObservedOn: '2026-07-01',
      historicalMinimum: 1000,
      targetReached: false,
    }
    served['/wishlist'] = [listed]
    client.setQueryData(['wishlist'], served['/wishlist'])
    await run(useUpdateWishlistItem, { id: 7, request: ITEM, version: 2 })

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <WishlistPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    const row = screen.getByRole('link', { name: 'Notebook' }).closest('li')!
    expect(row).toHaveTextContent('Sem alvo')
    expect(row).not.toHaveTextContent('Data desejada')
    expect(row).not.toHaveTextContent('Alvo não atingido')
  })
})
