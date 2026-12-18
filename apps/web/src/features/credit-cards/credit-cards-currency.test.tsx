import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CurrencyCode } from '../../lib/money'
import { migrateQueryToV3 } from '../../offline/dataMigration'
import { amount } from '../../test/money'
import type { Account } from '../shared/types'
import CardSelect from './CardSelect'
import CardUtilization from './CardUtilization'
import CreditCardDetailPage from './CreditCardDetailPage'
import CreditCardsPage from './CreditCardsPage'
import CreditPurchaseForm from './CreditPurchaseForm'
import InstallmentPreview from './InstallmentPreview'
import InvoiceDetailPage from './InvoiceDetailPage'
import InvoicePaymentForm from './InvoicePaymentForm'
import type {
  CardLimit,
  CreditCard,
  InvoiceDetail,
  InvoiceSummary,
} from './types'

/**
 * A card amount is only meaningful together with the card's own currency.
 *
 * <p>The credit-card screens used to print every figure as reais. A dollar card
 * and a yen card both arrived wearing `R$` — not an ugly symbol, a wrong number.
 * These tests hold every amount of the folder to the currency the API sent, and
 * hold the options the server would refuse to a visible-but-disabled state with
 * the reason written out (FIN3-D6).
 */

/* ---------- fixtures ---------- */

/**
 * Matches a formatted amount whatever whitespace Intl chose (it uses NBSP), as a
 * `Money` element (whole text of the amount) or as plain text.
 */
const usd = (digits: string) => amount(new RegExp(`US\\$\\s${digits}$`))
const jpy = (digits: string) => amount(new RegExp(`JP¥\\s${digits}$`))

function limitOf(currency: CurrencyCode): CardLimit {
  return currency === 'JPY'
    ? {
        currency,
        creditLimit: 500000,
        usedLimit: 125000,
        availableLimit: 375000,
        utilizationPercent: 25,
      }
    : {
        currency,
        creditLimit: 5000,
        usedLimit: 1250.5,
        availableLimit: 3749.5,
        utilizationPercent: 25.01,
      }
}

function invoiceOf(currency: CurrencyCode, overrides: Partial<InvoiceSummary> = {}): InvoiceSummary {
  const jpyAmounts = currency === 'JPY'
  return {
    id: 9,
    cardId: 1,
    currency,
    referenceMonth: '2031-03',
    closingDate: '2031-03-10',
    dueDate: '2031-03-17',
    status: 'CLOSED',
    purchaseTotal: jpyAmounts ? 30000 : 300,
    adjustmentsNet: jpyAmounts ? 1000 : 10,
    invoiceTotal: jpyAmounts ? 31000 : 310,
    amountPaid: jpyAmounts ? 11000 : 110,
    outstandingAmount: jpyAmounts ? 20000 : 200,
    installmentCount: 1,
    ...overrides,
  }
}

function cardOf(currency: CurrencyCode, overrides: Partial<CreditCard> = {}): CreditCard {
  return {
    id: 1,
    name: currency === 'JPY' ? 'Cartão Tóquio' : 'Cartão Viagem',
    issuer: null,
    brand: 'VISA',
    lastFourDigits: '4242',
    currency,
    closingDay: 10,
    dueDay: 17,
    defaultPaymentAccountId: null,
    defaultPaymentAccountName: null,
    archived: false,
    limit: limitOf(currency),
    currentCycle: {
      invoiceId: 9,
      referenceMonth: '2031-03',
      closingDate: '2031-03-10',
      dueDate: '2031-03-17',
    },
    nextDueInvoice: invoiceOf(currency),
    ...overrides,
  }
}

function accountOf(overrides: Partial<Account> & Pick<Account, 'id' | 'name' | 'currency'>): Account {
  return {
    type: 'CHECKING',
    openingBalance: 0,
    currentBalance: 100,
    archived: false,
    displayOrder: 0,
    ...overrides,
  }
}

