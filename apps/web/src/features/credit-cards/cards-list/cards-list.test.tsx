import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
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

function renderPage(fetcher: () => Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(fetcher))
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <CreditCardsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function renderList(cards: CreditCard[]) {
  return renderPage(
    async () =>
      new Response(JSON.stringify(cards), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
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

const region = () => screen.getByRole('region', { name: 'Cartões cadastrados' })

const layout = () => region().querySelector('.cl-layout')!

const queuePart = () => region().querySelector('.cl-queue')!

/** `count` cards with an invoice due on consecutive days of March 2031. */
const queued = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    due(20 + index, `Fila ${index + 1}`, 'OPEN', `2031-03-${String(10 + index).padStart(2, '0')}`),
  )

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

  it('says "Pagar primeiro" before the name, on the one box the styles make strongest', async () => {
    renderList([
      due(1, 'Segundo', 'OVERDUE', '2031-02-09'),
      due(2, 'Primeiro', 'OVERDUE', '2031-02-01'),
    ])

    await screen.findByRole('link', { name: 'Primeiro' })
    const mark = screen.getByText('Pagar primeiro')
    const name = screen.getByRole('link', { name: 'Primeiro' })
    expect(mark.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(box('Primeiro')).toHaveAttribute('data-first')
    expect(box('Segundo')).not.toHaveAttribute('data-first')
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

describe('how far the due date is', () => {
  /** The clock stands still at noon of a local calendar day; timers stay real. */
  function at(year: number, month: number, day: number) {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(year, month - 1, day, 12))
  }

  it.each([
    ['2031-03-15', 'Vence hoje'],
    ['2031-03-16', 'Vence amanhã'],
    ['2031-03-19', 'Vence em 4 dias'],
    ['2031-03-14', 'Venceu há 1 dia'],
    ['2031-02-19', 'Venceu há 24 dias'],
  ])('says it in words beside the calendar date (%s)', async (dueDate, words) => {
    at(2031, 3, 15)
    const status: InvoiceStatus = dueDate < '2031-03-15' ? 'OVERDUE' : 'CLOSED'
    renderList([due(1, 'Um', status, dueDate)])

    await screen.findByRole('link', { name: 'Um' })
    expect(within(box('Um')).getByText(words)).toBeInTheDocument()
    const [year, month, day] = dueDate.split('-')
    expect(box('Um').textContent).toContain(`em ${day}/${month}/${year}`)
  })

  it('counts across a month end, on both sides', async () => {
    at(2031, 3, 31)
    const first = renderList([due(1, 'Um', 'CLOSED', '2031-04-01')])
    await screen.findByRole('link', { name: 'Um' })
    expect(within(box('Um')).getByText('Vence amanhã')).toBeInTheDocument()
    first.unmount()

    at(2031, 4, 1)
    renderList([due(1, 'Um', 'OVERDUE', '2031-03-31')])
    await screen.findByRole('link', { name: 'Um' })
    expect(within(box('Um')).getByText('Venceu há 1 dia')).toBeInTheDocument()
  })
})

describe('the arrangement', () => {
  it('keeps a short queue beside the lead', async () => {
    renderList([due(1, 'Atrasado', 'OVERDUE', '2031-02-10'), ...queued(5)])

    await screen.findByRole('link', { name: 'Atrasado' })
    expect(layout()).toHaveAttribute('data-split')
    expect(queuePart()).not.toHaveAttribute('data-columns')
  })

  it('puts a long queue under the lead in two columns, still read in due order', async () => {
    renderList([due(1, 'Atrasado', 'OVERDUE', '2031-02-10'), ...queued(8)])

    await screen.findByRole('link', { name: 'Atrasado' })
    expect(layout()).not.toHaveAttribute('data-split')
    expect(queuePart()).toHaveAttribute('data-columns', '2')
    expect(namesUnder('Na fila')).toEqual(queued(8).map((each) => each.name))
  })

  it('puts the queue under three or more invoices of the lead', async () => {
    renderList([
      due(1, 'A', 'OVERDUE', '2031-02-01'),
      due(2, 'B', 'OVERDUE', '2031-02-02'),
      due(3, 'C', 'OVERDUE', '2031-02-03'),
      ...queued(2),
    ])

    await screen.findByRole('link', { name: 'A' })
    expect(layout()).not.toHaveAttribute('data-split')
    expect(queuePart()).toHaveAttribute('data-columns', '2')
  })

  it('keeps the shared column for a lone invoice only', async () => {
    const lone = renderList([due(1, 'Um', 'OPEN', '2031-03-02')])
    await screen.findByRole('link', { name: 'Um' })
    expect(region()).toHaveAttribute('data-narrow')
    lone.unmount()

    renderList([due(1, 'Um', 'OPEN', '2031-03-02'), ...queued(1)])
    await screen.findByRole('link', { name: 'Um' })
    expect(region()).not.toHaveAttribute('data-narrow')
  })

  it('has the two titles of the page while loading', () => {
    renderPage(() => new Promise<Response>(() => {}))

    const loading = screen.getByRole('status')
    expect(loading).toHaveTextContent('Carregando…')
    expect(loading.querySelectorAll('.cl-loading-title')).toHaveLength(2)
  })
})

describe('the gap between the status of an invoice and its button', () => {
  const sheet = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), 'cards-list.css'),
    'utf8',
  ).replace(/\/\*[\s\S]*?\*\//g, '')

  /** The row gaps the sheet gives an element, in the order of its rules. */
  const rowGapsOf = (element: Element) =>
    [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, selector, body]) => body.includes('row-gap:') && element.matches(selector.trim()))
      .map(([, , body]) => /row-gap:\s*([^;]+);/.exec(body)![1])

  it('is never taken away in the rows of the queue or of a lead of several', async () => {
    // Three in the lead: too many to sit beside the queue, so both use the rail.
    renderList([
      due(1, 'Atrasada', 'OVERDUE', '2031-02-10'),
      due(2, 'Outra atrasada', 'OVERDUE', '2031-02-12'),
      due(4, 'Mais uma atrasada', 'OVERDUE', '2031-02-14'),
      due(3, 'Depois', 'OPEN', '2031-04-20'),
    ])

    await screen.findByRole('link', { name: 'Depois' })
    for (const name of ['Atrasada', 'Depois']) {
      expect(rowGapsOf(box(name).querySelector('.cl-pay')!)).toEqual(['var(--space-sm)'])
    }
  })
})

