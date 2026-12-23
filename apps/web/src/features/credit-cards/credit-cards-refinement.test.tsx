import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { amount } from '../../test/money'
import CreditCardDetailPage from './CreditCardDetailPage'
import CreditCardsPage from './CreditCardsPage'
import type { CreditCard, InvoiceStatus, InvoiceSummary } from './types'

/**
 * The refined card list and card page, held to what a person perceives: the
 * "Mais ações" menu and its keyboard, the strip of invoice months (which does
 * not move under the reader on a refetch), and the list's order by due date and
 * folded closed cards.
 */

/* ---------- fixtures ---------- */

function invoiceOf(
  id: number,
  month: string,
  status: InvoiceStatus,
  overrides: Partial<InvoiceSummary> = {},
): InvoiceSummary {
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
    amountPaid: status === 'PAID' ? 300 : 0,
    outstandingAmount: status === 'PAID' ? 0 : 300,
    installmentCount: 1,
    ...overrides,
  }
}

function cardOf(overrides: Partial<CreditCard> = {}): CreditCard {
  return {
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
      invoiceId: null,
      referenceMonth: '2031-03',
      closingDate: '2031-03-10',
      dueDate: '2031-03-17',
    },
    nextDueInvoice: null,
    ...overrides,
  }
}

const EMPTY_PURCHASES = { content: [], page: 0, size: 10, totalElements: 0, totalPages: 0 }

/** Answers each GET from a getter, so a test can change what the API returns. */
function stubApi(routes: Record<string, () => unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).split('?')[0].replace(/^.*\/api/, '')
      const body = routes[path]
      return body
        ? new Response(JSON.stringify(body()), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        : new Response(JSON.stringify({ title: `sem rota ${path}` }), {
            status: 404,
            headers: { 'Content-Type': 'application/problem+json' },
          })
    }),
  )
}

function renderAt(ui: ReactNode, path: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
  return { client, ...view }
}

