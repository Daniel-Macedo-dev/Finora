import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { localId } from '../../offline/outbox/projection'
import type { OutboxEntry } from '../../offline/outbox/types'
import { printed } from '../../test/money'
import type { PurchaseOption, WishlistItemDetail } from './types'
import WishlistItemPage from './WishlistItemPage'

/**
 * The item page prints a reference price, a target price and, per purchase
 * option, base price, installments, shipping, fees and total cost. All of them
 * are denominated in the item's currency. The page used to format the first
 * seven as reais regardless; these tests hold it to the currency the API sent
 * (or, for an item that exists only in the queue, the cached base currency) and
 * check the currency reaches the children that will need it.
 */

const vault = vi.hoisted(() => ({ current: null as unknown }))
const childProps = vi.hoisted(() => ({
  priceHistory: [] as Array<Record<string, unknown>>,
  localPriceHistory: [] as Array<Record<string, unknown>>,
  executePurchase: [] as Array<Record<string, unknown>>,
  capture: [] as Array<Record<string, unknown>>,
}))

vi.mock('../../offline/VaultProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
  useOptionalVault: () => vault.current,
}))

// The children are not what is under test: each one just records the props the
// page handed it, so the currency they receive is observable.
vi.mock('./price-history/PriceHistorySection', () => ({
  default: (props: Record<string, unknown>) => {
    childProps.priceHistory.push(props)
    return null
  },
}))
vi.mock('./price-history/LocalPriceHistory', () => ({
  default: (props: Record<string, unknown>) => {
    childProps.localPriceHistory.push(props)
    return null
  },
}))
vi.mock('./ExecutePurchaseDialog', () => ({
  default: (props: Record<string, unknown>) => {
    childProps.executePurchase.push(props)
    return null
  },
}))
vi.mock('./price-history/CaptureOptionPriceDialog', () => ({
  default: (props: Record<string, unknown>) => {
    childProps.capture.push(props)
    return null
  },
}))
vi.mock('./AnalysisPanel', () => ({ default: () => null }))

const CASH: PurchaseOption = {
  id: 11,
  merchant: 'Loja a vista',
  kind: 'CASH',
  basePrice: 1000,
  shipping: 50,
  fees: 20,
  nominalCost: 1070,
  installmentCount: null,
  installmentAmount: null,
  creditCardId: null,
  creditCardName: null,
  notes: null,
  version: 1,
}

const INSTALLMENT: PurchaseOption = {
  ...CASH,
  id: 12,
  merchant: 'Loja parcelada',
  kind: 'INSTALLMENT',
  basePrice: 1200,
  shipping: 30,
  fees: 15,
  nominalCost: 1245,
  installmentCount: 10,
  installmentAmount: 120,
}

function detail(overrides: Partial<WishlistItemDetail>): WishlistItemDetail {
  return {
    id: 7,
    name: 'Camera',
    notes: null,
    category: null,
    currency: 'BRL',
    referencePrice: 1500,
    targetPrice: 900,
    priority: 'HIGH',
    desiredDate: null,
    status: 'PLANNING',
    options: [CASH, INSTALLMENT],
    version: 2,
    ...overrides,
  }
}

function renderItemPage(item: WishlistItemDetail | null, path: string, settings?: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (item && url.endsWith(`/wishlist/${item.id}`)) {
        return new Response(JSON.stringify(item), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ title: 'Não encontrado' }), { status: 404 })
    }),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  if (settings !== undefined) client.setQueryData(['settings'], settings)
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/wishlist/:id" element={<WishlistItemPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function lastOf(list: Array<Record<string, unknown>>) {
  return list[list.length - 1]
}

/** The amounts printed in an option row (a list item), by the amount they show. */
function inOptionRows(amount: string): HTMLElement[] {
  return screen.getAllByText(printed(amount)).filter((element) => element.closest('li') !== null)
}

afterEach(() => {
  cleanup()
  vault.current = null
  vi.unstubAllGlobals()
  for (const list of Object.values(childProps)) list.length = 0
})