function detailOf(currency: CurrencyCode): InvoiceDetail {
  const jpyAmounts = currency === 'JPY'
  return {
    invoice: invoiceOf(currency),
    installments: [
      {
        id: 1,
        purchaseId: 5,
        description: 'Hotel',
        merchant: null,
        categoryName: 'Viagem',
        purchaseDate: '2031-03-02',
        sequenceNumber: 1,
        totalInstallments: 3,
        amount: jpyAmounts ? 30000 : 300,
        status: 'ACTIVE',
      },
    ],
    adjustments: [
      {
        id: 2,
        kind: 'FEE',
        description: 'Anuidade',
        categoryName: 'Tarifas',
        amount: jpyAmounts ? 4000 : 40,
        status: 'ACTIVE',
        reversedAt: null,
      },
      {
        id: 3,
        kind: 'CREDIT',
        description: 'Desconto',
        categoryName: null,
        amount: jpyAmounts ? 3000 : 30,
        status: 'ACTIVE',
        reversedAt: null,
      },
    ],
    payments: [
      {
        id: 4,
        accountId: 7,
        accountName: 'Conta Viagem',
        amount: jpyAmounts ? 11000 : 110,
        paidOn: '2031-03-12',
        status: 'COMPLETED',
        notes: null,
        reversedAt: null,
      },
    ],
  }
}

/* ---------- API double and render helpers ---------- */

function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

type ApiRoutes = Record<string, unknown>

/** Answers each GET by its exact path (no query string); anything else is 404. */
function stubApi(routes: ApiRoutes) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).split('?')[0].replace(/^.*\/api/, '')
      if (path in routes) {
        return json(routes[path])
      }
      return new Response(JSON.stringify({ title: `sem rota ${path}` }), {
        status: 404,
        headers: { 'Content-Type': 'application/problem+json' },
      })
    }),
  )
}

function renderWithProviders(ui: ReactNode, initialPath = '/') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/* ---------- presentational pieces ---------- */

describe('CardUtilization', () => {
  it('shows a dollar limit as dollars', () => {
    const { container } = render(<CardUtilization limit={limitOf('USD')} currency="USD" />)
    expect(screen.getByText(usd('1\\.250,50'))).toBeInTheDocument()
    expect(screen.getByText(usd('3\\.749,50'))).toBeInTheDocument()
    expect(container.textContent).not.toContain('R$')
  })

  it('does not give a yen limit centavos', () => {
    const { container } = render(<CardUtilization limit={limitOf('JPY')} currency="JPY" />)
    expect(screen.getByText(jpy('125\\.000'))).toBeInTheDocument()
    expect(screen.getByText(jpy('375\\.000'))).toBeInTheDocument()
    expect(container.textContent).not.toContain('R$')
    expect(container.textContent).not.toContain(',00')
  })
})

describe('InstallmentPreview', () => {
  it('previews a uniform dollar split in dollars', () => {
    const { container } = render(<InstallmentPreview total={1200} count={12} currency="USD" />)
    expect(screen.getByText(/12× de/)).toBeInTheDocument()
    expect(screen.getByText(usd('100,00'))).toBeInTheDocument()
    expect(container.textContent).not.toContain('R$')
  })

  it('lists an uneven dollar split and states the exact sum in dollars', () => {
    const { container } = render(<InstallmentPreview total={100} count={3} currency="USD" />)
    expect(screen.getAllByText(usd('33,33'))).toHaveLength(2)
    expect(screen.getByText(usd('33,34'))).toBeInTheDocument()
    expect(container.textContent).toMatch(/a soma é exatamente US\$\s100,00\./)
    expect(container.textContent).not.toContain('R$')
  })

  it('previews a yen split without ",00"', () => {
    const { container } = render(<InstallmentPreview total={1200} count={12} currency="JPY" />)
    expect(screen.getByText(jpy('100'))).toBeInTheDocument()
    expect(container.textContent).not.toContain('R$')
    expect(container.textContent).not.toContain(',00')
  })
})

