import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { colourOf, colourRules } from '../../test/cascade'
import CreditCardDetailPage from './CreditCardDetailPage'
import CreditCardsPage from './CreditCardsPage'
import type { CreditCard, InvoiceStatus, InvoiceSummary } from './types'

/**
 * What is owed on an overdue invoice keeps the danger colour: the line on the
 * card of the list ("Venceu em …") and the amount of each overdue month.
 * Both are coloured by a class, so the amount's sign and integer must follow it;
 * an invoice that is not overdue stays neutral.
 */

const rules = colourRules('index.css', 'features/credit-cards/credit-cards.css')

function invoice(id: number, month: string, status: InvoiceStatus, outstanding = 300): InvoiceSummary {
  return {
    id,
    cardId: 1,
    currency: 'BRL',
    referenceMonth: month,
    closingDate: `${month}-10`,
    dueDate: `${month}-17`,
    status,
    purchaseTotal: 300,
    adjustmentsNet: 0,
    invoiceTotal: 300,
    amountPaid: 0,
    outstandingAmount: outstanding,
    installmentCount: 1,
  }
}

function card(overrides: Partial<CreditCard> = {}): CreditCard {
  return {
    id: 1,
    name: 'Cartão Atrasado',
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
      invoiceId: null,
      referenceMonth: '2031-03',
      closingDate: '2031-03-10',
      dueDate: '2031-03-17',
    },
    nextDueInvoice: null,
    ...overrides,
  }
}

function stubApi(routes: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).split('?')[0].replace(/^.*\/api/, '')
      return new Response(JSON.stringify(path in routes ? routes[path] : { title: path }), {
        status: path in routes ? 200 : 404,
        headers: { 'Content-Type': path in routes ? 'application/json' : 'application/problem+json' },
      })
    }),
  )
}

function renderAt(ui: ReactNode, path: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('overdue amounts keep the danger colour', () => {
  it('on the "Venceu em" line of the card in the list, and not on a calm card', async () => {
    const overdue = card({
      nextDueInvoice: { ...invoice(11, '2026-10', 'OVERDUE', 500), dueDate: '2026-11-10' },
    })
    const calm = card({
      id: 2,
      name: 'Cartão Tranquilo',
      nextDueInvoice: { ...invoice(12, '2031-03', 'CLOSED', 200), cardId: 2 },
    })
    stubApi({ '/credit-cards': [overdue, calm] })
    renderAt(<CreditCardsPage />, '/')

    const late = (await screen.findByRole('link', { name: /Cartão Atrasado/ })).closest('li')!
    const line = late.querySelector('.cc-card-overdue-line .money-int')!
    expect(line).toHaveTextContent('500')
    expect(colourOf(line, rules)).toBe('var(--negative)')

    const calmRow = screen.getByRole('link', { name: /Cartão Tranquilo/ }).closest('li')!
    expect(calmRow.querySelector('.cc-card-overdue-line')).toBeNull()
  })

  it('on the amount of an overdue month only', async () => {
    stubApi({
      '/credit-cards/1': card(),
      '/credit-cards/1/invoices': [
        invoice(2, '2031-02', 'OVERDUE', 111),
        invoice(4, '2030-12', 'PAID', 0),
        invoice(1, '2031-03', 'OPEN', 300),
      ],
      '/credit-cards/1/purchases': { content: [], page: 0, size: 10, totalElements: 0, totalPages: 0 },
    })
    renderAt(
      <Routes>
        <Route path="/credit-cards/:cardId" element={<CreditCardDetailPage />} />
      </Routes>,
      '/credit-cards/1',
    )

    const month = async (name: string) =>
      within((await screen.findByRole('link', { name })).closest('li')!)
    const owed = (await month('fevereiro de 2031')).getByText('111', { selector: '.money-int' })
    expect(colourOf(owed, rules)).toBe('var(--negative)')

    for (const name of ['dezembro de 2030', 'março de 2031']) {
      for (const figure of (await month(name)).getAllByText(/^300$/, { selector: '.money-int' })) {
        expect(colourOf(figure, rules)).not.toBe('var(--negative)')
      }
    }
  })
})