describe('wishlist item page — BRL item', () => {
  it('keeps every figure exactly as it was', async () => {
    renderItemPage(detail({}), '/wishlist/7')
    expect(await screen.findByText(printed('R$ 1.500,00'))).toBeInTheDocument()
    expect(screen.getByText(printed('R$ 900,00'))).toBeInTheDocument()
    expect(screen.getByText(/À vista · R\$ 1\.000,00/)).toBeInTheDocument()
    expect(screen.getByText(/frete R\$ 50,00/)).toBeInTheDocument()
    expect(screen.getByText(/taxas R\$ 20,00/)).toBeInTheDocument()
    expect(screen.getByText(/10× de R\$ 120,00 · total R\$ 1\.200,00/)).toBeInTheDocument()
    expect(inOptionRows('R$ 1.070,00')).toHaveLength(1)
    expect(inOptionRows('R$ 1.245,00')).toHaveLength(1)
  })
})

describe('wishlist item page — USD item', () => {
  async function renderUsd() {
    renderItemPage(detail({ currency: 'USD' }), '/wishlist/7')
    await screen.findByText(printed('US$ 1.500,00'))
  }

  it('shows the reference and target price in dollars', async () => {
    await renderUsd()
    expect(screen.getByText(printed('US$ 1.500,00'))).toBeInTheDocument()
    expect(screen.getByText(printed('US$ 900,00'))).toBeInTheDocument()
  })

  it('shows every option row in dollars', async () => {
    await renderUsd()
    expect(screen.getByText(/À vista · US\$ 1\.000,00/)).toBeInTheDocument()
    expect(screen.getByText(/frete US\$ 50,00/)).toBeInTheDocument()
    expect(screen.getByText(/taxas US\$ 20,00/)).toBeInTheDocument()
    expect(screen.getByText(/10× de US\$ 120,00 · total US\$ 1\.200,00/)).toBeInTheDocument()
    expect(inOptionRows('US$ 1.070,00')).toHaveLength(1)
    expect(inOptionRows('US$ 1.245,00')).toHaveLength(1)
  })

  it('never shows reais anywhere on the page', async () => {
    await renderUsd()
    expect(document.body.textContent).not.toContain('R$')
  })
})

describe('wishlist item page — JPY item', () => {
  async function renderJpy() {
    renderItemPage(
      detail({
        currency: 'JPY',
        referencePrice: 150000,
        targetPrice: 120000,
        options: [
          { ...CASH, basePrice: 140000, shipping: 500, fees: 300, nominalCost: 140800 },
          {
            ...INSTALLMENT,
            basePrice: 150000,
            shipping: 0,
            fees: 0,
            nominalCost: 150000,
            installmentAmount: 15000,
          },
        ],
      }),
      '/wishlist/7',
    )
    await screen.findByText(printed('JP¥ 150.000'), { selector: '.wishlist-detail-facts .money' })
  }

  it('shows the reference and target price without invented cents', async () => {
    await renderJpy()
    const reference = screen.getByText(printed('JP¥ 150.000'), {
      selector: '.wishlist-detail-facts .money',
    })
    const target = screen.getByText(printed('JP¥ 120.000'), {
      selector: '.wishlist-detail-facts .money',
    })
    expect(reference.textContent).not.toContain(',00')
    expect(target.textContent).not.toContain(',00')
  })

  it('shows every option row without invented cents', async () => {
    await renderJpy()
    expect(screen.getByText(/À vista · JP¥\s?140\.000(?!,)/)).toBeInTheDocument()
    expect(screen.getByText(/frete JP¥\s?500(?!,)/)).toBeInTheDocument()
    expect(screen.getByText(/taxas JP¥\s?300(?!,)/)).toBeInTheDocument()
    expect(screen.getByText(/10× de JP¥\s?15\.000 · total JP¥\s?150\.000$/)).toBeInTheDocument()
    expect(screen.getByText(printed('JP¥ 140.800'), { selector: '.money' })).toBeInTheDocument()
  })

  it('shows neither reais nor a decimal comma anywhere on the page', async () => {
    await renderJpy()
    expect(document.body.textContent).not.toContain('R$')
    expect(document.body.textContent).not.toContain(',00')
  })
})