describe('CardSelect', () => {
  const cards = [
    cardOf('USD', { id: 1, name: 'Cartão Dólar' }),
    cardOf('BRL', { id: 2, name: 'Cartão Real' }),
    cardOf('JPY', { id: 3, name: 'Cartão Iene' }),
  ]

  it('shows each card with its available limit in its own currency', () => {
    render(<CardSelect cards={cards} value="" onChange={() => undefined} aria-label="Cartão" />)
    const select = screen.getByRole('combobox', { name: 'Cartão' })
    expect(within(select).getByRole('option', { name: /Cartão Dólar/ }).textContent).toMatch(
      /limite disponível US\$\s3\.749,50$/,
    )
    expect(within(select).getByRole('option', { name: /Cartão Real/ }).textContent).toMatch(
      /limite disponível R\$\s3\.749,50$/,
    )
    const yen = within(select).getByRole('option', { name: /Cartão Iene/ })
    expect(yen.textContent).toMatch(/limite disponível JP¥\s375\.000$/)
    expect(yen.textContent).not.toContain(',00')
  })

  it('leaves every card selectable when no currency is required', () => {
    render(<CardSelect cards={cards} value="" onChange={() => undefined} aria-label="Cartão" />)
    for (const option of screen.getAllByRole('option')) {
      expect(option).toBeEnabled()
    }
  })

  it('keeps a card in another currency visible but disabled, with the reason', () => {
    render(
      <CardSelect
        cards={cards}
        value=""
        onChange={() => undefined}
        requiredCurrency="BRL"
        aria-label="Cartão"
      />,
    )
    const dollar = screen.getByRole('option', { name: /Cartão Dólar/ })
    expect(dollar).toBeDisabled()
    expect(dollar.textContent).toContain('cartão em USD; a compra é em BRL')
    const yen = screen.getByRole('option', { name: /Cartão Iene/ })
    expect(yen).toBeDisabled()
    expect(yen.textContent).toContain('cartão em JPY; a compra é em BRL')
    expect(screen.getByRole('option', { name: /Cartão Real/ })).toBeEnabled()
  })

  it('renders a card object with no currency by its name, never as reais', () => {
    // Callers outside this folder (commitments, legacy conversions) still hand
    // over card objects that predate the currency field.
    const legacy = {
      id: 20,
      name: 'Cartão Roxo',
      archived: false,
      limit: { creditLimit: 10000, usedLimit: 0, availableLimit: 10000, utilizationPercent: 0 },
    } as unknown as CreditCard
    render(<CardSelect cards={[legacy]} value="" onChange={() => undefined} aria-label="Cartão" />)
    const option = screen.getByRole('option', { name: 'Cartão Roxo' })
    expect(option.textContent).toBe('Cartão Roxo')
    expect(option).toBeEnabled()
  })

  it('does not crash on a card with no limit object either', () => {
    const bare = { id: 21, name: 'Cartão Cru', archived: false } as unknown as CreditCard
    render(<CardSelect cards={[bare]} value="" onChange={() => undefined} aria-label="Cartão" />)
    expect(screen.getByRole('option', { name: 'Cartão Cru' })).toBeInTheDocument()
  })
})

/* ---------- pages ---------- */

describe('CreditCardsPage', () => {
  it('lists each card with its limit and next due amount in its own currency', async () => {
    stubApi({
      '/credit-cards': [
        cardOf('USD', { id: 1 }),
        cardOf('JPY', {
          id: 2,
          name: 'Cartão Tóquio',
          nextDueInvoice: invoiceOf('JPY', { cardId: 2 }),
        }),
      ],
    })
    const { container } = renderWithProviders(<CreditCardsPage />)

    const dollar = await screen.findByRole('link', { name: /Cartão Viagem/ })
    const yen = screen.getByRole('link', { name: /Cartão Tóquio/ })

    expect(within(dollar).getByText(usd('5\\.000,00'))).toBeInTheDocument()
    expect(dollar.textContent).toMatch(/Próximo vencimento .* · US\$\s200,00/)

    expect(within(yen).getByText(jpy('500\\.000'))).toBeInTheDocument()
    expect(yen.textContent).toMatch(/Próximo vencimento .* · JP¥\s20\.000/)

    expect(container.textContent).not.toContain('R$')
    expect(yen.textContent).not.toContain(',00')
  })
})