describe('when nothing on the open cards is to be paid', () => {
  const closed = (id: number, name: string) => card(id, name, { archived: true })
  const closedOwing = (id: number, name: string) => ({
    ...due(id, name, 'OVERDUE', '2031-02-10'),
    archived: true,
  })

  it('says so when every card is closed and none has an invoice due', async () => {
    renderList([closed(1, 'Antigo'), closed(2, 'Velho')])

    expect(
      await screen.findByRole('heading', { level: 2, name: 'Nenhuma fatura em aberto' }),
    ).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Encerrados (2)' }))
    expect(screen.getAllByText('Nenhuma fatura em aberto')).toHaveLength(1)
  })

  it('never says so while a closed card has one, with every card closed', async () => {
    renderList([closedOwing(1, 'Antigo'), closed(2, 'Velho')])

    await screen.findByRole('button', { name: 'Encerrados (2)' })
    expect(screen.queryByText('Nenhuma fatura em aberto')).toBeNull()
    expect(screen.getByText(/Há fatura em aberto em cartão encerrado/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Encerrados (2)' }))
    expect(openLink('Antigo')).toHaveAttribute('href', '/credit-cards/1/invoices/101')
  })

  it('never says so for the whole page while a closed card has one, beside open cards', async () => {
    renderList([card(1, 'Atual'), closedOwing(2, 'Antigo')])

    await screen.findByRole('link', { name: 'Atual' })
    expect(screen.queryByRole('heading', { name: 'Nenhuma fatura em aberto' })).toBeNull()
    expect(namesUnder('Cartões ativos sem fatura em aberto')).toEqual(['Atual'])
    expect(screen.getByText(/Há fatura em aberto em cartão encerrado/)).toBeInTheDocument()
  })
})
