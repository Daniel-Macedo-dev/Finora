import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localId } from '../../offline/outbox/projection'
import { queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import { replayOnce, type WireResult } from '../../offline/outbox/replay'
import type { OutboxEntry, SyncResourceType } from '../../offline/outbox/types'
import { emptyPayload, type VaultPayload } from '../../offline/vaultCrypto'
import WishlistItemPage from './WishlistItemPage'

/**
 * A server record changed offline more than once. The second change replaces the
 * first one in the queue, so its form has to start from what the first one left,
 * and a delete must not wait for anything. The queue is the real one.
 */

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

function publish(payload: VaultPayload) {
  store.payload = payload
  store.version += 1
  store.listeners.forEach((listener) => listener())
}

function queue(request: Partial<QueueRequest> & Pick<QueueRequest, 'resourceType' | 'clientResourceId' | 'payload'>) {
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

const ITEM_ID = 90
const OPTION_ID = localId('option-1')

const OBSERVATION = {
  id: 21, purchaseOptionId: null, linkedOptionAvailable: false, seriesKey: 'MERCHANT:Loja Z',
  merchant: 'Loja Z', paymentKind: 'CASH', basePrice: 100, shipping: 0, fees: 0, nominalCost: 100,
  installmentCount: null, installmentAmount: null, observedOn: '2026-07-01', offerUrl: null,
  notes: null, version: 4,
}

const SERVER_OPTION = {
  id: 91, merchant: 'Loja B', kind: 'CASH', basePrice: 100, shipping: 0, fees: 0, nominalCost: 100,
  installmentCount: null, installmentAmount: null, creditCardId: null, creditCardName: null,
  notes: null, version: 0,
}

let serverOptions: unknown[] = []
let observation: Record<string, unknown> = OBSERVATION

const serverItem = () => ({
  id: ITEM_ID, name: 'Notebook', notes: null, category: null, currency: 'BRL',
  referencePrice: 500, targetPrice: 400, priority: 'HIGH', desiredDate: null,
  status: 'PLANNING', options: serverOptions, version: 2,
})

beforeEach(() => {
  serverOptions = []
  observation = OBSERVATION
  store.state = 'UNLOCKED_OFFLINE'
  store.payload = emptyPayload(
    { id: 1, displayName: 'Dona', email: 'owner@example.test' },
    '2026-07-01T00:00:00.000Z',
    [],
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).replace(/^.*\/api/, '')
      if (path.endsWith('/analysis')) return new Response('{}', { status: 404 })
      const body =
        path === `/wishlist/${ITEM_ID}`
          ? serverItem()
          : path.startsWith('/settings')
            ? { baseCurrency: 'BRL' }
            : path.includes('price-history-series')
              ? { from: '', to: '', points: [] }
              : path.includes('price-history-summary')
                ? { observationCount: 1, latestObservedBestCost: null, historicalMinimum: null,
                    historicalAverage: null, percentageChange: null, targetReached: null,
                    distanceToTarget: null, targetPrice: null }
                : path.includes('price-snapshots')
                  ? { content: [observation], page: 0, size: 20, totalElements: 1, totalPages: 1 }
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

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  client.setQueryData(['settings'], { baseCurrency: 'BRL' })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/wishlist/${ITEM_ID}`]}>
        <Routes>
          <Route path="/wishlist/:id" element={<WishlistItemPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return userEvent.setup()
}

type Person = ReturnType<typeof userEvent.setup>

const queued = (resourceType: SyncResourceType): OutboxEntry[] =>
  vaultPayload().outbox.filter((entry) => entry.resourceType === resourceType)

const queueOption = () =>
  queue({
    resourceType: 'PURCHASE_OPTION',
    clientResourceId: 'option-1',
    payload: { item: { serverId: ITEM_ID }, merchant: 'Loja A', kind: 'CASH', basePrice: 100 },
  })

async function dialogNamed(name: RegExp | string) {
  return within(await screen.findByRole('dialog', { name }))
}

async function editObservation(person: Person) {
  await person.click(await screen.findByRole('button', { name: 'Ações da observação de Loja Z' }))
  await person.click(await screen.findByRole('menuitem', { name: /Editar observação/ }))
  return dialogNamed('Editar observação')
}

async function save(person: Person, dialog: Awaited<ReturnType<typeof dialogNamed>>, name: RegExp) {
  await person.click(dialog.getByRole('button', { name }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
}

const saveObservation = (person: Person, dialog: Awaited<ReturnType<typeof dialogNamed>>) =>
  save(person, dialog, /Salvar no histórico/)

/** Links the queued option, then changes the price the option filled in. */
async function linkAndReprice(person: Person) {
  const dialog = await editObservation(person)
  await person.selectOptions(dialog.getByLabelText('Associar a uma opção atual'), String(OPTION_ID))
  await person.clear(dialog.getByLabelText('Loja'))
  await person.type(dialog.getByLabelText('Loja'), 'Loja Z')
  await person.clear(dialog.getByLabelText('Preço'))
  await person.type(dialog.getByLabelText('Preço'), '80')
  await saveObservation(person, dialog)
}

describe('an observation edited offline twice', () => {
  it('keeps the price and the option link of the first edit', async () => {
    queueOption()
    const person = renderPage()
    await linkAndReprice(person)

    const dialog = await editObservation(person)
    expect(dialog.getByLabelText('Preço')).toHaveValue('80,00')
    expect(dialog.getByLabelText('Associar a uma opção atual')).toHaveValue(String(OPTION_ID))
    await person.type(dialog.getByLabelText('Observações'), 'nota')
    await saveObservation(person, dialog)

    expect(queued('PRICE_SNAPSHOT')).toHaveLength(1)
    expect(queued('PRICE_SNAPSHOT')[0]).toMatchObject({
      payload: { basePrice: 80, notes: 'nota', purchaseOption: { clientResourceId: 'option-1' } },
      dependencies: ['option-1'],
    })
  })

  it('drops the link when "Sem associação" is chosen', async () => {
    queueOption()
    const person = renderPage()
    await linkAndReprice(person)

    const dialog = await editObservation(person)
    await person.selectOptions(dialog.getByLabelText('Associar a uma opção atual'), '')
    await saveObservation(person, dialog)

    expect(queued('PRICE_SNAPSHOT')[0].payload).toMatchObject({ basePrice: 80 })
    expect(queued('PRICE_SNAPSHOT')[0].payload).not.toHaveProperty('purchaseOption')
    expect(queued('PRICE_SNAPSHOT')[0].dependencies).toEqual([])
  })

  it('keeps cleared what the first edit cleared', async () => {
    const person = renderPage()
    let dialog = await editObservation(person)
    await person.type(dialog.getByLabelText('Observações'), 'antes')
    await saveObservation(person, dialog)
    dialog = await editObservation(person)
    await person.clear(dialog.getByLabelText('Observações'))
    await saveObservation(person, dialog)

    dialog = await editObservation(person)

    expect(dialog.getByLabelText('Observações')).toHaveValue('')
  })

  it('shows a saved link to an option the list does not have, and keeps it', async () => {
    observation = { ...OBSERVATION, purchaseOptionId: 77 }
    const person = renderPage()

    const dialog = await editObservation(person)

    const select = dialog.getByLabelText('Associar a uma opção atual')
    expect(select).toHaveValue('77')
    expect(select).toHaveDisplayValue('Opção vinculada · fora da lista atual')
    await saveObservation(person, dialog)
    expect(queued('PRICE_SNAPSHOT')[0].payload).toMatchObject({
      purchaseOption: { serverId: 77 },
    })
  })

  it('shows the option it names when that one was sent and is not read yet', async () => {
    queueOption()
    const person = renderPage()
    await linkAndReprice(person)
    const outcome = await replayOnce(vaultPayload(), async (envelopes) =>
      envelopes
        .filter((envelope) => envelope.resourceType === 'PURCHASE_OPTION')
        .map((envelope): WireResult => ({
          clientMutationId: envelope.clientMutationId,
          resourceType: envelope.resourceType,
          operation: envelope.operation,
          status: 'APPLIED',
          clientResourceId: 'option-1',
          resourceId: 91,
          version: 0,
          result: null,
          conflict: null,
          error: null,
        })),
    )
    act(() => publish(outcome.payload))

    const dialog = await editObservation(person)

    const select = dialog.getByLabelText('Associar a uma opção atual')
    expect(select).toHaveValue('91')
    await saveObservation(person, dialog)
    expect(queued('PRICE_SNAPSHOT').at(-1)!.payload).toMatchObject({
      purchaseOption: { serverId: 91 },
    })
  })
})

describe('a server item edited offline twice', () => {
  it('keeps what the first edit changed and cleared', async () => {
    const person = renderPage()
    await person.click(await screen.findByRole('button', { name: 'Editar item' }))
    let dialog = await dialogNamed('Editar item')
    await person.clear(dialog.getByLabelText('Nome do item'))
    await person.type(dialog.getByLabelText('Nome do item'), 'Notebook novo')
    await person.clear(dialog.getByLabelText(/Preço alvo/))
    await person.type(dialog.getByLabelText(/Preço alvo/), '350')
    await person.clear(dialog.getByLabelText(/Preço de referência/))
    await save(person, dialog, /^Salvar$/)

    await person.click(screen.getByRole('button', { name: 'Editar item' }))
    dialog = await dialogNamed('Editar item')
    await person.type(dialog.getByLabelText('Observações (opcional)'), 'nota')
    await save(person, dialog, /^Salvar$/)

    const [entry] = queued('WISHLIST_ITEM')
    expect(entry.payload).toMatchObject({ name: 'Notebook novo', targetPrice: 350, notes: 'nota' })
    expect(entry.payload).not.toHaveProperty('referencePrice')
  })
})

describe('a form after a refused edit and a later accepted one', () => {
  /** Queues an edit of a server record and sends it, with the answer given. */
  async function editAndSend(
    request: Pick<QueueRequest, 'resourceType' | 'payload'> & { serverId: number; version: number },
    status: 'APPLIED' | 'REJECTED',
    at: string,
  ) {
    const { serverId, version, ...change } = request
    queue({
      ...change,
      operation: 'UPDATE',
      clientResourceId: String(serverId),
      serverId,
      baseVersion: version,
    })
    const outcome = await replayOnce(
      vaultPayload(),
      async (envelopes) =>
        envelopes.map((envelope) => ({
          clientMutationId: envelope.clientMutationId,
          resourceType: envelope.resourceType,
          operation: envelope.operation,
          status,
          clientResourceId: null,
          resourceId: serverId,
          // Saving the values it already holds does not move the version.
          version,
          result: null,
          conflict: null,
          error: null,
        })),
      () => at,
    )
    publish(outcome.payload)
  }

  async function refusedThenAccepted(
    record: { resourceType: SyncResourceType; serverId: number; version: number },
    refused: Record<string, unknown>,
    saved: Record<string, unknown>,
  ) {
    await editAndSend({ ...record, payload: refused }, 'REJECTED', '2026-07-01T00:00:00.000Z')
    await editAndSend({ ...record, payload: saved }, 'APPLIED', '2026-07-02T00:00:00.000Z')
    expect(vaultPayload().outbox).toMatchObject([{ status: 'FAILED_PERMANENT' }])
  }

  it('opens the item with the saved values', async () => {
    const saved = { name: 'Notebook', priority: 'HIGH', referencePrice: 500, targetPrice: 400 }
    await refusedThenAccepted(
      { resourceType: 'WISHLIST_ITEM', serverId: ITEM_ID, version: 2 },
      { ...saved, name: 'Recusado', targetPrice: 999 },
      saved,
    )
    const person = renderPage()

    await person.click(await screen.findByRole('button', { name: 'Editar item' }))
    const dialog = await dialogNamed('Editar item')

    expect(dialog.getByLabelText('Nome do item')).toHaveValue('Notebook')
    expect(dialog.getByLabelText(/Preço alvo/)).toHaveValue('400,00')
  })

  it('opens the observation with the saved values', async () => {
    const saved = {
      item: { serverId: ITEM_ID }, merchant: 'Loja Z', paymentKind: 'CASH', basePrice: 100,
      observedOn: '2026-07-01',
    }
    await refusedThenAccepted(
      { resourceType: 'PRICE_SNAPSHOT', serverId: 21, version: 4 },
      { ...saved, basePrice: 999 },
      saved,
    )
    const person = renderPage()

    const dialog = await editObservation(person)

    expect(dialog.getByLabelText('Preço')).toHaveValue('100,00')
  })
})

describe('a delete after an edit that waited for a queued record', () => {
  async function confirmDelete(person: Person, name: RegExp) {
    const confirm = within((await screen.findAllByRole('dialog')).at(-1)!)
    await person.click(confirm.getByRole('button', { name }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  }

  it('is still sent for the observation after its queued option is cancelled', async () => {
    queueOption()
    const person = renderPage()
    await linkAndReprice(person)

    await person.click(await screen.findByRole('button', { name: 'Ações da observação de Loja Z' }))
    await person.click(await screen.findByRole('menuitem', { name: /Excluir observação/ }))
    await confirmDelete(person, /Excluir/)
    await person.click(screen.getByRole('button', { name: 'Excluir opção de Loja A' }))
    await confirmDelete(person, /^Excluir$/)

    expect(vaultPayload().outbox.map((entry) => `${entry.operation} ${entry.resourceType}`)).toEqual([
      'DELETE PRICE_SNAPSHOT',
    ])
    expect(vaultPayload().outbox[0].dependencies).toEqual([])
  })

  it('waits for nothing when it is an option', async () => {
    serverOptions = [SERVER_OPTION]
    queue({
      resourceType: 'PURCHASE_OPTION',
      operation: 'UPDATE',
      clientResourceId: '91',
      serverId: 91,
      baseVersion: 0,
      payload: { item: { clientResourceId: 'item-1' }, merchant: 'Loja B', kind: 'CASH', basePrice: 90 },
      dependencies: ['item-1'],
    })
    const person = renderPage()

    await person.click(await screen.findByRole('button', { name: 'Excluir opção de Loja B' }))
    await confirmDelete(person, /^Excluir$/)

    expect(queued('PURCHASE_OPTION')).toEqual([
      expect.objectContaining({ operation: 'DELETE', dependencies: [] }),
    ])
  })
})
