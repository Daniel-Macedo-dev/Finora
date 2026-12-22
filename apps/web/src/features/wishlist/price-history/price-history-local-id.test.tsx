import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { todayIso } from '../../../lib/month'
import { localId } from '../../../offline/outbox/projection'
import { QueueRejectedError } from '../../../offline/outbox/queue'
import type { PurchaseOption } from '../types'
import CaptureOptionPriceDialog from './CaptureOptionPriceDialog'
import PriceHistorySection from './PriceHistorySection'

// The mappings a send leaves behind; no vault at all until a test sets them.
const vault = vi.hoisted(() => ({ mappings: [] as unknown[] }))
vi.mock('../../../offline/VaultProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../offline/VaultProvider')>()),
  useOptionalVault: () =>
    vault.mappings.length ? { state: 'UNLOCKED_ONLINE', entries: [], mappings: vault.mappings } : null,
}))

const WAITING =
  'Este registro ainda está aguardando envio. Envie-o pela central de sincronização e tente de novo.'
const REFUSED = 'Este registro não pode mais ser alterado aqui.'

// Set by a test to stand for "offline with the vault unlocked": writes queue.
const offline = vi.hoisted(() => ({ enqueue: null as null | ((request: unknown) => unknown) }))
vi.mock('../../../offline/outbox/useOutbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../offline/outbox/useOutbox')>()
  return {
    ...actual,
    useOfflineOutbox: () => {
      const real = actual.useOfflineOutbox()
      return offline.enqueue ? { ...real, enabled: true, enqueue: offline.enqueue } : real
    },
  }
})

vi.mock('recharts', () => ({
  CartesianGrid: () => null, Line: () => null, ReferenceLine: () => null,
  LineChart: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Tooltip: () => null, XAxis: () => null, YAxis: () => null,
}))

const ROW = {
  id: 1, purchaseOptionId: null, linkedOptionAvailable: false, seriesKey: 'MANUAL:loja:CASH',
  merchant: 'Loja 1', paymentKind: 'CASH', basePrice: 10, shipping: 0, fees: 0, nominalCost: 10,
  installmentCount: null, installmentAmount: null, observedOn: todayIso(), offerUrl: null,
  notes: null, version: 1,
}

/** An option still waiting in the queue, listed under its local id. */
const LOCAL_OPTION: PurchaseOption = {
  id: -41, merchant: 'Loja local', kind: 'CASH', basePrice: 20, shipping: 0, fees: 0,
  nominalCost: 20, installmentCount: null, installmentAmount: null, creditCardId: null,
  creditCardName: null, notes: null, version: 0,
}

let requests: string[] = []

beforeEach(() => {
  offline.enqueue = null
  vault.mappings = []
  requests = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    requests.push(`${init?.method ?? 'GET'} ${url}`)
    const listed = /\/price-snapshots(\?|$)/.test(url)
    return new Response(
      JSON.stringify(listed
        ? { content: [ROW], page: 0, size: 20, totalElements: 1, totalPages: 1 }
        : { title: 'Não encontrado', status: 404 }),
      { status: listed ? 200 : 404, headers: { 'Content-Type': 'application/json' } },
    )
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <PriceHistorySection
        itemId={7}
        options={[LOCAL_OPTION]}
        offline={{ optionClientResourceIds: { [LOCAL_OPTION.id]: 'o1' } }}
        currency="BRL"
      />
    </QueryClientProvider>,
  )
  return userEvent.setup()
}

