import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localId } from '../../offline/outbox/projection'
import { queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import { replayOnce, type WireResult } from '../../offline/outbox/replay'
import { emptyPayload, type VaultPayload } from '../../offline/vaultCrypto'
import WishlistItemPage from './WishlistItemPage'

/**
 * The queue can be sent while a form is open over a row that only existed in it.
 * What was typed must not disappear with the page, and saving it must not create
 * anything twice. The queue and the replay are the real ones.
 */

const WAITING =
  'Este registro ainda está aguardando envio. Envie-o pela central de sincronização e tente de novo.'

const store = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  return {
    state: 'UNLOCKED_OFFLINE',
    payload: null as unknown,
    version: 0,
    listeners,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
})

vi.mock('../../offline/VaultProvider', async (importOriginal) => {
  const { useSyncExternalStore } = await import('react')
  const queueModule = await import('../../offline/outbox/queue')
  return {
    ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
    useOptionalVault: () => {
      useSyncExternalStore(store.subscribe, () => store.version)
      const payload = store.payload as VaultPayload
      return {
        state: store.state,
        entries: payload.outbox,
        mappings: payload.resourceMappings,
        counts: { total: payload.outbox.length },
        queue: async (request: QueueRequest) => {
          const result = queueModule.queueMutation(store.payload as VaultPayload, request)
          store.payload = result.payload
          store.version += 1
          store.listeners.forEach((listener) => listener())
          return result.entry
        },
      }
    },
  }
})

const vaultPayload = () => store.payload as VaultPayload

function publish(payload: VaultPayload, state = store.state) {
  store.payload = payload
  store.state = state
  store.version += 1
  store.listeners.forEach((listener) => listener())
}

function queue(request: Omit<QueueRequest, 'baseVersion' | 'operation' | 'label'>) {
  publish(
    queueMutation(vaultPayload(), {
      operation: 'CREATE',
      baseVersion: null,
      baseCurrency: 'BRL',
      label: 'x',
      ...request,
    }).payload,
  )
}

const ITEM_ID = localId('item-1')
const OPTION_ID = localId('option-1')
const SERVER_ITEM_ID = 90
const SERVER_OPTION_ID = 91

const option = {
  id: SERVER_OPTION_ID, merchant: 'Loja A', kind: 'CASH', basePrice: 100, shipping: 0, fees: 0,
  nominalCost: 100, installmentCount: null, installmentAmount: null, creditCardId: null,
  creditCardName: null, notes: null, version: 0,
}
const serverItem = (options: unknown[]) => ({
  id: SERVER_ITEM_ID, name: 'Notebook', notes: null, category: null, currency: 'BRL',
  referencePrice: null, targetPrice: null, priority: 'HIGH', desiredDate: null,
  status: 'PLANNING', options, version: 0,
})

let writes: { request: string; body: Record<string, unknown> }[] = []
/** Set by a test to make the item's own read fail, as when the connection drops. */
let itemReadFails = false
/** The options the server's item answers with. */
let serverOptions: unknown[] = [option]
/** Set by a test to make the settings unreadable. */
let settingsFail = false
/** The observations the server's item answers with. */
let serverObservations: unknown[] = []

