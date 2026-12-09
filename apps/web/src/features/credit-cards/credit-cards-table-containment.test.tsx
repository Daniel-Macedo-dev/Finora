import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CreditCardDetailPage from './CreditCardDetailPage'
import InvoiceDetailPage from './InvoiceDetailPage'

/**
 * A table of user text never widens the page. Every `.cc-table` sits inside a
 * local `.table-wrap` (only the wrapper may scroll sideways), and a badge that
 * carries user text clips with an ellipsis while its full text stays in the
 * DOM and in the title. jsdom has no layout, so these tests hold the markup
 * contract; the pixels are measured in the browser (`.oc/olhar/VISTO.md`).
 */

const LONG_CATEGORY = 'Equipamentos de informática e acessórios de escritório'

const INVOICE = {
  id: 9,
  cardId: 1,
  currency: 'BRL',
  referenceMonth: '2031-03',
  closingDate: '2031-03-10',
  dueDate: '2031-03-17',
  status: 'PARTIALLY_PAID',
  purchaseTotal: 300,
  adjustmentsNet: 10,
  invoiceTotal: 310,
  amountPaid: 110,
  outstandingAmount: 200,
  installmentCount: 1,
}

const CARD = {
  id: 1,
  name: 'Cartão Viagem',
  issuer: null,
  brand: 'VISA',
  lastFourDigits: '4242',
  currency: 'BRL',
  closingDay: 10,
  dueDay: 17,
  defaultPaymentAccountId: null,
  defaultPaymentAccountName: null,
  archived: false,
  limit: {
    currency: 'BRL',
    creditLimit: 5000,
    usedLimit: 1250,
    availableLimit: 3750,
    utilizationPercent: 25,
  },
  currentCycle: {
    invoiceId: 9,
    referenceMonth: '2031-03',
    closingDate: '2031-03-10',
    dueDate: '2031-03-17',
  },
  nextDueInvoice: INVOICE,
}

const PURCHASES = {
  content: [
    {
      id: 5,
      cardId: 1,
      description: 'Notebook',
      merchant: null,
      category: { id: 3, name: LONG_CATEGORY },
      purchaseDate: '2031-03-02',
      totalAmount: 900,
      installmentCount: 3,
      status: 'CANCELLED',
      wishlistItemId: null,
      notes: null,
      installments: [],
    },
  ],
  page: 0,
  size: 10,
  totalElements: 1,
  totalPages: 1,
}

const DETAIL = {
  invoice: INVOICE,
  installments: [
    {
      id: 1,
      purchaseId: 5,
      description: 'Notebook',
      merchant: null,
      categoryName: LONG_CATEGORY,
      purchaseDate: '2031-03-02',
      sequenceNumber: 1,
      totalInstallments: 3,
      amount: 300,
      status: 'CANCELLED',
    },
  ],
  adjustments: [
    {
      id: 2,
      kind: 'FEE',
      description: 'Anuidade',
      categoryName: LONG_CATEGORY,
      amount: 40,
      status: 'ACTIVE',
      reversedAt: null,
    },
  ],
  payments: [
    {
      id: 4,
      accountId: 7,
      accountName: 'Conta Viagem',
      amount: 110,
      paidOn: '2031-03-12',
      status: 'COMPLETED',
      notes: null,
      reversedAt: null,
    },
  ],
}

function stubApi(routes: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).split('?')[0].replace(/^.*\/api/, '')
      const ok = path in routes
      return new Response(JSON.stringify(ok ? routes[path] : { title: `sem rota ${path}` }), {
        status: ok ? 200 : 404,
        headers: { 'Content-Type': ok ? 'application/json' : 'application/problem+json' },
      })
    }),
  )
}

function renderAt(ui: ReactNode, path: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function expectEveryTableInWrapper(container: HTMLElement, count: number) {
  const tables = container.querySelectorAll('table.cc-table')
  expect(tables).toHaveLength(count)
  for (const table of tables) {
    expect(table.parentElement).toHaveClass('table-wrap')
  }
}

describe('CreditCardDetailPage tables', () => {
  function renderDetail() {
    stubApi({
      '/credit-cards/1': CARD,
      '/credit-cards/1/invoices': [INVOICE],
      '/credit-cards/1/purchases': PURCHASES,
    })
    return renderAt(
      <Routes>
        <Route path="/credit-cards/:cardId" element={<CreditCardDetailPage />} />
      </Routes>,
      '/credit-cards/1',
    )
  }

  it('puts the invoices and purchases tables inside a scroll wrapper', async () => {
    const { container } = renderDetail()
    await screen.findByText('Notebook')
    expectEveryTableInWrapper(container, 2)
  })

  it('clips a long category badge but keeps its full text and title', async () => {
    renderDetail()
    const purchases = within(await screen.findByRole('region', { name: 'Compras' }))
    const badge = await purchases.findByText(LONG_CATEGORY)
    expect(badge).toHaveAttribute('title', LONG_CATEGORY)
    expect(badge).toHaveClass('cc-badge-fit')
    expect(badge).not.toHaveAttribute('aria-hidden')
  })

  it('keeps the invoice status badge in one clipped line with its title', async () => {
    renderDetail()
    const invoices = within(await screen.findByRole('region', { name: 'Faturas' }))
    const badge = await invoices.findByText('Parcialmente paga')
    expect(badge).toHaveAttribute('title', 'Parcialmente paga')
    expect(badge).toHaveClass('cc-badge-fit')
  })

  it('leaves the Cancelada badge outside the struck-through description', async () => {
    renderDetail()
    const purchases = within(await screen.findByRole('region', { name: 'Compras' }))
    const badge = await purchases.findByText('Cancelada')
    const description = screen.getByText('Notebook')
    expect(description).toHaveClass('cc-desc-text')
    expect(description).not.toContainElement(badge)
  })
})

describe('InvoiceDetailPage tables', () => {
  function renderInvoice() {
    stubApi({
      '/credit-cards/1': CARD,
      '/credit-cards/1/invoices/9': DETAIL,
    })
    return renderAt(
      <Routes>
        <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
      </Routes>,
      '/credit-cards/1/invoices/9',
    )
  }

  it('puts the lines and payments tables inside a scroll wrapper', async () => {
    const { container } = renderInvoice()
    await screen.findByRole('region', { name: 'Lançamentos' })
    expectEveryTableInWrapper(container, 2)
  })

  it('clips every category badge in the lines table with a title', async () => {
    renderInvoice()
    const lines = within(await screen.findByRole('region', { name: 'Lançamentos' }))
    const badges = lines.getAllByText(LONG_CATEGORY)
    expect(badges).toHaveLength(2)
    for (const badge of badges) {
      expect(badge).toHaveAttribute('title', LONG_CATEGORY)
      expect(badge).toHaveClass('cc-badge-fit')
    }
  })

  it('leaves the Cancelada badge outside the struck-through description', async () => {
    renderInvoice()
    const lines = within(await screen.findByRole('region', { name: 'Lançamentos' }))
    const badge = lines.getByText('Cancelada')
    const description = lines.getAllByText('Notebook')[0]
    expect(description).toHaveClass('cc-desc-text')
    expect(description).not.toContainElement(badge)
  })
})