describe('CreditCardDetailPage', () => {
  function renderDetail(currency: CurrencyCode) {
    const jpyAmounts = currency === 'JPY'
    stubApi({
      '/credit-cards/1': cardOf(currency),
      '/credit-cards/1/invoices': [invoiceOf(currency)],
      '/credit-cards/1/purchases': {
        content: [
          {
            id: 5,
            cardId: 1,
            description: 'Hotel',
            merchant: null,
            category: { id: 3, name: 'Viagem' },
            purchaseDate: '2031-03-02',
            totalAmount: jpyAmounts ? 90000 : 900,
            installmentCount: 3,
            status: 'ACTIVE',
            wishlistItemId: null,
            notes: null,
            installments: [],
          },
        ],
        page: 0,
        size: 10,
        totalElements: 1,
        totalPages: 1,
      },
    })
    return renderWithProviders(
      <Routes>
        <Route path="/credit-cards/:cardId" element={<CreditCardDetailPage />} />
      </Routes>,
      '/credit-cards/1',
    )
  }

  it('shows limit, invoices and purchases of a dollar card in dollars', async () => {
    const { container } = renderDetail('USD')
    const invoices = within(await screen.findByRole('region', { name: 'Faturas' }))
    expect(invoices.getByText(usd('310,00'))).toBeInTheDocument()
    expect(invoices.getByText(usd('200,00'))).toBeInTheDocument()

    const purchases = within(await screen.findByRole('region', { name: 'Compras' }))
    expect(await purchases.findByText(usd('900,00'))).toBeInTheDocument()

    expect(screen.getByText(usd('3\\.749,50'))).toBeInTheDocument()
    expect(container.textContent).not.toContain('R$')
  })

  it('shows a yen card without invented centavos', async () => {
    const { container } = renderDetail('JPY')
    const invoices = within(await screen.findByRole('region', { name: 'Faturas' }))
    expect(invoices.getByText(jpy('31\\.000'))).toBeInTheDocument()
    expect(invoices.getByText(jpy('20\\.000'))).toBeInTheDocument()

    const purchases = within(await screen.findByRole('region', { name: 'Compras' }))
    expect(await purchases.findByText(jpy('90\\.000'))).toBeInTheDocument()

    expect(container.textContent).not.toContain('R$')
    expect(container.textContent).not.toContain(',00')
  })
})

describe('InvoiceDetailPage', () => {
  function renderInvoice(currency: CurrencyCode) {
    stubApi({
      '/credit-cards/1': cardOf(currency),
      '/credit-cards/1/invoices/9': detailOf(currency),
    })
    return renderWithProviders(
      <Routes>
        <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
      </Routes>,
      '/credit-cards/1/invoices/9',
    )
  }

  it('shows the summary and every line of a dollar invoice in dollars', async () => {
    const { container } = renderInvoice('USD')
    const summary = within(await screen.findByRole('region', { name: 'Resumo da fatura' }))
    expect(summary.getByText(usd('300,00'))).toBeInTheDocument()
    expect(summary.getByText(usd('310,00'))).toBeInTheDocument()
    expect(summary.getByText(usd('200,00'))).toBeInTheDocument()

    const lines = within(screen.getByRole('region', { name: 'Lançamentos' }))
    // installment line
    expect(lines.getByRole('row', { name: /Hotel/ }).textContent).toMatch(/US\$\s300,00$/)
    // debit adjustment is a positive amount, credit adjustment a negative one
    expect(lines.getByRole('row', { name: /Anuidade/ }).textContent).toMatch(/US\$\s40,00$/)
    expect(lines.getByRole('row', { name: /Desconto/ }).textContent).toMatch(/-US\$\s30,00$/)

    const payments = within(screen.getByRole('region', { name: 'Pagamentos' }))
    expect(payments.getByRole('row', { name: /Conta Viagem/ }).textContent).toMatch(
      /Efetuado.*US\$\s110,00/,
    )
    expect(container.textContent).not.toContain('R$')
  })

  it('shows every line of a yen invoice without centavos', async () => {
    const { container } = renderInvoice('JPY')
    const lines = within(await screen.findByRole('region', { name: 'Lançamentos' }))
    expect(lines.getByRole('row', { name: /Hotel/ }).textContent).toMatch(/JP¥\s30\.000$/)
    expect(lines.getByRole('row', { name: /Anuidade/ }).textContent).toMatch(/JP¥\s4\.000$/)
    expect(lines.getByRole('row', { name: /Desconto/ }).textContent).toMatch(/-JP¥\s3\.000$/)

    const payments = within(screen.getByRole('region', { name: 'Pagamentos' }))
    expect(payments.getByRole('row', { name: /Conta Viagem/ }).textContent).toMatch(
      /Efetuado.*JP¥\s11\.000/,
    )
    expect(container.textContent).not.toContain('R$')
    expect(container.textContent).not.toContain(',00')
  })
})

