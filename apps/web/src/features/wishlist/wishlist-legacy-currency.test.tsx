import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CurrencyCode } from '../../lib/money'
import { localId } from '../../offline/outbox/projection'
import { queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import { emptyPayload, type VaultPayload } from '../../offline/vaultCrypto'
import WishlistItemPage from './WishlistItemPage'
import WishlistPage from './WishlistPage'

/**
 * Items, options and prices queued by an older app version have no stamped
 * base, and the server reads that as reais. Rows and forms say the same,
 * whatever the base is today.
 */

const store = vi.hoisted(() => ({ payload: null as unknown }))
const vaultPayload = () => store.payload as VaultPayload

vi.mock('../../offline/VaultProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
  useOptionalVault: () => ({
    state: 'UNLOCKED_OFFLINE',
    entries: vaultPayload().outbox,
    mappings: vaultPayload().resourceMappings,
    counts: { total: vaultPayload().outbox.length },
    queue: async (request: QueueRequest) => {
      const result = queueMutation(vaultPayload(), request)
      store.payload = result.payload
      return result.entry
    },
  }),
}))

const ITEM_PATH = `/wishlist/${localId('item-1')}`

beforeEach(() => {
  store.payload = emptyPayload(
    { id: 1, displayName: 'Dona', email: 'owner@example.test' },
    '2026-07-01T00:00:00.000Z',
    [],
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const body = String(input).includes('/settings') ? { baseCurrency: 'JPY' } : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** An item with one option and one observed price, as an app of the given age queued them. */
function queueChain(stamp?: CurrencyCode) {
  const add = (request: Omit<QueueRequest, 'operation' | 'baseVersion' | 'label'>) => {
    store.payload = queueMutation(vaultPayload(), {
      operation: 'CREATE',
      baseVersion: null,
      label: 'x',
      ...(stamp ? { baseCurrency: stamp } : {}),
      ...request,
    }).payload
  }
  add({
    resourceType: 'WISHLIST_ITEM',
    clientResourceId: 'item-1',
    payload: { name: 'Camera', priority: 'HIGH', referencePrice: 2500.55, targetPrice: 2000.25 },
  })
  add({
    resourceType: 'PURCHASE_OPTION',
    clientResourceId: 'option-1',
    payload: {
      item: { clientResourceId: 'item-1' },
      merchant: 'Loja A',
      kind: 'CASH',
      basePrice: 100.45,
    },
    dependencies: ['item-1'],
  })
  add({
    resourceType: 'PRICE_SNAPSHOT',
    clientResourceId: 'price-1',
    payload: {
      item: { clientResourceId: 'item-1' },
      merchant: 'Loja B',
      paymentKind: 'CASH',
      basePrice: 90.35,
      observedOn: '2026-07-01',
    },
    dependencies: ['item-1'],
  })
}

function renderAt(path: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  client.setQueryData(['settings'], { baseCurrency: 'JPY' })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/wishlist" element={<WishlistPage />} />
          <Route path="/wishlist/:id" element={<WishlistItemPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return userEvent.setup()
}

const dialogNamed = async (name: RegExp | string) =>
  within(await screen.findByRole('dialog', { name }))

const queued = (resourceType: string) =>
  vaultPayload().outbox.filter((entry) => entry.resourceType === resourceType)

describe('a wish queued without a stamped base, with the base now in yen', () => {
  it('is listed in reais, with centavos', async () => {
    queueChain()
    renderAt('/wishlist')

    const card = (await screen.findByRole('link', { name: 'Camera' })).closest('li')!
    expect(card).toHaveTextContent(/R\$\s2\.000,25/)
    expect(card).not.toHaveTextContent(/JP¥/)
  })

  it('shows item, option and price in reais on its page', async () => {
    queueChain()
    renderAt(ITEM_PATH)

    expect(await screen.findByText(/À vista · R\$\s100,45/)).toBeInTheDocument()
    expect(document.body).toHaveTextContent(/R\$\s2\.500,55/)
    expect(document.body).toHaveTextContent(/R\$\s2\.000,25/)
    expect(document.body).toHaveTextContent(/R\$\s90,35/)
    expect(document.body).not.toHaveTextContent(/JP¥/)
  })

  it('edits the item in reais and keeps its prices when only the name changes', async () => {
    queueChain()
    const person = renderAt(ITEM_PATH)

    await person.click(screen.getByRole('button', { name: 'Editar item' }))
    const dialog = await dialogNamed('Editar item')
    expect(dialog.getByLabelText('Preço de referência (BRL)')).toHaveValue('2500,55')
    expect(dialog.getByLabelText('Preço alvo (BRL)')).toHaveValue('2000,25')

    await person.clear(dialog.getByLabelText('Nome do item'))
    await person.type(dialog.getByLabelText('Nome do item'), 'Camera nova')
    await person.click(dialog.getByRole('button', { name: 'Salvar' }))

    await waitFor(() =>
      expect(queued('WISHLIST_ITEM')[0].payload).toMatchObject({
        name: 'Camera nova',
        referencePrice: 2500.55,
        targetPrice: 2000.25,
      }),
    )
    expect(queued('WISHLIST_ITEM')).toHaveLength(1)
    expect(queued('WISHLIST_ITEM')[0].baseCurrency).toBeUndefined()
  })

  it('edits the option in reais and keeps its price when only the merchant changes', async () => {
    queueChain()
    const person = renderAt(ITEM_PATH)

    await person.click(await screen.findByRole('button', { name: 'Editar opção de Loja A' }))
    const dialog = await dialogNamed(/Editar opção/)
    expect(dialog.getByLabelText('Preço à vista (BRL)')).toHaveValue('100,45')

    await person.clear(dialog.getByLabelText('Loja / vendedor'))
    await person.type(dialog.getByLabelText('Loja / vendedor'), 'Loja C')
    await person.click(dialog.getByRole('button', { name: 'Salvar opção' }))

    await waitFor(() =>
      expect(queued('PURCHASE_OPTION')[0].payload).toMatchObject({
        merchant: 'Loja C',
        basePrice: 100.45,
      }),
    )
    expect(queued('PURCHASE_OPTION')[0].baseCurrency).toBeUndefined()
  })

  it('fills a new price from the option in reais and queues it as reais', async () => {
    queueChain()
    const person = renderAt(ITEM_PATH)

    await person.click(await screen.findByRole('button', { name: 'Registrar preço' }))
    const dialog = await dialogNamed('Registrar preço')
    await person.selectOptions(
      dialog.getByLabelText('Associar a uma opção atual'),
      String(localId('option-1')),
    )
    expect(dialog.getByLabelText('Preço')).toHaveValue('100,45')
    await person.click(dialog.getByRole('button', { name: 'Salvar no histórico' }))

    await waitFor(() => expect(queued('PRICE_SNAPSHOT')).toHaveLength(2))
    expect(queued('PRICE_SNAPSHOT')[1]).toMatchObject({
      baseCurrency: 'BRL',
      payload: { basePrice: 100.45 },
    })
  })
})

describe('a wish queued with a stamped base', () => {
  it('stays in the stamped dollars in the list', async () => {
    queueChain('USD')
    renderAt('/wishlist')

    const card = (await screen.findByRole('link', { name: 'Camera' })).closest('li')!
    expect(card).toHaveTextContent(/US\$\s2\.000,25/)
    expect(card).not.toHaveTextContent(/JP¥/)
  })

  it('stays in the stamped dollars on its page and in the form', async () => {
    queueChain('USD')
    const person = renderAt(ITEM_PATH)

    expect(await screen.findByText(/À vista · US\$\s100,45/)).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/JP¥/)

    await person.click(screen.getByRole('button', { name: 'Editar item' }))
    const dialog = await dialogNamed('Editar item')
    expect(dialog.getByLabelText('Preço alvo (USD)')).toHaveValue('2000,25')
  })
})
