import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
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
 * "Mais ações" menu and its keyboard, the invoices grouped by the status the API
 * sent (with the future ones behind a disclosure that does not flip on a
 * refetch), and the list's overdue line, closed mark and counts-only summary.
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

/* ---------- invoice grouping ---------- */

describe('card page invoices', () => {
  it('leads with the open invoice and groups the rest by the status the API sent', async () => {
    renderDetail(
      () => cardOf(),
      () => [
        invoiceOf(2, '2031-02', 'OVERDUE'),
        invoiceOf(3, '2031-01', 'OVERDUE'),
        invoiceOf(4, '2030-12', 'PAID'),
        invoiceOf(5, '2030-11', 'CLOSED'),
        invoiceOf(1, '2031-03', 'OPEN'),
        invoiceOf(6, '2031-04', 'UPCOMING'),
        invoiceOf(7, '2031-05', 'UPCOMING'),
      ],
    )

    // The open invoice is the featured one: its month is the title and it says why.
    const featured = await screen.findByRole('article', { name: 'março de 2031' })
    expect(within(featured).getByText('Fatura atual')).toBeInTheDocument()
    expect(within(featured).getByText('Aberta')).toBeInTheDocument()
    expect(within(featured).getByRole('link', { name: 'março de 2031' })).toHaveAttribute(
      'href',
      '/credit-cards/1/invoices/1',
    )

    // Overdue ones sit under their own heading, with a count, and only there.
    expect(screen.getByRole('heading', { name: 'Vencidas (2)' })).toBeInTheDocument()
    const overdue = within(screen.getByRole('region', { name: 'Faturas vencidas do cartão' }))
    expect(overdue.getByRole('link', { name: 'fevereiro de 2031' })).toBeInTheDocument()
    expect(overdue.getByRole('link', { name: 'janeiro de 2031' })).toBeInTheDocument()
    expect(overdue.queryByRole('link', { name: 'dezembro de 2030' })).toBeNull()

    // Paid and any other closed invoice are the history.
    expect(screen.getByRole('heading', { name: 'Histórico' })).toBeInTheDocument()
    const history = within(screen.getByRole('region', { name: 'Faturas do cartão' }))
    expect(history.getByRole('link', { name: 'dezembro de 2030' })).toBeInTheDocument()
    expect(history.getByText('Paga')).toBeInTheDocument()
    expect(history.getByRole('link', { name: 'novembro de 2030' })).toBeInTheDocument()
    expect(history.getByText('Fechada')).toBeInTheDocument()
    expect(history.queryByRole('link', { name: 'fevereiro de 2031' })).toBeNull()
  })

  it('keeps future invoices behind a disclosure that toggles aria-expanded', async () => {
    renderDetail(
      () => cardOf(),
      () => [
        invoiceOf(1, '2031-03', 'OPEN'),
        invoiceOf(6, '2031-04', 'UPCOMING'),
        invoiceOf(7, '2031-05', 'UPCOMING'),
      ],
    )

    const toggle = await screen.findByRole('button', { name: 'Faturas futuras (2)' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('link', { name: 'abril de 2031' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Faturas futuras do cartão' })).toBeNull()

    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const future = within(screen.getByRole('region', { name: 'Faturas futuras do cartão' }))
    expect(future.getByRole('link', { name: 'abril de 2031' })).toBeInTheDocument()
    expect(future.getByRole('link', { name: 'maio de 2031' })).toBeInTheDocument()

    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('link', { name: 'abril de 2031' })).toBeNull()
  })

  it('shows no sum of overdue amounts: each overdue row carries its own', async () => {
    renderDetail(
      () => cardOf(),
      () => [
        invoiceOf(2, '2031-02', 'OVERDUE', { outstandingAmount: 111 }),
        invoiceOf(3, '2031-01', 'OVERDUE', { outstandingAmount: 222 }),
      ],
    )

    const overdue = within(await screen.findByRole('region', { name: 'Faturas vencidas do cartão' }))
    expect(overdue.getByText(amount(/R\$\s111,00/))).toBeInTheDocument()
    expect(overdue.getByText(amount(/R\$\s222,00/))).toBeInTheDocument()
    expect(screen.queryByText(amount(/R\$\s333,00/))).toBeNull()
  })

  describe('the future-invoices disclosure across refetches', () => {
    it('stays open when a paid invoice arrives after it opened on future ones only', async () => {
      let invoices = [invoiceOf(20, '2031-04', 'UPCOMING')]
      const { client } = renderDetail(
        () => cardOf(),
        () => invoices,
      )

      const link = await screen.findByRole('link', { name: 'abril de 2031' })
      const toggle = screen.getByRole('button', { name: 'Faturas futuras (1)' })
      expect(toggle).toHaveAttribute('aria-expanded', 'true')

      // A payment lands: the list now has a paid invoice (a history) too.
      invoices = [invoiceOf(19, '2031-03', 'PAID'), invoiceOf(20, '2031-04', 'UPCOMING')]
      await client.invalidateQueries()
      await screen.findByRole('link', { name: 'março de 2031' })

      expect(screen.getByRole('button', { name: 'Faturas futuras (1)' })).toHaveAttribute(
        'aria-expanded',
        'true',
      )
      const after = screen.getByRole('link', { name: 'abril de 2031' })
      expect(after).toBe(link)
      expect(link.isConnected).toBe(true)
    })

    it('stays closed when the list refetches, until the reader opens it', async () => {
      let invoices = [invoiceOf(2, '2031-02', 'OVERDUE'), invoiceOf(20, '2031-04', 'UPCOMING')]
      const { client } = renderDetail(
        () => cardOf(),
        () => invoices,
      )

      const toggle = await screen.findByRole('button', { name: 'Faturas futuras (1)' })
      expect(toggle).toHaveAttribute('aria-expanded', 'false')

      invoices = [
        invoiceOf(2, '2031-02', 'OVERDUE'),
        invoiceOf(19, '2031-03', 'PAID'),
        invoiceOf(20, '2031-04', 'UPCOMING'),
        invoiceOf(21, '2031-05', 'UPCOMING'),
      ]
      await client.invalidateQueries()
      await screen.findByRole('link', { name: 'março de 2031' })

      const refreshed = screen.getByRole('button', { name: 'Faturas futuras (2)' })
      expect(refreshed).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByRole('link', { name: 'abril de 2031' })).toBeNull()

      await userEvent.click(refreshed)
      expect(refreshed).toHaveAttribute('aria-expanded', 'true')
      expect(screen.getByRole('link', { name: 'abril de 2031' })).toBeInTheDocument()
    })

    it('keeps what the reader chose when the list refetches', async () => {
      let invoices = [invoiceOf(20, '2031-04', 'UPCOMING')]
      const { client } = renderDetail(
        () => cardOf(),
        () => invoices,
      )

      const toggle = await screen.findByRole('button', { name: 'Faturas futuras (1)' })
      await userEvent.click(toggle)
      expect(toggle).toHaveAttribute('aria-expanded', 'false')

      invoices = [invoiceOf(19, '2031-03', 'PAID'), invoiceOf(20, '2031-04', 'UPCOMING')]
      await client.invalidateQueries()
      await screen.findByRole('link', { name: 'março de 2031' })

      expect(screen.getByRole('button', { name: 'Faturas futuras (1)' })).toHaveAttribute(
        'aria-expanded',
        'false',
      )
    })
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

  it('reads an overdue invoice as "Venceu em", not as a "Vencida" chip beside "Próximo vencimento"', async () => {
    renderList([calmCard, overdueCard, closedCard])

    const overdue = await screen.findByRole('link', { name: /Cartão Atrasado/ })
    expect(overdue.textContent).toMatch(/Venceu em 10\/11\/2026 · R\$\s500,00/)
    expect(overdue.textContent).not.toContain('Próximo vencimento')
    expect(within(overdue).queryByText('Vencida')).toBeNull()

    // Not overdue: it keeps "Próximo vencimento" and its status chip.
    const calm = screen.getByRole('link', { name: /Cartão Tranquilo/ })
    expect(calm.textContent).toMatch(/Próximo vencimento .* · R\$\s200,00/)
    expect(calm.textContent).not.toContain('Venceu em')
    expect(within(calm).getByText('Fechada')).toBeInTheDocument()
  })

  it('puts the overdue card first and the closed one last, and marks the closed one', async () => {
    renderList([closedCard, calmCard, overdueCard])

    await screen.findByRole('link', { name: /Cartão Atrasado/ })
    const order = screen
      .getAllByRole('link')
      .map((link) => /Cartão (Atrasado|Tranquilo|Antigo)/.exec(link.textContent ?? '')?.[1])
    expect(order).toEqual(['Atrasado', 'Tranquilo', 'Antigo'])

    const closed = screen.getByRole('link', { name: /Cartão Antigo/ })
    expect(within(closed).getByText('Encerrado')).toBeInTheDocument()
    expect(
      within(screen.getByRole('link', { name: /Cartão Tranquilo/ })).queryByText('Encerrado'),
    ).toBeNull()
  })

  it('summarises with counts only: cards, closed and cards with an overdue invoice', async () => {
    renderList([calmCard, overdueCard, closedCard])

    const summary = await screen.findByRole('region', { name: 'Resumo dos cartões' })
    expect(summary.textContent).toMatch(/Cartões\s*3\s*·\s*1 encerrado/)
    expect(summary.textContent).toMatch(/Faturas vencidas\s*1 cartão/)
    // No money total of any kind, and no limit line.
    expect(summary.textContent).not.toMatch(/R\$|US\$|JP¥/)
    expect(within(summary).queryByText(/Limite/)).toBeNull()
  })

  it('says "Nenhuma" when no card owes an overdue invoice', async () => {
    renderList([calmCard])

    const summary = await screen.findByRole('region', { name: 'Resumo dos cartões' })
    expect(summary.textContent).toMatch(/Faturas vencidas\s*Nenhuma/)
    expect(summary.textContent).toMatch(/Cartões\s*1(?!\s*·)/)
  })
})