describe('wishlist item page — the currency reaches the children', () => {
  it('hands the item currency to the price history section', async () => {
    renderItemPage(detail({ currency: 'USD' }), '/wishlist/7')
    await screen.findByText(printed('US$ 1.500,00'))
    expect(lastOf(childProps.priceHistory)?.currency).toBe('USD')
  })

  it('hands the item currency to the capture dialog', async () => {
    renderItemPage(detail({ currency: 'JPY' }), '/wishlist/7')
    await screen.findByText(printed('JP¥ 1.500'), { selector: '.wishlist-detail-facts .money' })
    expect(lastOf(childProps.capture)?.currency).toBe('JPY')
  })

  it('hands the item currency to the execute-purchase form', async () => {
    renderItemPage(detail({ currency: 'USD' }), '/wishlist/7')
    const row = (await screen.findByText('Loja a vista')).closest('li') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Comprar' }))
    expect(lastOf(childProps.executePurchase)?.currency).toBe('USD')
  })
})

describe('wishlist item page — an item that exists only in the offline queue', () => {
  const queued: OutboxEntry = {
    clientMutationId: 'mutation-1',
    resourceType: 'WISHLIST_ITEM',
    operation: 'CREATE',
    target: { clientResourceId: 'item-1' },
    clientResourceId: 'item-1',
    baseVersion: null,
    payload: { name: 'Tablet offline', priority: 'HIGH', referencePrice: 2500, targetPrice: 2000 },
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

  const optionEntry: OutboxEntry = {
    ...queued,
    clientMutationId: 'mutation-2',
    resourceType: 'PURCHASE_OPTION',
    clientResourceId: 'option-1',
    target: { clientResourceId: 'option-1' },
    dependencies: ['item-1'],
    payload: { item: { clientResourceId: 'item-1' }, merchant: 'Loja A', kind: 'CASH', basePrice: 100, shipping: 20, fees: 5 },
    label: 'Loja A',
  }

  function renderQueued(settings?: unknown) {
    vault.current = { entries: [queued, optionEntry], mappings: [], state: 'UNLOCKED_OFFLINE' }
    return renderItemPage(null, `/wishlist/${localId('item-1')}`, settings)
  }

  it('is shown in reais without a stamp, whatever the cached base', async () => {
    renderQueued({ baseCurrency: 'USD' })
    expect(await screen.findByText(printed('R$ 2.500,00'))).toBeInTheDocument()
    expect(screen.getByText(printed('R$ 2.000,00'))).toBeInTheDocument()
    expect(screen.getByText(/À vista · R\$ 100,00/)).toBeInTheDocument()
    expect(screen.getByText(printed('R$ 125,00'))).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('US$')
  })

  it('hands those reais to the local price history under a JPY base', async () => {
    renderQueued({ baseCurrency: 'JPY' })
    await screen.findByText(printed('R$ 2.500,00'), { selector: '.wishlist-detail-facts .money' })
    expect(lastOf(childProps.localPriceHistory)?.currency).toBe('BRL')
    expect(lastOf(childProps.capture)?.currency).toBe('BRL')
  })

  it('falls back to reais when the settings were never cached', async () => {
    renderQueued()
    expect(await screen.findByText(printed('R$ 2.500,00'))).toBeInTheDocument()
    expect(lastOf(childProps.localPriceHistory)?.currency).toBe('BRL')
  })

  it('falls back to reais when the cached base currency is not a known one', async () => {
    renderQueued({ baseCurrency: 'XXX' })
    expect(await screen.findByText(printed('R$ 2.500,00'))).toBeInTheDocument()
  })
})
