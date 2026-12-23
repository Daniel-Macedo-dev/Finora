import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { amount as amountMatcher } from '../../test/money'
import { screen, within } from '../../test/screen'
import type { OutboxEntry } from '../../offline/outbox/types'
import type { WishlistItemSummary } from './types'
import WishlistPage from './WishlistPage'

/**
 * A wishlist price only means something together with the currency the item is
 * denominated in. The list used to print every figure as reais; these tests hold
 * each card to the currency the server sent, and a card that exists only in the
 * offline queue to the cached base currency.
 */

const vault = vi.hoisted(() => ({ current: null as unknown }))

vi.mock('../../offline/VaultProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
  useOptionalVault: () => vault.current,
}))

function summary(overrides: Partial<WishlistItemSummary>): WishlistItemSummary {
  return {
    id: 1,
    name: 'Item',
    notes: null,
    category: null,
    currency: 'BRL',
    referencePrice: null,
    targetPrice: null,
    priority: 'MEDIUM',
    desiredDate: null,
    status: 'PLANNING',
    optionCount: 1,
    bestNominalCost: null,
    priceObservationCount: 0,
    latestObservedPrice: null,
    latestObservedOn: null,
    historicalMinimum: null,
    targetReached: null,
    version: 0,
    ...overrides,
  }
}

const BRL_ITEM = summary({
  id: 1,
  name: 'Notebook em reais',
  currency: 'BRL',
  bestNominalCost: 4800,
  latestObservedPrice: 4900,
  historicalMinimum: 4700,
  targetPrice: 4500,
})

const USD_ITEM = summary({
  id: 2,
  name: 'Camera em dólares',
  currency: 'USD',
  bestNominalCost: 1250.5,
  latestObservedPrice: 1300,
  historicalMinimum: 1200,
  targetPrice: 1100,
})

const JPY_ITEM = summary({
  id: 3,
  name: 'Console em ienes',
  currency: 'JPY',
  bestNominalCost: 150000,
  latestObservedPrice: 160000,
  historicalMinimum: 140000,
  targetPrice: 130000,
})

function renderList(items: WishlistItemSummary[], settings?: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(items), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    ),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  if (settings !== undefined) client.setQueryData(['settings'], settings)
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WishlistPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function card(name: string) {
  const link = await screen.findByRole('link', { name })
  return within(link.closest('li') as HTMLElement)
}

afterEach(() => {
  cleanup()
  vault.current = null
  vi.unstubAllGlobals()
})

describe('wishlist list — amounts in the item currency', () => {
  it('keeps a BRL card exactly as it was', async () => {
    renderList([BRL_ITEM])
    const view = await card('Notebook em reais')
    // The row leads with the last observed price once and shows the target; the
    // best option and the lowest price live on the item page.
    expect(view.getByText('R$ 4.900,00')).toBeInTheDocument()
    expect(view.getByText('R$ 4.500,00')).toBeInTheDocument()
  })

  it('shows every figure of a USD card as US$, never as reais', async () => {
    renderList([USD_ITEM])
    const view = await card('Camera em dólares')
    expect(view.getByText('US$ 1.300,00')).toBeInTheDocument()
    expect(view.getByText('US$ 1.100,00')).toBeInTheDocument()
    expect(screen.queryByText(/R\$/)).not.toBeInTheDocument()
  })

  it('shows a JPY card without invented cents', async () => {
    renderList([JPY_ITEM])
    const view = await card('Console em ienes')
    for (const text of ['160.000', '130.000']) {
      const amount = view.getByText(
        amountMatcher(new RegExp(`¥\\s?${text.replace('.', '\\.')}$`)),
      )
      expect(amount).toBeInTheDocument()
      expect(amount.textContent).not.toContain(',00')
    }
    expect(screen.queryByText(/R\$/)).not.toBeInTheDocument()
  })

  it('formats each card in its own currency when currencies are mixed', async () => {
    renderList([BRL_ITEM, USD_ITEM, JPY_ITEM])
    const brl = await card('Notebook em reais')
    const usd = await card('Camera em dólares')
    const jpy = await card('Console em ienes')
    expect(brl.getByText('R$ 4.900,00')).toBeInTheDocument()
    expect(usd.getByText('US$ 1.300,00')).toBeInTheDocument()
    expect(jpy.getByText(amountMatcher(/¥\s?160\.000$/))).toBeInTheDocument()
    expect(brl.queryByText(/US\$/)).not.toBeInTheDocument()
    expect(usd.queryByText(/R\$/)).not.toBeInTheDocument()
  })
})

describe('wishlist list — a refused change and a later accepted one', () => {
  it('does not lay the refused change over the server item', async () => {
    const refused: OutboxEntry = {
      clientMutationId: 'mutation-1',
      resourceType: 'WISHLIST_ITEM',
      operation: 'UPDATE',
      target: { serverId: 1 },
      clientResourceId: '1',
      baseVersion: 0,
      payload: { name: 'Nome recusado', priority: 'HIGH' },
      dependencies: [],
      status: 'FAILED_PERMANENT',
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-07-01T00:00:00.000Z',
      attemptCount: 1,
      nextAttemptAt: null,
      lastError: null,
      conflict: null,
      label: 'Nome recusado',
    }
    // What the queue records when the server accepts the change after it.
    const accepted = {
      resourceType: 'WISHLIST_ITEM',
      clientResourceId: '1',
      serverId: 1,
      serverVersion: 0,
      mappedAt: '2026-07-02T00:00:00.000Z',
    }
    vault.current = { entries: [refused], mappings: [accepted], state: 'UNLOCKED_OFFLINE' }
    renderList([BRL_ITEM])

    expect(await screen.findByRole('link', { name: 'Notebook em reais' })).toBeInTheDocument()
    expect(screen.queryByText('Nome recusado')).not.toBeInTheDocument()
  })
})