/* ---------- the payment form: options the server would refuse ---------- */

describe('InvoicePaymentForm', () => {
  const accounts = [
    accountOf({ id: 1, name: 'Conta Corrente', currency: 'BRL', currentBalance: 100 }),
    accountOf({ id: 2, name: 'Conta Dólar', currency: 'USD', currentBalance: 2500.75 }),
    accountOf({ id: 3, name: 'Conta Iene', currency: 'JPY', currentBalance: 80000 }),
    accountOf({ id: 4, name: 'Conta Velha', currency: 'USD', archived: true }),
  ]

  function renderForm(invoice: InvoiceSummary, defaultAccountId: number | null) {
    stubApi({ '/accounts': accounts })
    return renderWithProviders(
      <InvoicePaymentForm
        invoice={invoice}
        defaultAccountId={defaultAccountId}
        busy={false}
        submitError={null}
        onSubmit={() => undefined}
        onCancel={() => undefined}
      />,
    )
  }

  it('shows balances in each account’s own currency and the outstanding in the invoice’s', async () => {
    const { container } = renderForm(invoiceOf('USD'), 2)
    const select = await screen.findByRole('combobox', { name: 'Conta' })
    expect(await within(select).findByRole('option', { name: /Conta Dólar/ })).toBeInTheDocument()

    const dollar = within(select).getByRole('option', { name: /Conta Dólar/ })
    expect(dollar.textContent).toMatch(/US\$\s2\.500,75/)
    expect(dollar).toBeEnabled()

    expect(screen.getByRole('button', { name: /Total em aberto/ }).textContent).toMatch(
      /US\$\s200,00/,
    )
    expect(container.textContent).not.toMatch(/R\$\s200/)
    // Archived accounts never appear.
    expect(within(select).queryByRole('option', { name: /Conta Velha/ })).toBeNull()
  })

  it('keeps an account in another currency visible but disabled, with the reason', async () => {
    renderForm(invoiceOf('USD'), null)
    const select = await screen.findByRole('combobox', { name: 'Conta' })
    const real = await within(select).findByRole('option', { name: /Conta Corrente/ })
    expect(real).toBeDisabled()
    expect(real.textContent).toMatch(
      /^Conta Corrente — saldo R\$\s100,00 \(conta em BRL; a fatura é em USD\)$/,
    )
    const yen = within(select).getByRole('option', { name: /Conta Iene/ })
    expect(yen).toBeDisabled()
    expect(yen.textContent).toContain('conta em JPY; a fatura é em USD')
    expect(yen.textContent).toMatch(/saldo JP¥\s80\.000/)
    expect(within(select).getByRole('option', { name: /Conta Dólar/ })).toBeEnabled()
  })

  it('does not preselect a default account the server would refuse', async () => {
    renderForm(invoiceOf('USD'), 1)
    const select = (await screen.findByRole('combobox', { name: 'Conta' })) as HTMLSelectElement
    await within(select).findByRole('option', { name: /Conta Corrente/ })
    expect(select.value).toBe('')
  })

  it('preselects a default account in the invoice’s currency', async () => {
    renderForm(invoiceOf('JPY'), 3)
    const select = (await screen.findByRole('combobox', { name: 'Conta' })) as HTMLSelectElement
    await within(select).findByRole('option', { name: /Conta Iene/ })
    expect(select.value).toBe('3')
    expect(screen.getByRole('button', { name: /Total em aberto/ }).textContent).toMatch(
      /JP¥\s20\.000\)$/,
    )
  })
})