function renderDetail(card: () => CreditCard, invoices: () => InvoiceSummary[]) {
  stubApi({
    '/credit-cards/1': card,
    '/credit-cards/1/invoices': invoices,
    '/credit-cards/1/purchases': () => EMPTY_PURCHASES,
  })
  return renderAt(
    <Routes>
      <Route path="/credit-cards/:cardId" element={<CreditCardDetailPage />} />
    </Routes>,
    '/credit-cards/1',
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/* ---------- forecast refresh ---------- */

describe('card writes and the cached forecast', () => {
  const FORECAST = ['forecast', 30, null]
  const PURCHASE = {
    id: 9,
    description: 'Assinatura sintética',
    purchaseDate: '2031-03-02',
    category: { id: 1, name: 'Lazer', type: 'EXPENSE' },
    installmentCount: 1,
    totalAmount: 40,
    status: 'ACTIVE',
  }

  function renderWithForecast() {
    stubApi({
      '/auth/csrf': () => ({}),
      '/credit-cards/1': () => cardOf(),
      '/credit-cards/1/invoices': () => [],
      '/credit-cards/1/purchases': () => ({
        ...EMPTY_PURCHASES,
        content: [PURCHASE],
        totalElements: 1,
        totalPages: 1,
      }),
      '/credit-cards/1/purchases/9/cancel': () => ({ ...PURCHASE, status: 'CANCELLED' }),
    })
    const { client } = renderAt(
      <Routes>
        <Route path="/credit-cards/:cardId" element={<CreditCardDetailPage />} />
        <Route path="/credit-cards" element={<p>Lista de cartões</p>} />
      </Routes>,
      '/credit-cards/1',
    )
    client.setQueryData(FORECAST, {})
    return client
  }

  it('invalidates it when a linked purchase is cancelled', async () => {
    const client = renderWithForecast()

    await userEvent.click(
      await screen.findByRole('button', { name: 'Cancelar Assinatura sintética' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Cancelar compra' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar compra' }))

    await waitFor(() => expect(client.getQueryState(FORECAST)?.isInvalidated).toBe(true))
  })

  it('invalidates it when the card is deleted', async () => {
    const client = renderWithForecast()

    await userEvent.click(await screen.findByRole('button', { name: 'Mais ações' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Excluir cartão' }))
    const dialog = await screen.findByRole('dialog', { name: 'Excluir cartão' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))

    await waitFor(() => expect(client.getQueryState(FORECAST)?.isInvalidated).toBe(true))
  })
})

/* ---------- "Mais ações" menu ---------- */

describe('card page actions menu', () => {
  async function renderPage() {
    renderDetail(
      () => cardOf(),
      () => [],
    )
    return screen.findByRole('button', { name: 'Mais ações' })
  }

  it('holds Editar, Arquivar and Excluir cartão, opens on click and moves focus in', async () => {
    const trigger = await renderPage()
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu')).toBeNull()

    await userEvent.click(trigger)

    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const menu = screen.getByRole('menu', { name: 'Ações do cartão' })
    const names = within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent)
    expect(names).toEqual(['Editar', 'Arquivar', 'Excluir cartão'])
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Editar' })).toHaveFocus())
  })

  it('moves focus with ArrowDown, ArrowUp, Home and End, wrapping at the ends', async () => {
    const trigger = await renderPage()
    await userEvent.click(trigger)
    const edit = screen.getByRole('menuitem', { name: 'Editar' })
    const archive = screen.getByRole('menuitem', { name: 'Arquivar' })
    const remove = screen.getByRole('menuitem', { name: 'Excluir cartão' })
    await waitFor(() => expect(edit).toHaveFocus())

    await userEvent.keyboard('{ArrowDown}')
    expect(archive).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    expect(remove).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    expect(edit).toHaveFocus()
    await userEvent.keyboard('{ArrowUp}')
    expect(remove).toHaveFocus()
    await userEvent.keyboard('{Home}')
    expect(edit).toHaveFocus()
    await userEvent.keyboard('{End}')
    expect(remove).toHaveFocus()
  })

  it('closes on Escape and gives focus back to the "Mais ações" button', async () => {
    const trigger = await renderPage()
    await userEvent.click(trigger)
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Editar' })).toHaveFocus())

    await userEvent.keyboard('{Escape}')

    expect(screen.queryByRole('menu')).toBeNull()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveFocus()
  })

  it('closes on a click outside the menu', async () => {
    const trigger = await renderPage()
    await userEvent.click(trigger)
    expect(screen.getByRole('menu')).toBeInTheDocument()

    await userEvent.click(document.body)

    expect(screen.queryByRole('menu')).toBeNull()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('opens the archive confirmation from the menu item', async () => {
    const trigger = await renderPage()
    await userEvent.click(trigger)
    await userEvent.click(screen.getByRole('menuitem', { name: 'Arquivar' }))

    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Arquivar cartão' })).toBeInTheDocument()
  })
})

/* ---------- invoice strip ---------- */

/** The month's whole cell: the link and the facts beside it. */
const month = (name: string) => screen.getByRole('link', { name }).closest('li')!

const stripLinks = () =>
  within(screen.getByRole('region', { name: 'Faturas do cartão' }))
    .getAllByRole('link')
    .map((link) => link.textContent)

/**
 * jsdom has no layout: gives the strip a 0–500 window and each month a 100px
 * slot by its position, less whatever the strip has scrolled.
 */
function layOutStrip() {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.classList.contains('cc-months')) return new DOMRect(0, 0, 500, 100)
    if (this.classList.contains('cc-month')) {
      const index = Array.from(this.parentElement!.children).indexOf(this)
      const scrolled = this.closest('.cc-months')!.scrollLeft
      return new DOMRect(index * 100 - scrolled, 0, 100, 100)
    }
    return new DOMRect()
  })
  // jsdom keeps scrollLeft at 0; the strip writes it, so it has to remember.
  const scrolled = new WeakMap<Element, number>()
  Object.defineProperty(HTMLElement.prototype, 'scrollLeft', {
    configurable: true,
    get(this: HTMLElement) {
      return scrolled.get(this) ?? 0
    },
    set(this: HTMLElement, value: number) {
      scrolled.set(this, Math.max(0, value))
    },
  })
}

/** Paid months from 2029 on, each with its own id and month. */
const paidMonths = (count: number, from = 100) =>
  Array.from({ length: count }, (_, index) =>
    invoiceOf(
      from + index,
      `${2029 + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`,
      'PAID',
    ),
  )

describe('card page invoices', () => {
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollLeft')
  })

  it('lines every invoice up oldest to newest, in words, and marks the open one', async () => {
    renderDetail(
      () => cardOf(),
      () => [
        invoiceOf(6, '2031-04', 'UPCOMING'),
        invoiceOf(1, '2031-03', 'OPEN'),
        invoiceOf(2, '2031-02', 'OVERDUE'),
        invoiceOf(3, '2031-01', 'PARTIALLY_PAID'),
        invoiceOf(4, '2030-12', 'PAID'),
        invoiceOf(5, '2030-11', 'CLOSED'),
      ],
    )

    await screen.findByRole('heading', { name: 'Faturas' })
    await screen.findByRole('link', { name: 'março de 2031' })
    expect(stripLinks()).toEqual([
      'novembro de 2030',
      'dezembro de 2030',
      'janeiro de 2031',
      'fevereiro de 2031',
      'março de 2031',
      'abril de 2031',
    ])
    for (const [name, status] of [
      ['novembro de 2030', 'Fechada'],
      ['dezembro de 2030', 'Paga'],
      ['janeiro de 2031', 'Parcialmente paga'],
      ['fevereiro de 2031', 'Vencida'],
      ['março de 2031', 'Aberta'],
      ['abril de 2031', 'Futura'],
    ]) {
      expect(within(month(name)).getByText(status)).toBeInTheDocument()
    }

    const current = screen.getByRole('link', { name: 'março de 2031' })
    expect(current).toHaveAttribute('href', '/credit-cards/1/invoices/1')
    expect(current).toHaveAttribute('aria-current', 'true')
    expect(current).toHaveAccessibleDescription(/Fatura atual/)
    expect(month('março de 2031').textContent).toContain('Fechamento 10/03/2031')
    expect(month('março de 2031').textContent).toMatch(/Total da fatura\s*R\$\s300,00/)
    expect(screen.getByText(/Compras feitas hoje entram na fatura de março de 2031/)).toBeInTheDocument()
    // Only the marked month carries them.
    expect(month('abril de 2031').textContent).not.toContain('Fechamento')
    // A paid month shows its total; the others what is still open.
    expect(month('dezembro de 2030').textContent).toMatch(/Total R\$\s300,00/)
    expect(month('abril de 2031').textContent).toMatch(/Em aberto R\$\s300,00/)
  })

  it('marks the next one to pay when no invoice is open', async () => {
    renderDetail(
      () => cardOf({ nextDueInvoice: invoiceOf(2, '2031-02', 'CLOSED') }),
      () => [
        invoiceOf(3, '2031-01', 'PAID'),
        invoiceOf(2, '2031-02', 'CLOSED'),
        invoiceOf(6, '2031-03', 'UPCOMING'),
      ],
    )

    const next = await screen.findByRole('link', { name: 'fevereiro de 2031' })
    expect(next).toHaveAttribute('aria-current', 'true')
    expect(next).toHaveAccessibleDescription(/Próxima a pagar/)
  })

  it('holds a single invoice and offers no way to an overdue one', async () => {
    renderDetail(
      () => cardOf(),
      () => [invoiceOf(1, '2031-03', 'OPEN')],
    )

    await screen.findByRole('link', { name: 'março de 2031' })
    expect(stripLinks()).toEqual(['março de 2031'])
    expect(screen.queryByRole('button', { name: /^Vencidas/ })).toBeNull()
  })

  it('opens on the marked month and takes "Vencidas (n)" to an overdue one out of view', async () => {
    layOutStrip()
    const scrollWindow = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    renderDetail(
      () => cardOf(),
      () => [
        invoiceOf(1, '2028-11', 'OVERDUE'),
        invoiceOf(2, '2028-12', 'OVERDUE'),
        ...paidMonths(21),
        invoiceOf(3, '2031-03', 'OPEN'),
      ],
    )

    const overdue = await screen.findByRole('button', { name: 'Vencidas (2)' })
    const strip = screen.getByRole('region', { name: 'Faturas do cartão' })
    expect(overdue).toHaveAttribute('data-offline-allowed', 'true')
    expect(stripLinks()).toHaveLength(24)
    // Centred on the last of 24: 2300 - (500 - 100) / 2.
    expect(strip.scrollLeft).toBe(2100)

    await userEvent.click(overdue)

    expect(screen.getByRole('link', { name: 'novembro de 2028' })).toHaveFocus()
    expect(strip.scrollLeft).toBe(0)
    expect(scrollWindow).not.toHaveBeenCalled()
    // Both overdue months are whole in view now.
    expect(screen.queryByRole('button', { name: /^Vencidas/ })).toBeNull()
  })

  it('walks "Vencidas (n)" through every hidden overdue month in time order, then starts again', async () => {
    layOutStrip()
    const months = paidMonths(24)
    months[0] = invoiceOf(1, '2029-01', 'OVERDUE')
    months[6] = invoiceOf(2, '2029-07', 'OVERDUE')
    months[11] = invoiceOf(3, '2029-12', 'OVERDUE')
    // The strip opens on the open month, far from all three.
    months[23] = invoiceOf(4, '2030-12', 'OPEN')
    renderDetail(
      () => cardOf(),
      () => months,
    )

    await screen.findByRole('button', { name: 'Vencidas (3)' })
    for (const name of ['janeiro de 2029', 'julho de 2029', 'dezembro de 2029', 'janeiro de 2029']) {
      await userEvent.click(screen.getByRole('button', { name: 'Vencidas (3)' }))
      expect(screen.getByRole('link', { name })).toHaveFocus()
    }
  })

  it('returns to the only hidden overdue month every time', async () => {
    layOutStrip()
    const months = paidMonths(12)
    months[0] = invoiceOf(1, '2029-01', 'OVERDUE')
    renderDetail(
      () => cardOf(),
      () => months,
    )

    const link = await screen.findByRole('link', { name: 'janeiro de 2029' })
    const strip = screen.getByRole('region', { name: 'Faturas do cartão' })
    for (let visit = 0; visit < 2; visit += 1) {
      strip.scrollLeft = 700
      fireEvent.scroll(strip)
      await userEvent.click(screen.getByRole('button', { name: 'Vencidas (1)' }))
      expect(link).toHaveFocus()
      expect(strip.scrollLeft).toBe(0)
      expect(screen.queryByRole('button', { name: /^Vencidas/ })).toBeNull()
    }
  })

  it('shows no sum of overdue amounts: each overdue month carries its own', async () => {
    renderDetail(
      () => cardOf(),
      () => [
        invoiceOf(2, '2031-02', 'OVERDUE', { outstandingAmount: 111 }),
        invoiceOf(3, '2031-01', 'OVERDUE', { outstandingAmount: 222 }),
      ],
    )

    await screen.findByRole('link', { name: 'fevereiro de 2031' })
    expect(within(month('fevereiro de 2031')).getByText(amount(/R\$\s111,00/))).toBeInTheDocument()
    expect(within(month('janeiro de 2031')).getByText(amount(/R\$\s222,00/))).toBeInTheDocument()
    expect(screen.queryByText(amount(/R\$\s333,00/))).toBeNull()
  })

  it('keeps the months under the reader when the list refetches', async () => {
    layOutStrip()
    let invoices = [...paidMonths(12), invoiceOf(3, '2031-03', 'OPEN')]
    const { client } = renderDetail(
      () => cardOf(),
      () => invoices,
    )

    const link = await screen.findByRole('link', { name: 'março de 2031' })
    const strip = screen.getByRole('region', { name: 'Faturas do cartão' })
    strip.scrollLeft = 300

    invoices = [...invoices, invoiceOf(20, '2031-04', 'UPCOMING')]
    await client.invalidateQueries()
    await screen.findByRole('link', { name: 'abril de 2031' })

    expect(strip.scrollLeft).toBe(300)
    expect(screen.getByRole('link', { name: 'março de 2031' })).toBe(link)
  })
})

/* ---------- cards list ---------- */

describe('cards list', () => {
  const overdueCard = cardOf({
    id: 1,
    name: 'Cartão Atrasado',
    nextDueInvoice: invoiceOf(11, '2026-10', 'OVERDUE', {
      dueDate: '2026-11-10',
      outstandingAmount: 500,
    }),
  })
  const calmCard = cardOf({
    id: 2,
    name: 'Cartão Tranquilo',
    nextDueInvoice: invoiceOf(12, '2031-03', 'CLOSED', { cardId: 2, outstandingAmount: 200 }),
  })
  const closedCard = cardOf({ id: 3, name: 'Cartão Antigo', archived: true, nextDueInvoice: null })

  function renderList(cards: CreditCard[]) {
    stubApi({ '/credit-cards': () => cards })
    return renderAt(<CreditCardsPage />, '/')
  }

  const row = (name: string) => screen.getByRole('link', { name }).closest('li')!

  it('says what is due, when and in which state, and links to that invoice', async () => {
    renderList([calmCard, overdueCard])

    await screen.findByRole('link', { name: 'Cartão Atrasado' })
    const overdue = row('Cartão Atrasado')
    expect(overdue.textContent).toContain('Venceu em 10/11/2026')
    expect(overdue.textContent).toMatch(/R\$\s500,00/)
    expect(within(overdue).getByText('Vencida')).toBeInTheDocument()
    expect(within(overdue).getByRole('link', { name: 'Ver fatura' })).toHaveAttribute(
      'href',
      '/credit-cards/1/invoices/11',
    )
    expect(within(overdue).getByRole('link', { name: 'Ver fatura' })).toHaveAccessibleDescription(
      'Cartão Atrasado',
    )

    const calm = row('Cartão Tranquilo')
    expect(calm.textContent).toContain('Vence em 17/03/2031')
    expect(calm.textContent).not.toContain('Venceu em')
    expect(within(calm).getByText('Fechada')).toBeInTheDocument()
    expect(calm.textContent).toContain('Fatura atual: fecha 10/03/2031 · vence 17/03/2031')
    expect(calm.textContent).toContain('25% usado')
    expect(calm.textContent).toMatch(/Limite livre\s*R\$\s3\.750,00/)
  })

  it('orders overdue, then nearest due date, then no open invoice, and folds closed ones', async () => {
    const due = (id: number, name: string, dueDate: string) =>
      cardOf({
        id,
        name,
        nextDueInvoice: invoiceOf(10 + id, '2031-03', 'CLOSED', { cardId: id, dueDate }),
      })
    renderList([
      cardOf({ id: 8, name: 'Cartão Parado' }),
      closedCard,
      due(5, 'Cartão Longe', '2031-04-20'),
      due(6, 'Cartão Perto', '2031-03-02'),
      overdueCard,
    ])

    await screen.findByRole('link', { name: 'Cartão Atrasado' })
    const names = () =>
      screen
        .getAllByRole('link')
        .map((link) => link.textContent)
        .filter((text) => text !== 'Ver fatura')
    expect(names()).toEqual(['Cartão Atrasado', 'Cartão Perto', 'Cartão Longe', 'Cartão Parado'])
    expect(row('Cartão Parado').textContent).toContain('Nenhuma fatura em aberto')
    expect(screen.queryByText('Encerrado')).toBeNull()

    const toggle = screen.getByRole('button', { name: 'Encerrados (1)' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    // Looking is not writing: the offline sweep leaves this button alive.
    expect(toggle).toHaveAttribute('data-offline-allowed', 'true')
    await userEvent.click(toggle)

    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(names().at(-1)).toBe('Cartão Antigo')
    expect(within(row('Cartão Antigo')).getByText('Encerrado')).toBeInTheDocument()
    expect(within(row('Cartão Perto')).queryByText('Encerrado')).toBeNull()
  })
})
