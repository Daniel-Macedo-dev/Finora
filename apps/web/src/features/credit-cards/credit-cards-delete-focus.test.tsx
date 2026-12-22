import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CreditCardDetailPage from './CreditCardDetailPage'
import CreditCardsPage from './CreditCardsPage'
import type { CardPurchase, CreditCard } from './types'

/**
 * Cancelling a purchase takes its row's buttons away, and deleting the card
 * takes the whole page. The keyboard must land on a control that still exists,
 * never on <body>.
 */

function card(id: number, name: string): CreditCard {
  return {
    id,
    name,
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
  }
}

function purchase(id: number, description: string): CardPurchase {
  return {
    id,
    cardId: 1,
    description,
    merchant: null,
    category: { id: 1, name: 'Viagem' },
    purchaseDate: '2031-02-01',
    totalAmount: 300,
    installmentCount: 1,
    status: 'ACTIVE',
    wishlistItemId: null,
    notes: null,
    installments: [],
  }
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderDetail(initialCards: CreditCard[], initialPurchases: CardPurchase[] = []) {
  let cards = initialCards
  let purchases = initialPurchases
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0].replace(/^.*\/api/, '')
      if (init?.method === 'DELETE') {
        cards = cards.filter((item) => path !== `/credit-cards/${item.id}`)
        return new Response(null, { status: 204 })
      }
      if (init?.method === 'POST' && path.endsWith('/cancel')) {
        purchases = purchases.map((item) =>
          path.endsWith(`/purchases/${item.id}/cancel`) ? { ...item, status: 'CANCELLED' } : item,
        )
        return json({})
      }
      if (path === '/credit-cards') return json(cards)
      if (path === '/credit-cards/1') return json(cards.find((item) => item.id === 1))
      if (path === '/credit-cards/1/purchases') {
        return json({
          content: purchases,
          page: 0,
          size: 10,
          totalElements: purchases.length,
          totalPages: 1,
        })
      }
      return json([])
    }),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/credit-cards/1']}>
        <Routes>
          <Route path="/credit-cards" element={<CreditCardsPage />} />
          <Route path="/credit-cards/:cardId" element={<CreditCardDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the focus after cancelling a purchase', () => {
  async function confirmCancel(description: string) {
    await userEvent.click(await screen.findByRole('button', { name: `Cancelar ${description}` }))
    const dialog = screen.getByRole('dialog', { name: 'Cancelar compra' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar compra' }))
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: `Cancelar ${description}` })).toBeNull(),
    )
  }

  const heading = () => screen.getByRole('heading', { name: 'Compras' })

  it('goes to the purchases heading when other purchases can still be cancelled', async () => {
    renderDetail([card(1, 'Cartão Viagem')], [purchase(1, 'Passagem'), purchase(2, 'Hotel')])
    await confirmCancel('Passagem')

    await waitFor(() => expect(heading()).toHaveFocus())
  })

  it('goes to the purchases heading when it was the last one', async () => {
    renderDetail([card(1, 'Cartão Viagem')], [purchase(1, 'Passagem')])
    await confirmCancel('Passagem')

    await waitFor(() => expect(heading()).toHaveFocus())
  })
})

describe('the focus after deleting a card', () => {
  async function askToDelete() {
    const trigger = await screen.findByRole('button', { name: 'Mais ações' })
    trigger.focus()
    await userEvent.keyboard('{Enter}')
    await userEvent.click(screen.getByRole('menuitem', { name: 'Excluir cartão' }))
    return { trigger, dialog: screen.getByRole('dialog', { name: 'Excluir cartão' }) }
  }

  async function confirmDelete() {
    const { dialog } = await askToDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
  }

  it('goes to the card list when other cards are left', async () => {
    renderDetail([card(1, 'Cartão Viagem'), card(2, 'Cartão Casa')])
    await confirmDelete()

    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Cartões cadastrados' })).toHaveFocus(),
    )
  })

  it("goes to the empty state's action when it was the last card", async () => {
    renderDetail([card(1, 'Cartão Viagem')])
    await confirmDelete()

    // The header has a button of the same name: the empty state's is the target.
    const empty = await screen.findByText('Nenhum cartão cadastrado')
    await waitFor(() => {
      expect(document.activeElement).toHaveTextContent('Adicionar cartão')
      expect(empty.parentElement).toContainElement(document.activeElement as HTMLElement)
    })
  })

  it('goes back to the menu button when the delete is cancelled', async () => {
    renderDetail([card(1, 'Cartão Viagem')])
    const { trigger, dialog } = await askToDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))

    expect(trigger).toHaveFocus()
  })
})