/* ---------- cached cards from the pre-multi-currency vault ---------- */

describe('CreditCardsPage with a card cached before multi-currency', () => {
  /**
   * The offline migration stamps `currency` on the top-level card only, so the
   * nested `limit` and `nextDueInvoice` of a cached card have none. A card's
   * limit and invoices are always in the card's own currency, so the tile has
   * to take it from the card, not from the nested object.
   */
  function cachedList(cards: Array<{ card: CreditCard; topLevelCurrency: boolean }>) {
    const rows = cards.map(({ card, topLevelCurrency }) => {
      const copy = JSON.parse(JSON.stringify(card)) as {
        currency?: string
        limit: Record<string, unknown>
        nextDueInvoice: Record<string, unknown>
      }
      delete copy.limit.currency
      delete copy.nextDueInvoice.currency
      if (!topLevelCurrency) {
        delete copy.currency
      }
      return copy
    })
    const migrated = migrateQueryToV3({
      queryKey: ['credit-cards'],
      data: rows,
      dataUpdatedAt: 0,
    })
    return migrated!.data
  }

  it('renders a card with no currency anywhere as the legacy reais it always was', async () => {
    stubApi({ '/credit-cards': cachedList([{ card: cardOf('USD'), topLevelCurrency: false }]) })
    renderWithProviders(<CreditCardsPage />)

    const tile = await screen.findByRole('link', { name: /Cartão Viagem/ })
    expect(tile.textContent).toMatch(/Usado\s*R\$\s1\.250,50/)
    expect(tile.textContent).toMatch(/Disponível\s*R\$\s3\.749,50/)
    expect(within(tile).getByText(amount(/^R\$\s5\.000,00$/))).toBeInTheDocument()
    expect(tile.textContent).toMatch(/Próximo vencimento .* · R\$\s200,00/)
  })

  it('shows a dollar card whose nested objects lack the currency in dollars', async () => {
    stubApi({ '/credit-cards': cachedList([{ card: cardOf('USD'), topLevelCurrency: true }]) })
    renderWithProviders(<CreditCardsPage />)

    const tile = await screen.findByRole('link', { name: /Cartão Viagem/ })
    expect(tile.textContent).toMatch(/Usado\s*US\$\s1\.250,50/)
    expect(tile.textContent).toMatch(/Disponível\s*US\$\s3\.749,50/)
    expect(tile.textContent).toMatch(/Próximo vencimento .* · US\$\s200,00/)
    expect(tile.textContent).not.toContain('R$')
  })

  it('shows a yen card whose nested objects lack the currency in yen', async () => {
    stubApi({ '/credit-cards': cachedList([{ card: cardOf('JPY'), topLevelCurrency: true }]) })
    renderWithProviders(<CreditCardsPage />)

    const tile = await screen.findByRole('link', { name: /Cartão Tóquio/ })
    expect(tile.textContent).toMatch(/Disponível\s*JP¥\s375\.000/)
    expect(tile.textContent).toMatch(/Próximo vencimento .* · JP¥\s20\.000/)
    expect(tile.textContent).not.toContain('R$')
    expect(tile.textContent).not.toContain(',00')
  })
})

/* ---------- money paths that only a typed amount reaches ---------- */

describe('CreditPurchaseForm', () => {
  function renderForm(card: CreditCard) {
    stubApi({ '/categories': [] })
    return renderWithProviders(
      <CreditPurchaseForm
        card={card}
        busy={false}
        submitError={null}
        onSubmit={() => undefined}
        onCancel={() => undefined}
      />,
    )
  }

  async function typeAmount(currency: CurrencyCode, amount: string, installments: string) {
    await userEvent.type(screen.getByLabelText(`Valor total (${currency})`), amount)
    const count = screen.getByLabelText('Parcelas')
    await userEvent.clear(count)
    await userEvent.type(count, installments)
  }

  it('warns about a dollar limit in dollars and previews the split in dollars', async () => {
    const { container } = renderForm(cardOf('USD'))
    await typeAmount('USD', '5000,00', '2')

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/limite disponível de US\$\s3\.749,50\./)
    expect(screen.getByText(usd('2\\.500,00'))).toBeInTheDocument()
    // The input label names the card's currency; a reais *amount* would be wrong.
    expect(container.textContent).not.toMatch(/R\$\s\d/)
  })

  it('warns about a yen limit in yen, with no centavos', async () => {
    const { container } = renderForm(cardOf('JPY'))
    await typeAmount('JPY', '400000', '2')

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/limite disponível de JP¥\s375\.000\./)
    expect(screen.getByText(jpy('200\\.000'))).toBeInTheDocument()
    expect(container.textContent).not.toMatch(/R\$\s\d/)
    expect(container.textContent).not.toContain(',00')
  })
})

