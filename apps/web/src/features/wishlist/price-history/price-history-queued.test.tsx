import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatDate } from '../../../lib/format'
import type { CurrencyCode } from '../../../lib/money'
import { todayIso } from '../../../lib/month'
import { localId } from '../../../offline/outbox/projection'
import { queueMutation } from '../../../offline/outbox/queue'
import { replayOnce } from '../../../offline/outbox/replay'
import type { OutboxEntry, ResourceMapping } from '../../../offline/outbox/types'
import { emptyPayload } from '../../../offline/vaultCrypto'
import type { PriceSnapshot, PurchaseOption } from '../types'
import PriceHistorySection from './PriceHistorySection'

// The queue as this device holds it; a queued save lands in it.
const vault = vi.hoisted(() => ({ entries: [] as unknown[], mappings: [] as unknown[] }))
vi.mock('../../../offline/VaultProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../offline/VaultProvider')>()),
  useOptionalVault: () => ({ state: 'UNLOCKED_OFFLINE', entries: vault.entries, mappings: vault.mappings }),
}))
vi.mock('../../../offline/outbox/useOutbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../offline/outbox/useOutbox')>()
  return {
    ...actual,
    useOfflineOutbox: () => ({
      enabled: true,
      newResourceId: () => 'new-id',
      localResourceId: () => null,
      enqueue: async (request: Record<string, unknown>) => {
        vault.entries = [...vault.entries, entry(request as Partial<OutboxEntry>)]
        return { queued: true }
      },
    }),
  }
})

vi.mock('recharts', () => ({
  CartesianGrid: () => null, Line: () => null, ReferenceLine: () => null,
  LineChart: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Tooltip: () => null, XAxis: () => null, YAxis: () => null,
}))

const STALE = 'O resumo e o gráfico só mudam depois do envio das observações pendentes.'

function entry(over: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    clientMutationId: `m-${over.clientResourceId ?? 'c1'}-${over.operation ?? 'CREATE'}`,
    resourceType: 'PRICE_SNAPSHOT', operation: 'CREATE', target: {}, clientResourceId: 'c1',
    baseVersion: null, payload: {}, dependencies: [], status: 'PENDING',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    attemptCount: 0, nextAttemptAt: null, lastError: null, conflict: null, label: 'Fila',
    ...over,
  }
}

function payload(merchant: string, more: Record<string, unknown> = {}) {
  return { item: { serverId: 7 }, merchant, paymentKind: 'CASH', basePrice: 90, observedOn: todayIso(), ...more }
}

const creation = (merchant: string, more: Record<string, unknown> = {}, over: Partial<OutboxEntry> = {}) =>
  entry({ clientResourceId: merchant, payload: payload(merchant, more), ...over })

const change = (operation: 'UPDATE' | 'DELETE', id: number, data: Record<string, unknown> = {},
  over: Partial<OutboxEntry> = {}) =>
  entry({ operation, clientResourceId: String(id), target: { serverId: id }, baseVersion: 1, payload: data, ...over })

function snapshot(id: number, more: Partial<PriceSnapshot> = {}): PriceSnapshot {
  return {
    id, purchaseOptionId: null, linkedOptionAvailable: false, seriesKey: `MANUAL:loja ${id}:CASH`,
    merchant: `Loja ${id}`, paymentKind: 'CASH', basePrice: 100, shipping: 0, fees: 0, nominalCost: 100,
    installmentCount: null, installmentAmount: null, observedOn: todayIso(), offerUrl: null,
    notes: null, version: 1, ...more,
  }
}

const OPTION: PurchaseOption = {
  id: 31, merchant: 'Opção A', kind: 'CASH', basePrice: 20, shipping: 0, fees: 0, nominalCost: 20,
  installmentCount: null, installmentAmount: null, creditCardId: null, creditCardName: null,
  notes: null, version: 1,
}

let server: { rows: PriceSnapshot[]; history: 'ok' | 'pending' | 'failed'; totalPages: number }