describe('price history and rows that only exist in the queue', () => {
  it('shows what the queue refused when deleting an observation', async () => {
    offline.enqueue = () => Promise.reject(new QueueRejectedError('RECORD_UNAVAILABLE', REFUSED))
    const person = renderSection()

    await person.click(await screen.findByRole('button', { name: 'Ações da observação de Loja 1' }))
    await person.click(screen.getByRole('menuitem', { name: 'Excluir observação de Loja 1' }))
    const dialog = await screen.findByRole('dialog', { name: 'Excluir observação' })
    await person.click(within(dialog).getByRole('button', { name: 'Excluir observação' }))

    await waitFor(() => expect(dialog).toHaveTextContent(REFUSED))
  })

  it('refuses online an observation linked to a queued option, rather than unlinking it', async () => {
    const person = renderSection()

    await person.click(await screen.findByRole('button', { name: 'Registrar preço' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Registrar preço' }))
    await person.selectOptions(dialog.getByLabelText('Associar a uma opção atual'), '-41')
    await person.click(dialog.getByRole('button', { name: 'Salvar no histórico' }))

    expect(await dialog.findByRole('alert')).toHaveTextContent(WAITING)
    expect(requests.filter((request) => !request.startsWith('GET'))).toEqual([])
  })

  it('does not ask the server to filter by a queued option', async () => {
    const person = renderSection()
    await screen.findByText('Loja 1')

    await person.selectOptions(screen.getByLabelText('Opção'), '-41')

    expect(await screen.findByText('Nenhum preço observado')).toBeInTheDocument()
    expect(requests.filter((request) => request.includes('purchaseOptionId=-41'))).toEqual([])
  })
})

describe('a filter whose option is gone', () => {
  const SENT_OPTION: PurchaseOption = { ...LOCAL_OPTION, id: 91 }

  async function filteredByQueuedOption() {
    const id = localId('o1')
    const queued = { ...LOCAL_OPTION, id }
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    })
    const section = (options: PurchaseOption[]) => (
      <QueryClientProvider client={client}>
        <PriceHistorySection itemId={7} options={options} currency="BRL" />
      </QueryClientProvider>
    )
    const { rerender } = render(section([queued]))
    const person = userEvent.setup()
    await screen.findByText('Loja 1')
    await person.selectOptions(screen.getByLabelText('Opção'), String(id))
    await screen.findByText('Nenhum preço observado')
    requests = []
    return { show: (options: PurchaseOption[]) => rerender(section(options)) }
  }

  const asked = (part: string) => requests.filter((request) => request.includes(part))

  it('is cleared, so the select and the rows agree', async () => {
    const { show } = await filteredByQueuedOption()

    show([SENT_OPTION])

    expect(screen.getByLabelText('Opção')).toHaveValue('')
    expect(await screen.findByText('Loja 1')).toBeInTheDocument()
    expect(screen.queryByText('Nenhum preço observado')).not.toBeInTheDocument()
  })

  it('follows the option to its server id, in the select, the rows and the chart', async () => {
    vault.mappings = [{ resourceType: 'PURCHASE_OPTION', clientResourceId: 'o1', serverId: 91 }]
    const { show } = await filteredByQueuedOption()

    show([SENT_OPTION])

    expect(screen.getByLabelText('Opção')).toHaveValue('91')
    expect(await screen.findByText('Loja 1')).toBeInTheDocument()
    await waitFor(() => {
      expect(asked('price-snapshots?purchaseOptionId=91')).toHaveLength(1)
      expect(asked('price-history-series?purchaseOptionId=91')).toHaveLength(1)
    })
  })
})

describe('a failed save of an observation', () => {
  const RAW = 'QuotaExceededError: raw'

  it('is said in the screen’s words, not the error’s', async () => {
    offline.enqueue = () => Promise.reject(new Error(RAW))
    const person = renderSection()

    await person.click(await screen.findByRole('button', { name: 'Registrar preço' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Registrar preço' }))
    await person.type(dialog.getByLabelText('Loja'), 'Loja 2')
    await person.type(dialog.getByLabelText('Preço'), '10')
    await person.click(dialog.getByRole('button', { name: 'Salvar no histórico' }))

    expect(await dialog.findByRole('alert')).toHaveTextContent('Ocorreu um erro inesperado.')
    expect(dialog.queryByText(RAW)).not.toBeInTheDocument()
  })

  it('is said the same way when capturing the current price', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json', {
      status: 200, headers: { 'Content-Type': 'application/json' },
    })))
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <CaptureOptionPriceDialog
          itemId={7} option={{ ...LOCAL_OPTION, id: 11 }} currency="BRL" onClose={() => {}}
        />
      </QueryClientProvider>,
    )
    const person = userEvent.setup()
    const dialog = within(await screen.findByRole('dialog'))

    await person.click(dialog.getByRole('button', { name: 'Salvar no histórico' }))

    expect(await dialog.findByRole('alert')).toHaveTextContent('Ocorreu um erro inesperado.')
  })
})
