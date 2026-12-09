import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PurchaseOption, WishlistItemDetail } from './types'
import WishlistItemPage from './WishlistItemPage'

/**
 * Deleting a wishlist item or one of its purchase options may be refused by the
 * API (409/422, RFC 9457 problem detail in pt-BR). The reason belongs inside the
 * confirmation; the dialog stays open, the item stays on screen, and the page
 * must not navigate away as if the delete had worked.
 */

// The children are not under test and fetch on their own.
vi.mock('./price-history/PriceHistorySection', () => ({ default: () => null }))
vi.mock('./price-history/LocalPriceHistory', () => ({ default: () => null }))
vi.mock('./price-history/CaptureOptionPriceDialog', () => ({ default: () => null }))
vi.mock('./ExecutePurchaseDialog', () => ({ default: () => null }))
vi.mock('./AnalysisPanel', () => ({ default: () => null }))

const ITEM_DETAIL = 'Este item já tem uma compra registrada e não pode ser excluído.'
const OPTION_DETAIL = 'Esta opção foi usada em uma compra e não pode ser excluída.'

const OPTION: PurchaseOption = {
  id: 11,
  merchant: 'Loja sintética',
  kind: 'CASH',
  basePrice: 1000,
  shipping: 0,
  fees: 0,
  nominalCost: 1000,
  installmentCount: null,
  installmentAmount: null,
  creditCardId: null,
  creditCardName: null,
  notes: null,
  version: 1,
}

const ITEM: WishlistItemDetail = {
  id: 7,
  name: 'Camera sintética',
  notes: null,
  category: null,
  currency: 'BRL',
  referencePrice: 1500,
  targetPrice: 900,
  priority: 'HIGH',
  desiredDate: null,
  status: 'PLANNING',
  options: [OPTION],
  version: 2,
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

function problem(status: number, detail: string): Response {
  return json({ type: 'about:blank', title: 'Conflito', status, detail }, status)
}

function mockApi(status: number) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'DELETE') {
      return url.endsWith('/options/11') ? problem(status, OPTION_DETAIL) : problem(status, ITEM_DETAIL)
    }
    if (url.endsWith('/wishlist/7')) return json(ITEM)
    return json({})
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/wishlist/7']}>
        <Routes>
          <Route path="/wishlist/:id" element={<WishlistItemPage />} />
          <Route path="/wishlist" element={<p>Rota da lista de desejos</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function deleteCalls(fetchMock: ReturnType<typeof mockApi>) {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe.each([409, 422])('excluir item recusado pela API (%i)', (status) => {
  it('mostra o motivo no diálogo, não navega e mantém o item na tela', async () => {
    const fetchMock = mockApi(status)
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: 'Excluir' }))
    const dialog = await screen.findByRole('dialog', { name: 'Excluir item' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(ITEM_DETAIL)
    expect(deleteCalls(fetchMock)).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: 'Excluir item' })).toBeInTheDocument()
    expect(screen.queryByText('Rota da lista de desejos')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Camera sintética' })).toBeInTheDocument()
  })

  it('não repete o aviso antigo quando o diálogo é reaberto', async () => {
    mockApi(status)
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: 'Excluir' }))
    const dialog = await screen.findByRole('dialog', { name: 'Excluir item' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
    await within(dialog).findByRole('alert')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))

    await userEvent.click(screen.getByRole('button', { name: 'Excluir' }))
    const reopened = await screen.findByRole('dialog', { name: 'Excluir item' })
    expect(within(reopened).queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe.each([409, 422])('excluir opção recusada pela API (%i)', (status) => {
  it('mostra o motivo no diálogo, mantém o diálogo aberto e a opção na tela', async () => {
    const fetchMock = mockApi(status)
    renderPage()
    await userEvent.click(
      await screen.findByRole('button', { name: 'Excluir opção de Loja sintética' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Excluir opção' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(OPTION_DETAIL)
    expect(deleteCalls(fetchMock)).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: 'Excluir opção' })).toBeInTheDocument()
    expect(screen.getByText('Loja sintética')).toBeInTheDocument()
  })
})