beforeEach(() => {
  vault.entries = []
  vault.mappings = []
  server = { rows: [snapshot(1)], history: 'ok', totalPages: 1 }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const listed = /\/price-snapshots(\?|$)/.test(String(input))
    if (listed && server.history === 'pending') return new Promise<Response>(() => {})
    const ok = listed && server.history === 'ok'
    return new Response(
      JSON.stringify(ok
        ? { content: server.rows, page: 0, size: 20, totalElements: server.rows.length, totalPages: server.totalPages }
        : { title: 'Falhou', status: 404 }),
      { status: ok ? 200 : 404, headers: { 'Content-Type': 'application/json' } },
    )
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function renderSection(currency: CurrencyCode = 'BRL') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const section = () => (
    <QueryClientProvider client={client}>
      <PriceHistorySection itemId={7} options={[OPTION]} currency={currency} />
    </QueryClientProvider>
  )
  const view = render(section())
  return { person: userEvent.setup(), refresh: () => view.rerender(section()), unmount: view.unmount }
}

const rowOf = (merchant: string) => screen.getByText(merchant, { selector: '.price-merchant-name' }).closest('tr')!
const plain = (node: Element) => (node.textContent ?? '').replace(/\s/g, ' ')
const totalOf = (merchant: string) => plain(rowOf(merchant).querySelector('.price-col-total')!)
const loaded = () => screen.findByText('Loja 1')

async function openEdit(person: ReturnType<typeof userEvent.setup>, merchant: string) {
  await person.click(screen.getByRole('button', { name: `Ações da observação de ${merchant}` }))
  await person.click(screen.getByRole('menuitem', { name: `Editar observação de ${merchant}` }))
  return within(await screen.findByRole('dialog', { name: 'Editar observação' }))
}

describe('a queued new observation of a server item', () => {
  it('is in the history once, marked, as soon as it is saved', async () => {
    const { person } = renderSection()
    await loaded()
    expect(screen.queryByText(STALE)).not.toBeInTheDocument()

    await person.click(screen.getByRole('button', { name: 'Registrar preço' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Registrar preço' }))
    await person.type(dialog.getByLabelText('Loja'), 'Loja Nova')
    await person.type(dialog.getByLabelText('Preço'), '90')
    await person.click(dialog.getByRole('button', { name: 'Salvar no histórico' }))

    await waitFor(() => expect(screen.getAllByText('Loja Nova')).toHaveLength(1))
    expect(rowOf('Loja Nova')).toHaveTextContent('Criado offline')
    expect(totalOf('Loja Nova')).toBe('R$ 90,00')
    expect(within(rowOf('Loja Nova')).queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByText(STALE)).toBeInTheDocument()
  })

  it('shows amounts in the item currency, without cents in yen', async () => {
    vault.entries = [creation('Loja Iene', { basePrice: 1000, shipping: 200, fees: 34 })]
    renderSection('JPY')
    await loaded()

    expect(totalOf('Loja Iene')).toBe('JP¥ 1.234')
  })

  it('leaves out other items and takes a parent named by its client id', async () => {
    vault.mappings = [{ resourceType: 'WISHLIST_ITEM', clientResourceId: 'item-a', serverId: 7 }] as ResourceMapping[]
    vault.entries = [
      creation('Loja Mapeada', { item: { clientResourceId: 'item-a' } }),
      creation('Loja Alheia', { item: { serverId: 8 } }),
      creation('Loja Outra', { item: { clientResourceId: 'item-b' } }),
    ]
    renderSection()
    await loaded()

    expect(rowOf('Loja Mapeada')).toHaveTextContent('Criado offline')
    expect(screen.queryByText('Loja Alheia')).not.toBeInTheDocument()
    expect(screen.queryByText('Loja Outra')).not.toBeInTheDocument()
  })

  it('becomes one plain server row once sent', async () => {
    vault.entries = [creation('Loja Nova')]
    const queued = renderSection()
    await loaded()
    expect(rowOf('Loja Nova')).toHaveTextContent('Criado offline')
    queued.unmount()

    server.rows = [snapshot(2, { merchant: 'Loja Nova' }), snapshot(1)]
    vault.entries = [creation('Loja Nova', {}, { status: 'APPLIED' })]
    renderSection()
    await loaded()

    expect(screen.getAllByText('Loja Nova')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Ações da observação de Loja Nova' })).toBeInTheDocument()
    expect(screen.queryByText('Criado offline')).not.toBeInTheDocument()
    expect(screen.queryByText(STALE)).not.toBeInTheDocument()
  })

  it.each(['ok', 'pending', 'failed'] as const)('shows over an empty history whose read is %s', async (history) => {
    server.rows = []
    server.history = history
    vault.entries = [creation('Loja Nova')]
    renderSection()

    if (history === 'failed') await screen.findAllByRole('alert')
    expect(await screen.findByText('Loja Nova')).toBeInTheDocument()
    expect(screen.queryByText('Nenhum preço observado')).not.toBeInTheDocument()
  })

  it('obeys the filters', async () => {
    vault.entries = [creation('Loja Água', { observedOn: '2026-01-10' })]
    const { person } = renderSection()
    await loaded()
    const shown = () => screen.queryByText('Loja Água')

    await person.type(screen.getByLabelText('Filtrar por loja'), 'loja agua')
    await waitFor(() => expect(shown()).toBeInTheDocument())
    await person.type(screen.getByLabelText('Filtrar por loja'), 's')
    await waitFor(() => expect(shown()).not.toBeInTheDocument())
    await person.clear(screen.getByLabelText('Filtrar por loja'))

    for (const [label, value] of [['De', '2026-01-11'], ['Até', '2026-01-09']]) {
      await person.type(screen.getByLabelText(label), value)
      expect(shown()).not.toBeInTheDocument()
      await person.clear(screen.getByLabelText(label))
    }
    for (const [label, value] of [['Opção', '31'], ['Pagamento', 'INSTALLMENT']]) {
      await person.selectOptions(screen.getByLabelText(label), value)
      expect(shown()).not.toBeInTheDocument()
      await person.selectOptions(screen.getByLabelText(label), '')
    }
    expect(shown()).toBeInTheDocument()
  })

  it.each([
    { saved: 5, queued: 1, shown: 6, button: null },
    { saved: 3, queued: 3, shown: 6, button: null },
    { saved: 0, queued: 6, shown: 6, button: null },
    { saved: 6, queued: 1, shown: 6, button: 'Ver todas (7)' },
  ])('offers the rest only with a saved row folded: $saved saved, $queued queued', async ({ saved, queued, shown, button }) => {
    server.rows = Array.from({ length: saved }, (_, index) => snapshot(index + 1))
    vault.entries = Array.from({ length: queued }, (_, index) => creation(`Loja Nova ${index + 1}`))
    renderSection()
    // The header row and the observations, once the saved ones have been read.
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(shown + 1))

    expect(screen.queryByRole('button', { name: /Ver todas|Mostrar menos/ })?.textContent ?? null).toBe(button)
  })

  it('comes first, is not folded away and does not repeat on the next page', async () => {
    server.rows = [1, 2, 3, 4, 5, 6].map((id) => snapshot(id))
    server.totalPages = 2
    vault.entries = [creation('Loja Nova')]
    const { person } = renderSection()
    await loaded()

    expect(screen.getAllByRole('row')[1]).toHaveTextContent('Loja Nova')
    expect(screen.getAllByRole('row')).toHaveLength(7)
    expect(screen.getByRole('button', { name: 'Ver todas (7)' })).toBeInTheDocument()
    await person.click(screen.getByRole('button', { name: 'Próxima' }))
    await loaded()
    expect(screen.queryByText('Loja Nova')).not.toBeInTheDocument()
  })
})

describe('a queued change of a saved observation', () => {
  const EDIT = payload('Loja Editada', {
    paymentKind: 'INSTALLMENT', basePrice: 80, shipping: 15, fees: 5, installmentCount: 4,
    installmentAmount: 20, purchaseOption: { serverId: 31 },
  })

  it('shows the new values and total, and a second edit starts from them', async () => {
    server.rows = [snapshot(1, { seriesKey: 'OPTION:9' })]
    vault.entries = [change('UPDATE', 1, EDIT)]
    const { person } = renderSection()
    await screen.findByText('Loja Editada')

    expect(totalOf('Loja Editada')).toBe('R$ 100,00')
    expect(plain(rowOf('Loja Editada'))).toContain('4× R$ 20,00')
    expect(rowOf('Loja Editada')).toHaveTextContent('Pendente')
    expect(rowOf('Loja Editada')).not.toHaveTextContent('Opção removida')
    expect(screen.getByText(STALE)).toBeInTheDocument()

    const dialog = await openEdit(person, 'Loja Editada')
    expect(dialog.getByLabelText('Preço')).toHaveValue('80,00')
    expect(dialog.getByLabelText('Associar a uma opção atual')).toHaveValue('31')
  })

  it('keeps a deletion visible, marked, with the actions the other lists offer', async () => {
    vault.entries = [change('DELETE', 1)]
    renderSection()
    await loaded()

    expect(rowOf('Loja 1')).toHaveTextContent('Exclusão pendente')
    expect(screen.getByRole('button', { name: 'Ações da observação de Loja 1' })).toBeInTheDocument()
    expect(screen.getByText(formatDate(todayIso()))).toBeInTheDocument()
  })

  it.each([['FAILED_PERMANENT', 'Falha'], ['CONFLICT', 'Conflito']] as const)(
    'says a refused send (%s) on each row', async (status, label) => {
      server.rows = [snapshot(1), snapshot(2)]
      vault.entries = [
        creation('Loja Nova', {}, { status }),
        change('UPDATE', 1, payload('Loja Editada'), { status }),
        change('DELETE', 2, {}, { status }),
      ]
      renderSection()
      await screen.findByText('Loja Editada')

      for (const merchant of ['Loja Nova', 'Loja Editada', 'Loja 2']) {
        expect(rowOf(merchant)).toHaveTextContent(label)
      }
    })

  it('shows the server price after a refused edit and a later accepted one', async () => {
    let queue = emptyPayload({ id: 1, displayName: 'Dona', email: 'owner@example.test' }, new Date().toISOString(), [])
    const editAndSend = async (basePrice: number, status: 'APPLIED' | 'REJECTED', at: string) => {
      queue = queueMutation(queue, {
        resourceType: 'PRICE_SNAPSHOT', operation: 'UPDATE', clientResourceId: '1', serverId: 1,
        baseVersion: 1, baseCurrency: 'BRL', label: 'Loja 1', payload: payload('Loja 1', { basePrice }),
      }).payload
      queue = (await replayOnce(queue, async (envelopes) => envelopes.map((envelope) => ({
        clientMutationId: envelope.clientMutationId, resourceType: envelope.resourceType,
        operation: envelope.operation, status, clientResourceId: null, resourceId: 1,
        // Saving the values it already holds does not move the version.
        version: 1, result: null, conflict: null, error: null,
      })), () => at)).payload
    }
    await editAndSend(999, 'REJECTED', '2026-07-01T00:00:00.000Z')
    await editAndSend(100, 'APPLIED', '2026-07-02T00:00:00.000Z')
    expect(queue.outbox).toMatchObject([{ status: 'FAILED_PERMANENT' }])
    vault.entries = queue.outbox
    vault.mappings = queue.resourceMappings
    renderSection()
    await loaded()

    expect(totalOf('Loja 1')).toBe('R$ 100,00')
    expect(rowOf('Loja 1')).not.toHaveTextContent('Falha')
    expect(screen.queryByText(STALE)).not.toBeInTheDocument()
  })

  it('returns to the server values when discarded', async () => {
    server.rows = [snapshot(1), snapshot(2)]
    vault.entries = [creation('Loja Nova'), change('UPDATE', 1, EDIT), change('DELETE', 2)]
    const { refresh } = renderSection()
    await screen.findByText('Loja Editada')

    vault.entries = []
    refresh()

    expect(screen.queryByText('Loja Nova')).not.toBeInTheDocument()
    expect(totalOf('Loja 1')).toBe('R$ 100,00')
    expect(rowOf('Loja 2')).not.toHaveTextContent('Exclusão pendente')
    expect(screen.queryByText(STALE)).not.toBeInTheDocument()
  })

  it('links a creation to a queued option under the option filter', async () => {
    const queued = { ...OPTION, id: localId('o1') }
    vault.entries = [creation('Loja Nova', { purchaseOption: { clientResourceId: 'o1' } })]
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <PriceHistorySection itemId={7} options={[queued]} currency="BRL" />
      </QueryClientProvider>,
    )
    await loaded()

    await userEvent.selectOptions(screen.getByLabelText('Opção'), String(queued.id))

    expect(await screen.findByText('Loja Nova')).toBeInTheDocument()
    expect(screen.queryByText('Loja 1')).not.toBeInTheDocument()
  })
})
