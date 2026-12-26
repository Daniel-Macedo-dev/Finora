import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { amount } from '../../../test/money'
import CreditCardsPage from '../CreditCardsPage'
import type { CreditCard, InvoiceStatus } from '../types'

/**
 * The list as a lead and a queue: which invoice has to be paid next, for how
 * much, and how to open it.
 */

function card(id: number, name: string, overrides: Partial<CreditCard> = {}): CreditCard {
  return {
    id,
    name,
    issuer: 'Banco Sintético',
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
      referenceMonth: '2031-05',
      closingDate: '2031-05-10',
      dueDate: '2031-05-17',
    },
    nextDueInvoice: null,
    ...overrides,
  }
}

function due(
  id: number,
  name: string,
  status: InvoiceStatus,
  dueDate: string,
  outstanding = id * 100,
): CreditCard {
  return card(id, name, {
    nextDueInvoice: {
      id: 100 + id,
      cardId: id,
      currency: 'BRL',
      referenceMonth: dueDate.slice(0, 7),
      closingDate: dueDate,
      dueDate,
      status,
      purchaseTotal: outstanding,
      adjustmentsNet: 0,
      invoiceTotal: outstanding,
      amountPaid: 0,
      outstandingAmount: outstanding,
      installmentCount: 1,
    },
  })
}

function renderList(cards: CreditCard[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(cards), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    ),
  )
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <CreditCardsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/** The card names of the part of the list under a heading, in reading order. */
function namesUnder(title: string): string[] {
  const part = screen.getByRole('heading', { level: 2, name: title }).parentElement!
  return within(part)
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent!)
}

const box = (name: string) => screen.getByRole('link', { name }).closest('li')!

const openLink = (name: string) => within(box(name)).getByRole('link', { name: 'Ver fatura' })

describe('the lead and the queue', () => {
  it('with no overdue invoice, leads with the next one due and queues the rest by date', async () => {
    renderList([
      card(1, 'Sem fatura'),
      due(2, 'Depois', 'OPEN', '2031-04-20'),
      due(3, 'Primeiro', 'CLOSED', '2031-03-02'),
    ])

    await screen.findByRole('link', { name: 'Primeiro' })
    expect(namesUnder('Próxima a vencer')).toEqual(['Primeiro'])
    expect(namesUnder('Na fila')).toEqual(['Depois', 'Sem fatura'])
    expect(box('Primeiro').textContent).toContain('Vence em 02/03/2031')
    expect(openLink('Primeiro')).toHaveAttribute('href', '/credit-cards/3/invoices/103')
    expect(openLink('Primeiro')).toHaveClass('btn-primary')
    expect(openLink('Depois')).toHaveClass('btn-secondary')
    expect(box('Sem fatura').textContent).toContain('Nenhuma fatura em aberto')
    expect(screen.queryByText('Pagar primeiro')).toBeNull()
  })

  it('leads with the only overdue invoice, whatever else is due soon', async () => {
    renderList([
      due(1, 'Amanhã', 'CLOSED', '2031-03-02'),
      due(2, 'Atrasado', 'OVERDUE', '2031-02-10'),
    ])

    await screen.findByRole('link', { name: 'Atrasado' })
    expect(namesUnder('Fatura vencida')).toEqual(['Atrasado'])
    expect(namesUnder('Na fila')).toEqual(['Amanhã'])
    expect(box('Atrasado').textContent).toContain('Venceu em 10/02/2031')
    expect(within(box('Atrasado')).getByText('Vencida')).toBeInTheDocument()
    expect(within(box('Atrasado')).getByText(amount(/^R\$\s200,00$/))).toBeInTheDocument()
  })

  it('shows four overdue invoices together, oldest first, and no sum of them', async () => {
    const { container } = renderList([
      due(1, 'Terceiro', 'OVERDUE', '2031-02-16'),
      due(2, 'Primeiro', 'OVERDUE', '2031-02-01'),
      due(3, 'Na sequência', 'CLOSED', '2031-03-02'),
      due(4, 'Quarto', 'OVERDUE', '2031-02-23'),
      due(5, 'Segundo', 'OVERDUE', '2031-02-09'),
    ])

    await screen.findByRole('link', { name: 'Primeiro' })
    expect(namesUnder('Faturas vencidas (4)')).toEqual(['Primeiro', 'Segundo', 'Terceiro', 'Quarto'])
    expect(namesUnder('Na fila')).toEqual(['Na sequência'])
    // Each card is listed once, and every lead invoice can be opened.
    expect(screen.getAllByRole('listitem')).toHaveLength(5)
    expect(screen.getAllByRole('link', { name: 'Ver fatura' })).toHaveLength(5)
    expect(within(box('Primeiro')).getByText('Pagar primeiro')).toBeInTheDocument()
    expect(screen.getAllByText('Pagar primeiro')).toHaveLength(1)
    expect(openLink('Primeiro')).toHaveClass('btn-primary')
    expect(openLink('Segundo')).toHaveClass('btn-secondary')
    // 200 + 100 + 400 + 500: the API sends no total, so none is shown.
    expect(container.textContent).not.toMatch(/R\$\s1\.200,00/)
  })

  it('says once that there is nothing to pay, with no lead', async () => {
    renderList([card(1, 'Um'), card(2, 'Outro')])

    await screen.findByRole('link', { name: 'Um' })
    expect(screen.getAllByText('Nenhuma fatura em aberto')).toHaveLength(1)
    expect(namesUnder('Nenhuma fatura em aberto')).toEqual(['Um', 'Outro'])
    expect(screen.queryByRole('heading', { name: /vencida|a vencer|Na fila/i })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Ver fatura' })).toBeNull()
    // The limit is still there for every card.
    expect(box('Um').textContent).toContain('25% usado')
    expect(box('Outro').textContent).toMatch(/Limite livre\s*R\$\s3\.750,00/)
  })

  it('puts both invoices of a shared due date in the lead and calls neither the first', async () => {
    renderList([
      due(1, 'Empate A', 'CLOSED', '2031-03-02'),
      due(2, 'Mais tarde', 'OPEN', '2031-03-09'),
      due(3, 'Empate B', 'CLOSED', '2031-03-02'),
    ])

    await screen.findByRole('link', { name: 'Empate A' })
    expect(namesUnder('Próximas a vencer (2)')).toEqual(['Empate A', 'Empate B'])
    expect(namesUnder('Na fila')).toEqual(['Mais tarde'])
    expect(screen.queryByText('Pagar primeiro')).toBeNull()
    expect(openLink('Empate A')).toHaveClass('btn-secondary')
  })

  it('keeps a closed card folded and out of the lead and the queue', async () => {
    renderList([
      card(1, 'Antigo', { archived: true }),
      due(2, 'Atual', 'OPEN', '2031-03-02'),
    ])

    await screen.findByRole('link', { name: 'Atual' })
    expect(screen.queryByRole('link', { name: 'Antigo' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Na fila' })).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Encerrados (1)' }))

    expect(within(box('Antigo')).getByText('Encerrado')).toBeInTheDocument()
    expect(namesUnder('Próxima a vencer')).toEqual(['Atual'])
  })
})
