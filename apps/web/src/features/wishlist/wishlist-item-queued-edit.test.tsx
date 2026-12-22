import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { discardEntry, queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import { replayOnce, type WireEnvelope, type WireResult } from '../../offline/outbox/replay'
import type { SyncResourceType } from '../../offline/outbox/types'
import { emptyPayload, type VaultPayload } from '../../offline/vaultCrypto'
import WishlistItemPage from './WishlistItemPage'

/**
 * A server item changed, or given an option, without a connection: its page shows
 * what is still waiting to be sent. The queue and the replay are the real ones.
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

const ITEM_ID = 90
const HOME = { id: 5, name: 'Casa', type: 'EXPENSE', active: true }
const WORK = { id: 6, name: 'Trabalho', type: 'EXPENSE', active: true }

const SAVED = {
  id: ITEM_ID, name: 'Notebook', notes: 'Anotação antiga', category: HOME, currency: 'BRL',
  referencePrice: 500, targetPrice: 400, priority: 'HIGH', desiredDate: null,
  status: 'PLANNING', options: [] as unknown[], version: 2,
}

let served: typeof SAVED = SAVED

beforeEach(() => {
  served = SAVED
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
          ? served
          : path.startsWith('/settings')
            ? { baseCurrency: 'BRL' }
            : path.startsWith('/categories')
              ? [HOME, WORK]
              : path.includes('price-history-series')
                ? { from: '', to: '', points: [] }
                : path.includes('price-history-summary')
                  ? { observationCount: 0, latestObservedBestCost: null, historicalMinimum: null,
                      historicalAverage: null, percentageChange: null, targetReached: null,
                      distanceToTarget: null, targetPrice: null }
                  : path.includes('price-snapshots')
                    ? { content: [], page: 0, size: 20, totalElements: 0, totalPages: 1 }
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

let client: QueryClient

function renderPage() {
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  })
  client.setQueryData(['settings'], { baseCurrency: 'BRL' })
  client.setQueryData(['categories', 'EXPENSE'], [HOME, WORK])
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

async function openEdit(person: Person) {
  await person.click(await screen.findByRole('button', { name: 'Editar item' }))
  return within(await screen.findByRole('dialog', { name: 'Editar item' }))
}

async function save(person: Person, dialog: Awaited<ReturnType<typeof openEdit>>) {
  await person.click(dialog.getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
}

async function replace(person: Person, field: HTMLElement, value: string) {
  await person.clear(field)
  if (value) await person.type(field, value)
}

const summary = () => within(screen.getByRole('region', { name: 'Resumo' }))
const heading = () => screen.getByRole('heading', { level: 1 })

/** Sends the queue; only the named resource is answered, the rest keeps waiting. */
async function sync(only?: SyncResourceType, status: 'APPLIED' | 'CONFLICT' = 'APPLIED') {
  const sent: WireEnvelope[] = []
  const outcome = await replayOnce(vaultPayload(), async (envelopes) =>
    envelopes.flatMap((envelope): WireResult[] => {
      if (only && envelope.resourceType !== only) return []
      sent.push(envelope)
      return [{
        clientMutationId: envelope.clientMutationId,
        resourceType: envelope.resourceType,
        operation: envelope.operation,
        status,
        clientResourceId: envelope.target.clientResourceId ?? null,
        resourceId: envelope.target.serverId ?? (envelope.resourceType === 'WISHLIST_ITEM' ? ITEM_ID : 91),
        version: 3,
        result: null,
        conflict: status === 'CONFLICT'
          ? { conflictType: 'VERSION_MISMATCH', localBaseVersion: 2, serverVersion: 3,
              serverSnapshot: {}, resolutionOptions: ['KEEP_SERVER'], detail: 'Outra versão.' }
          : null,
        error: null,
      }]
    }),
  )
  act(() => publish(outcome.payload))
  return sent
}

describe('a server item edited offline', () => {
  it('shows the queued name, and a second edit keeps it', async () => {
    const person = renderPage()
    let dialog = await openEdit(person)
    await replace(person, dialog.getByLabelText('Nome do item'), 'Notebook novo')
    await replace(person, dialog.getByLabelText('Observações (opcional)'), 'Anotação nova')
    await person.selectOptions(dialog.getByLabelText(/Categoria/), String(WORK.id))
    await save(person, dialog)

    expect(heading()).toHaveTextContent('Notebook novo')
    expect(screen.getByText('Anotação nova')).toBeInTheDocument()
    expect(summary().getByText('Trabalho')).toBeInTheDocument()
    expect(summary().getByText('Pendente')).toBeInTheDocument()

    dialog = await openEdit(person)
    expect(dialog.getByLabelText('Nome do item')).toHaveValue('Notebook novo')
    await replace(person, dialog.getByLabelText(/Preço alvo/), '350')
    await save(person, dialog)

    expect(heading()).toHaveTextContent('Notebook novo')
    expect(screen.getByRole('region', { name: 'Resumo' })).toHaveTextContent('350,00')
    const sent = await sync()
    expect(sent).toHaveLength(1)
    expect(sent[0].payload).toMatchObject({
      name: 'Notebook novo', targetPrice: 350, categoryId: WORK.id, notes: 'Anotação nova',
    })
  })

  it('keeps a cleared field cleared', async () => {
    const person = renderPage()
    let dialog = await openEdit(person)
    await replace(person, dialog.getByLabelText(/Preço de referência/), '')
    await replace(person, dialog.getByLabelText('Observações (opcional)'), '')
    await save(person, dialog)

    expect(summary().queryByText('Preço de referência')).toBeNull()
    expect(screen.queryByText('Anotação antiga')).toBeNull()

    dialog = await openEdit(person)
    expect(dialog.getByLabelText(/Preço de referência/)).toHaveValue('')
    await replace(person, dialog.getByLabelText(/Preço alvo/), '350')
    await save(person, dialog)

    expect(summary().queryByText('Preço de referência')).toBeNull()
    const [sent] = await sync()
    expect(sent.payload).not.toHaveProperty('referencePrice')
    expect(sent.payload).not.toHaveProperty('notes')
  })

  it('names a refused edit as a conflict, and keeps it beside the next one', async () => {
    const person = renderPage()
    let dialog = await openEdit(person)
    await replace(person, dialog.getByLabelText('Nome do item'), 'Notebook novo')
    await save(person, dialog)
    await sync(undefined, 'CONFLICT')

    expect(summary().getByText('Conflito')).toBeInTheDocument()

    dialog = await openEdit(person)
    await replace(person, dialog.getByLabelText(/Preço alvo/), '350')
    await save(person, dialog)

    expect(summary().getByText('Pendente')).toBeInTheDocument()
    expect(vaultPayload().outbox.map((entry) => entry.status)).toEqual(['CONFLICT', 'PENDING'])
    expect(vaultPayload().outbox[1].payload).toMatchObject({
      name: 'Notebook novo', targetPrice: 350,
    })
  })

  it('names a permanently refused edit as a failure', async () => {
    const person = renderPage()
    const dialog = await openEdit(person)
    await replace(person, dialog.getByLabelText('Nome do item'), 'Notebook novo')
    await save(person, dialog)
    act(() => publish({
      ...vaultPayload(),
      outbox: vaultPayload().outbox.map((entry) => ({ ...entry, status: 'FAILED_PERMANENT' })),
    }))

    expect(summary().getByText('Falha')).toBeInTheDocument()
  })

  it('goes back to the server values when the edit is discarded', async () => {
    const person = renderPage()
    const dialog = await openEdit(person)
    await replace(person, dialog.getByLabelText('Nome do item'), 'Notebook novo')
    await save(person, dialog)
    expect(heading()).toHaveTextContent('Notebook novo')

    act(() => publish(discardEntry(vaultPayload(), vaultPayload().outbox[0], 'DISCARDED')))

    expect(heading()).toHaveTextContent('Notebook')
    expect(heading()).not.toHaveTextContent('novo')
    expect(summary().queryByText('Sincronização')).toBeNull()
  })
})

describe('an option queued for an item that was sent', () => {
  it('stays on the page once, before and after its own send', async () => {
    const queue = (request: Omit<QueueRequest, 'operation' | 'baseVersion'>) =>
      publish(queueMutation(vaultPayload(), {
        operation: 'CREATE', baseVersion: null, baseCurrency: 'BRL', ...request,
      }).payload)
    queue({
      resourceType: 'WISHLIST_ITEM', clientResourceId: 'item-1', label: 'Notebook',
      payload: { name: 'Notebook', priority: 'HIGH' },
    })
    queue({
      resourceType: 'PURCHASE_OPTION', clientResourceId: 'option-1', label: 'Loja A',
      payload: { item: { clientResourceId: 'item-1' }, merchant: 'Loja A', kind: 'CASH', basePrice: 100 },
      dependencies: ['item-1'],
    })
    const unsent = vaultPayload().outbox[1]
    await sync('WISHLIST_ITEM')
    // Only the item left the device: the option is as it was before the send.
    publish({ ...vaultPayload(), outbox: [unsent] })
    renderPage()

    const controls = () => screen.queryAllByRole('button', { name: 'Editar opção de Loja A' })
    await screen.findByRole('button', { name: 'Editar item' })
    expect(controls()).toHaveLength(1)
    expect(screen.getByText('Criado offline')).toBeInTheDocument()

    await sync('PURCHASE_OPTION')
    served = {
      ...SAVED,
      options: [{
        id: 91, merchant: 'Loja A', kind: 'CASH', basePrice: 100, shipping: 0, fees: 0,
        nominalCost: 100, installmentCount: null, installmentAmount: null, creditCardId: null,
        creditCardName: null, notes: null, version: 0,
      }],
    }
    await act(() => client.invalidateQueries({ queryKey: ['wishlist', ITEM_ID] }))

    await waitFor(() => expect(screen.queryByText('Criado offline')).toBeNull())
    expect(controls()).toHaveLength(1)
    expect(vaultPayload().outbox).toEqual([])
  })
})