describe('InvoicePaymentForm over-payment', () => {
  const accounts = [
    accountOf({ id: 2, name: 'Conta Dólar', currency: 'USD', currentBalance: 2500.75 }),
    accountOf({ id: 3, name: 'Conta Iene', currency: 'JPY', currentBalance: 80000 }),
  ]

  async function overpay(invoice: InvoiceSummary, defaultAccountId: number, amount: string) {
    stubApi({ '/accounts': accounts })
    const { container } = renderWithProviders(
      <InvoicePaymentForm
        invoice={invoice}
        defaultAccountId={defaultAccountId}
        busy={false}
        submitError={null}
        onSubmit={() => undefined}
        onCancel={() => undefined}
      />,
    )
    const select = await screen.findByRole('combobox', { name: 'Conta' })
    // Both accounts have loaded once the select holds more than the empty choice.
    await within(select).findAllByRole('option', { name: /saldo/ })
    await userEvent.click(screen.getByRole('button', { name: 'Valor parcial' }))
    await userEvent.type(screen.getByLabelText(`Valor parcial (${invoice.currency})`), amount)
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar pagamento' }))
    return container
  }

  it('states the outstanding amount of a dollar invoice in dollars', async () => {
    const container = await overpay(invoiceOf('USD'), 2, '250,00')
    const message = await screen.findByText(/não pode exceder o valor em aberto/)
    expect(message.textContent).toMatch(/\(US\$\s200,00\)/)
    expect(container.textContent).not.toMatch(/R\$\s200/)
  })

  it('states the outstanding amount of a yen invoice in yen, with no centavos', async () => {
    const container = await overpay(invoiceOf('JPY'), 3, '25000')
    const message = await screen.findByText(/não pode exceder o valor em aberto/)
    expect(message.textContent).toMatch(/\(JP¥\s20\.000\)/)
    expect(message.textContent).not.toContain(',00')
    expect(container.textContent).not.toMatch(/R\$\s20/)
  })
})

/* ---------- no BRL-only helper survives in this folder ---------- */

describe('currency helpers', () => {
  it('uses no BRL-only formatter and no currency-less <Money> in the credit-card feature', async () => {
    const modules = {
      ...import.meta.glob('./*.tsx', { query: '?raw', import: 'default' }),
      ...import.meta.glob('./*.ts', { query: '?raw', import: 'default' }),
    }
    const formatterOffenders: string[] = []
    const moneyOffenders: string[] = []
    const scanned: string[] = []
    for (const [path, load] of Object.entries(modules)) {
      if (path.includes('.test.')) {
        continue
      }
      scanned.push(path)
      const source = (await load()) as string
      if (/\bformatBRL\b/.test(source)) {
        formatterOffenders.push(path)
      }
      // Every `<Money …>` tag, multi-line ones included: the attribute list
      // runs to the first `>` that is not the `=>` of an inline arrow function.
      const tags = source.match(/<Money\b(?:[^>]|=>)*>/g) ?? []
      if (tags.some((tag) => !/\scurrency=/.test(tag))) {
        moneyOffenders.push(path)
      }
    }
    expect(formatterOffenders).toEqual([])
    expect(moneyOffenders).toEqual([])
    // A glob that matched nothing would pass forever without reading a file.
    expect(scanned).toContain('./CardSelect.tsx')
    expect(scanned).toContain('./InvoiceDetailPage.tsx')
    expect(scanned).toContain('./InvoicePaymentForm.tsx')
  })
})