beforeEach(() => {
  writes = []
  itemReadFails = false
  serverOptions = [option]
  settingsFail = false
  serverObservations = []
  store.state = 'UNLOCKED_OFFLINE'
  store.payload = emptyPayload(
    { id: 1, displayName: 'Dona', email: 'owner@example.test' },
    '2026-07-01T00:00:00.000Z',
    [],
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^.*\/api/, '')
      const method = init?.method ?? 'GET'
      if (method !== 'GET') {
        writes.push({ request: `${method} ${path}`, body: JSON.parse(String(init?.body ?? '{}')) })
      }
      if (itemReadFails && method === 'GET' && path === `/wishlist/${SERVER_ITEM_ID}`) {
        throw new TypeError('offline')
      }
      // The analysis is not what is under test: its section may say it failed.
      if (path.endsWith('/analysis')) return new Response('{}', { status: 404 })
      if (settingsFail && path.startsWith('/settings')) return new Response('{}', { status: 500 })
      const body =
        path === `/wishlist/${SERVER_ITEM_ID}`
          ? serverItem(serverOptions)
          : path.startsWith('/settings')
            ? { baseCurrency: 'BRL' }
            : path.includes('price-history-series')
              ? { from: '', to: '', points: [] }
              : path.includes('price-history-summary')
                ? { observationCount: 0, latestObservedBestCost: null, historicalMinimum: null,
                    historicalAverage: null, percentageChange: null, targetReached: null,
                    distanceToTarget: null, targetPrice: null }
                : path.includes('price-snapshots')
                  ? { content: serverObservations, page: 0, size: 20,
                      totalElements: serverObservations.length, totalPages: 1 }
                  : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

let path = ''
function Where() {
  path = useLocation().pathname
  return null
}

let client: QueryClient

function renderPage(id: number, { cachedSettings = true } = {}) {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  if (cachedSettings) client.setQueryData(['settings'], { baseCurrency: 'BRL' })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/wishlist/${id}`]}>
        <Where />
        <Routes>
          <Route path="/wishlist/:id" element={<WishlistItemPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return userEvent.setup()
}

/** The connection returns and everything queued is applied. */
async function syncOnline() {
  const ids: Record<string, number> = { 'item-1': SERVER_ITEM_ID, 'option-1': SERVER_OPTION_ID }
  const outcome = await replayOnce(vaultPayload(), async (envelopes) =>
    envelopes.map((envelope): WireResult => ({
      clientMutationId: envelope.clientMutationId,
      resourceType: envelope.resourceType,
      operation: envelope.operation,
      status: 'APPLIED',
      clientResourceId: envelope.target.clientResourceId ?? null,
      resourceId: ids[envelope.target.clientResourceId ?? ''] ?? 99,
      version: 0,
      result: null,
      conflict: null,
      error: null,
    })),
  )
  act(() => publish(outcome.payload, 'UNLOCKED_ONLINE'))
}

const queueItem = () =>
  queue({
    resourceType: 'WISHLIST_ITEM',
    clientResourceId: 'item-1',
    payload: { name: 'Notebook', priority: 'HIGH' },
  })

const queueOption = (item: object) =>
  queue({
    resourceType: 'PURCHASE_OPTION',
    clientResourceId: 'option-1',
    payload: { item, merchant: 'Loja A', kind: 'CASH', basePrice: 100 },
    dependencies: 'clientResourceId' in item ? ['item-1'] : [],
  })

async function dialogNamed(name: RegExp | string) {
  return within(await screen.findByRole('dialog', { name }))
}

const sent = () => writes.map((write) => write.request)

/** The form is still the one on screen, holding what was typed. */
function expectTyped(value: string) {
  expect(screen.getByDisplayValue(value)).toBeInTheDocument()
}

describe('a form open on an item created offline when the queue is sent', () => {
  it('keeps the typed item edit and saves it on the server item', async () => {
    queueItem()
    const person = renderPage(ITEM_ID)
    await person.click(screen.getByRole('button', { name: 'Editar item' }))
    const dialog = await dialogNamed('Editar item')
    await person.clear(dialog.getByLabelText('Nome do item'))
    await person.type(dialog.getByLabelText('Nome do item'), 'Notebook novo')

    await syncOnline()

    expectTyped('Notebook novo')
    expect(path).toBe(`/wishlist/${ITEM_ID}`)
    await person.click(dialog.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(sent()).toEqual([`PUT /wishlist/${SERVER_ITEM_ID}`]))
    expect(writes[0].body).toMatchObject({ name: 'Notebook novo' })
    await waitFor(() => expect(path).toBe(`/wishlist/${SERVER_ITEM_ID}`))
  })

  it('follows the synced item once the form is closed', async () => {
    queueItem()
    const person = renderPage(ITEM_ID)
    await person.click(screen.getByRole('button', { name: 'Editar item' }))
    const dialog = await dialogNamed('Editar item')
    await syncOnline()

    await person.click(dialog.getByRole('button', { name: 'Cancelar' }))

    await waitFor(() => expect(path).toBe(`/wishlist/${SERVER_ITEM_ID}`))
    expect(sent()).toEqual([])
  })

  it('keeps a typed new option and adds it once', async () => {
    queueItem()
    const person = renderPage(ITEM_ID)
    await person.click(screen.getByRole('button', { name: 'Nova opção' }))
    const dialog = await dialogNamed('Nova opção de compra')
    await person.type(dialog.getByLabelText('Loja / vendedor'), 'Loja B')
    await person.type(dialog.getByLabelText(/Preço à vista/), '80')

    await syncOnline()

    expectTyped('Loja B')
    await person.click(dialog.getByRole('button', { name: 'Adicionar opção' }))
    await waitFor(() => expect(sent()).toEqual([`POST /wishlist/${SERVER_ITEM_ID}/options`]))
  })

  it('keeps a typed option edit and saves it on the server option', async () => {
    queueItem()
    queueOption({ clientResourceId: 'item-1' })
    const person = renderPage(ITEM_ID)
    await person.click(screen.getByRole('button', { name: 'Editar opção de Loja A' }))
    const dialog = await dialogNamed(/Editar opção/)
    await person.clear(dialog.getByLabelText('Loja / vendedor'))
    await person.type(dialog.getByLabelText('Loja / vendedor'), 'Loja C')

    await syncOnline()

    expectTyped('Loja C')
    await person.click(dialog.getByRole('button', { name: 'Salvar opção' }))
    await waitFor(() =>
      expect(sent()).toEqual([`PUT /wishlist/${SERVER_ITEM_ID}/options/${SERVER_OPTION_ID}`]),
    )
  })

  it('keeps a typed price observation and its option, and records it once', async () => {
    queueItem()
    queueOption({ clientResourceId: 'item-1' })
    const person = renderPage(ITEM_ID)
    await person.click(screen.getByRole('button', { name: 'Registrar preço' }))
    const dialog = await dialogNamed('Registrar preço')
    await person.selectOptions(dialog.getByLabelText('Associar a uma opção atual'), String(OPTION_ID))
    await person.type(dialog.getByLabelText('Observações'), 'Vi na vitrine')

    await syncOnline()

    expectTyped('Vi na vitrine')
    await person.click(dialog.getByRole('button', { name: 'Salvar no histórico' }))
    await waitFor(() =>
      expect(sent()).toEqual([`POST /wishlist/${SERVER_ITEM_ID}/price-snapshots`]),
    )
    expect(writes[0].body).toMatchObject({ purchaseOptionId: SERVER_OPTION_ID })
  })

  it('keeps the form when the queued item is discarded, and refuses the save', async () => {
    queueItem()
    const person = renderPage(ITEM_ID)
    await person.click(screen.getByRole('button', { name: 'Nova opção' }))
    const dialog = await dialogNamed('Nova opção de compra')
    await person.type(dialog.getByLabelText('Loja / vendedor'), 'Loja B')
    await person.type(dialog.getByLabelText(/Preço à vista/), '80')

    act(() => publish({ ...vaultPayload(), outbox: [] }, 'UNLOCKED_ONLINE'))

    expectTyped('Loja B')
    await person.click(dialog.getByRole('button', { name: 'Adicionar opção' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent(WAITING)
    expect(sent()).toEqual([])
  })
})

const queueYenItem = () =>
  queue({
    resourceType: 'WISHLIST_ITEM',
    clientResourceId: 'item-1',
    payload: { name: 'Notebook', priority: 'HIGH', currency: 'JPY' },
  })

const formText = (dialog: Awaited<ReturnType<typeof dialogNamed>>) =>
  dialog.getByLabelText(/Preço à vista/).closest('form')!.textContent

describe('the currency of an option form open when the queue is sent', () => {
  it('stays the yen of the item for a new option, and saves it on the server item', async () => {
    queueYenItem()
    const person = renderPage(ITEM_ID)
    await person.click(screen.getByRole('button', { name: 'Nova opção' }))
    const dialog = await dialogNamed('Nova opção de compra')
    await person.type(dialog.getByLabelText('Loja / vendedor'), 'Loja B')
    await person.type(dialog.getByLabelText(/Preço à vista/), '1500')
    expect(formText(dialog)).toContain('(JPY)')

    await syncOnline()

    expect(formText(dialog)).toContain('(JPY)')
    expect(formText(dialog)).not.toContain('(BRL)')
    await person.click(dialog.getByRole('button', { name: 'Adicionar opção' }))
    await waitFor(() => expect(sent()).toEqual([`POST /wishlist/${SERVER_ITEM_ID}/options`]))
    expect(writes[0].body).toMatchObject({ basePrice: 1500 })
  })

  it('stays the yen of the item for an edited option, and saves it on the server option', async () => {
    queueYenItem()
    queueOption({ clientResourceId: 'item-1' })
    const person = renderPage(ITEM_ID)
    await person.click(screen.getByRole('button', { name: 'Editar opção de Loja A' }))
    const dialog = await dialogNamed(/Editar opção/)
    await person.clear(dialog.getByLabelText(/Preço à vista/))
    await person.type(dialog.getByLabelText(/Preço à vista/), '1500')

    await syncOnline()

    expect(formText(dialog)).toContain('(JPY)')
    expect(formText(dialog)).not.toContain('(BRL)')
    await person.click(dialog.getByRole('button', { name: 'Salvar opção' }))
    await waitFor(() =>
      expect(sent()).toEqual([`PUT /wishlist/${SERVER_ITEM_ID}/options/${SERVER_OPTION_ID}`]),
    )
    expect(writes[0].body).toMatchObject({ basePrice: 1500 })
  })

  it.each([
    ['option', 'Nova opção', 'Nova opção de compra', /Preço à vista/],
    ['observation', 'Registrar preço', 'Registrar preço', /^Preço$/],
  ])(
    'is the one a sent item was queued in for a new %s, though the base has moved',
    async (kind, opener, title, price) => {
      queueItem()
      const person = renderPage(ITEM_ID)
      await person.click(screen.getByRole('button', { name: opener }))
      const dialog = await dialogNamed(title)
      await person.type(dialog.getByLabelText(price), '80')
      client.setQueryData(['settings'], { baseCurrency: 'JPY' })

      await syncOnline()

      const form = dialog.getByLabelText(price).closest('form')!
      // Reais have centavos, yen does not: the field still asks for them.
      expect(dialog.getByLabelText(price)).toHaveAttribute('inputmode', 'decimal')
      if (kind === 'option') expect(form.textContent).toContain('(BRL)')
      expect(form.textContent).not.toContain('(JPY)')
    },
  )

  it('stays the one a queued item was stamped with, when the base moved before the form opens', async () => {
    queueItem()
    const person = renderPage(ITEM_ID)
    client.setQueryData(['settings'], { baseCurrency: 'JPY' })
    await person.click(screen.getByRole('button', { name: 'Nova opção' }))
    const dialog = await dialogNamed('Nova opção de compra')

    expect(formText(dialog)).toContain('(BRL)')
    expect(formText(dialog)).not.toContain('(JPY)')
  })

  it('is none, and nothing is saved, when neither the item nor the base names one', async () => {
    settingsFail = true
    queueItem()
    const person = renderPage(ITEM_ID, { cachedSettings: false })
    await person.click(screen.getByRole('button', { name: 'Nova opção' }))
    const dialog = await dialogNamed('Nova opção de compra')
    await person.type(dialog.getByLabelText('Loja / vendedor'), 'Loja B')
    await person.type(dialog.getByLabelText(/Preço à vista/), '80')

    expect(formText(dialog)).not.toContain('(BRL)')
    await person.click(dialog.getByRole('button', { name: 'Adicionar opção' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent('Moeda do item indisponível.')
    expect(vaultPayload().outbox).toHaveLength(1)
  })
})

describe('a chosen option sent before the item is read again', () => {
  async function chosenThenSent() {
    serverOptions = []
    store.state = 'UNLOCKED_ONLINE'
    queueOption({ serverId: SERVER_ITEM_ID })
    const person = renderPage(SERVER_ITEM_ID)
    await person.click(await screen.findByRole('button', { name: 'Registrar preço' }))
    const dialog = await dialogNamed('Registrar preço')
    const select = dialog.getByLabelText('Associar a uma opção atual')
    await person.selectOptions(select, String(OPTION_ID))

    itemReadFails = true
    await syncOnline()
    return { person, dialog, select }
  }

  it('stays on screen, and is saved under its server id', async () => {
    const { person, dialog, select } = await chosenThenSent()

    expect(select).toHaveValue(String(OPTION_ID))
    expect(select).toHaveDisplayValue(/Loja A/)
    await person.click(dialog.getByRole('button', { name: 'Salvar no histórico' }))

    await waitFor(() =>
      expect(sent()).toEqual([`POST /wishlist/${SERVER_ITEM_ID}/price-snapshots`]),
    )
    expect(writes[0].body).toMatchObject({ purchaseOptionId: SERVER_OPTION_ID })
  })

  it('can still be taken off', async () => {
    const { person, dialog, select } = await chosenThenSent()

    await person.selectOptions(select, '')
    await person.click(dialog.getByRole('button', { name: 'Salvar no histórico' }))

    await waitFor(() => expect(sent()).toHaveLength(1))
    expect(writes[0].body).toMatchObject({ purchaseOptionId: null })
  })
})

describe('an observation edit open on a queued option when the queue is sent', () => {
  async function editLinkedToQueuedOption() {
    serverOptions = []
    serverObservations = [{
      id: 21, purchaseOptionId: null, linkedOptionAvailable: false, seriesKey: 'MERCHANT:Loja Z',
      merchant: 'Loja Z', paymentKind: 'CASH', basePrice: 100, shipping: 0, fees: 0,
      nominalCost: 100, installmentCount: null, installmentAmount: null,
      observedOn: '2026-07-01', offerUrl: null, notes: null, version: 4,
    }]
    store.state = 'UNLOCKED_ONLINE'
    queueOption({ serverId: SERVER_ITEM_ID })
    const person = renderPage(SERVER_ITEM_ID)
    await person.click(await screen.findByRole('button', { name: 'Ações da observação de Loja Z' }))
    await person.click(await screen.findByRole('menuitem', { name: /Editar observação/ }))
    const dialog = await dialogNamed('Editar observação')
    await person.selectOptions(dialog.getByLabelText('Associar a uma opção atual'), String(OPTION_ID))
    return { person, dialog }
  }

  it('saves the link under the server id of the option, with nothing left queued', async () => {
    const { person, dialog } = await editLinkedToQueuedOption()
    await syncOnline()
    expect(vaultPayload().outbox).toEqual([])

    await person.click(dialog.getByRole('button', { name: 'Salvar no histórico' }))

    await waitFor(() =>
      expect(sent()).toEqual([`PUT /wishlist/${SERVER_ITEM_ID}/price-snapshots/21`]),
    )
    expect(writes[0].body).toMatchObject({ purchaseOptionId: SERVER_OPTION_ID })
  })

  it('still says the option is waiting to be sent while it is', async () => {
    const { person, dialog } = await editLinkedToQueuedOption()

    await person.click(dialog.getByRole('button', { name: 'Salvar no histórico' }))

    expect(await dialog.findByRole('alert')).toHaveTextContent(WAITING)
    expect(sent()).toEqual([])
  })
})

describe('a form open on a server item', () => {
  it('keeps a queued option edit, and its option in the price form, through the send', async () => {
    store.state = 'UNLOCKED_ONLINE'
    queueOption({ serverId: SERVER_ITEM_ID })
    const person = renderPage(SERVER_ITEM_ID)
    await screen.findByRole('button', { name: 'Registrar preço' })
    await person.click(screen.getByRole('button', { name: 'Registrar preço' }))
    const dialog = await dialogNamed('Registrar preço')
    const select = dialog.getByLabelText('Associar a uma opção atual')
    await person.selectOptions(select, String(OPTION_ID))

    await syncOnline()

    await waitFor(() => expect(select).toHaveValue(String(SERVER_OPTION_ID)))
    await person.click(dialog.getByRole('button', { name: 'Salvar no histórico' }))
    await waitFor(() =>
      expect(sent()).toEqual([`POST /wishlist/${SERVER_ITEM_ID}/price-snapshots`]),
    )
    expect(writes[0].body).toMatchObject({ purchaseOptionId: SERVER_OPTION_ID })
  })

  it.each([
    ['item', 'Editar item', 'Editar item', 'Nome do item'],
    ['option', 'Nova opção', 'Nova opção de compra', 'Loja / vendedor'],
    ['price', 'Registrar preço', 'Registrar preço', 'Observações'],
  ])('keeps the typed %s form when reading the item again fails', async (_, open, title, field) => {
    store.state = 'UNLOCKED_ONLINE'
    const person = renderPage(SERVER_ITEM_ID)
    await person.click(await screen.findByRole('button', { name: open }))
    const dialog = await dialogNamed(title)
    await person.clear(dialog.getByLabelText(field))
    await person.type(dialog.getByLabelText(field), 'digitado')

    itemReadFails = true
    await act(async () => {
      await client.refetchQueries({ queryKey: ['wishlist', SERVER_ITEM_ID], exact: true })
      // Observers are told on a timer: let the page draw the failure.
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(client.getQueryState(['wishlist', SERVER_ITEM_ID])?.status).toBe('error')

    expectTyped('digitado')
  })
})