describe('wishlist list — an item that exists only in the offline queue', () => {
  const queued: OutboxEntry = {
    clientMutationId: 'mutation-1',
    resourceType: 'WISHLIST_ITEM',
    operation: 'CREATE',
    target: { clientResourceId: 'item-1' },
    clientResourceId: 'item-1',
    baseVersion: null,
    payload: { name: 'Tablet offline', priority: 'HIGH', targetPrice: 2000 },
    dependencies: [],
    status: 'PENDING',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    conflict: null,
    label: 'Tablet offline',
  }

  function withQueue() {
    vault.current = { entries: [queued], mappings: [], state: 'UNLOCKED_OFFLINE' }
  }

  it('is shown in the cached base currency', async () => {
    withQueue()
    renderList([], { baseCurrency: 'USD' })
    const view = await card('Tablet offline')
    expect(view.getByText('US$ 2.000,00')).toBeInTheDocument()
  })

  it('is shown in JPY without cents when that is the base currency', async () => {
    withQueue()
    renderList([], { baseCurrency: 'JPY' })
    const view = await card('Tablet offline')
    const amount = view.getByText(amountMatcher(/¥\s?2\.000$/))
    expect(amount.textContent).not.toContain(',00')
  })

  it('falls back to reais when the settings were never cached', async () => {
    withQueue()
    renderList([])
    const view = await card('Tablet offline')
    expect(view.getByText('R$ 2.000,00')).toBeInTheDocument()
  })

  it('falls back to reais when the cached base currency is not a known one', async () => {
    withQueue()
    renderList([], { baseCurrency: 'XXX' })
    const view = await card('Tablet offline')
    expect(view.getByText('R$ 2.000,00')).toBeInTheDocument()
  })

  it('is shown in the currency it was created with, not the cached base', async () => {
    vault.current = {
      entries: [{ ...queued, payload: { ...queued.payload, currency: 'USD' } }],
      mappings: [],
      state: 'UNLOCKED_OFFLINE',
    }
    renderList([], { baseCurrency: 'BRL' })
    const view = await card('Tablet offline')
    expect(view.getByText('US$ 2.000,00')).toBeInTheDocument()
    expect(screen.queryByText(/R\$/)).not.toBeInTheDocument()
  })

  it('is shown in yen without cents when it was created in JPY under a BRL base', async () => {
    vault.current = {
      entries: [{ ...queued, payload: { ...queued.payload, currency: 'JPY' } }],
      mappings: [],
      state: 'UNLOCKED_OFFLINE',
    }
    renderList([], { baseCurrency: 'BRL' })
    const view = await card('Tablet offline')
    const amount = view.getByText(amountMatcher(/¥\s?2\.000$/))
    expect(amount.textContent).not.toContain(',00')
  })

  it('keeps the base for a queued item whose created currency is not a known one', async () => {
    vault.current = {
      entries: [{ ...queued, payload: { ...queued.payload, currency: 'XXX' } }],
      mappings: [],
      state: 'UNLOCKED_OFFLINE',
    }
    renderList([], { baseCurrency: 'USD' })
    const view = await card('Tablet offline')
    expect(view.getByText('US$ 2.000,00')).toBeInTheDocument()
  })

  it('shows an edit waiting behind an unanswered creation', async () => {
    const edit: OutboxEntry = {
      ...queued,
      clientMutationId: 'mutation-2',
      operation: 'UPDATE',
      payload: { name: 'Tablet novo', priority: 'HIGH', targetPrice: 1500, currency: 'USD' },
      label: 'Tablet novo',
    }
    vault.current = { entries: [queued, edit], mappings: [], state: 'UNLOCKED_OFFLINE' }
    renderList([], { baseCurrency: 'BRL' })

    const view = await card('Tablet novo')
    expect(view.getByText('US$ 1.500,00')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Tablet offline' })).not.toBeInTheDocument()
  })

  it('keeps the currency of the server row when an edit is queued over it', async () => {
    const edit: OutboxEntry = {
      ...queued,
      operation: 'UPDATE',
      target: { serverId: 2 },
      clientResourceId: '2',
      baseVersion: 0,
      payload: { name: 'Camera em dólares', priority: 'MEDIUM', targetPrice: 900 },
    }
    vault.current = { entries: [edit], mappings: [], state: 'UNLOCKED_OFFLINE' }
    renderList([USD_ITEM], { baseCurrency: 'JPY' })
    const view = await card('Camera em dólares')
    expect(view.getByText('US$ 900,00')).toBeInTheDocument()
  })

  it('drops the target state when a queued edit changes the target it was computed on', async () => {
    // Server: observed 1300 against a target of 1100 -> "não atingido". The queued
    // edit moves the target to 1400; the old flag no longer describes it.
    const edit: OutboxEntry = {
      ...queued,
      operation: 'UPDATE',
      target: { serverId: 2 },
      clientResourceId: '2',
      baseVersion: 0,
      payload: { name: 'Camera em dólares', priority: 'MEDIUM', targetPrice: 1400 },
    }
    vault.current = { entries: [edit], mappings: [], state: 'UNLOCKED_OFFLINE' }
    renderList(
      [
        {
          ...USD_ITEM,
          latestObservedOn: '2026-05-01',
          targetReached: false,
        },
      ],
      { baseCurrency: 'JPY' },
    )
    const view = await card('Camera em dólares')
    expect(view.getByText('US$ 1.400,00')).toBeInTheDocument()
    expect(view.getByText('US$ 1.300,00')).toBeInTheDocument()
    expect(view.queryByText(/Alvo (não )?atingido/)).not.toBeInTheDocument()
  })
})
