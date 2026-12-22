import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CurrencyCode } from '../../lib/money'
import type { Account, Category } from '../shared/types'
import CreditCardForm from './CreditCardForm'
import CreditPurchaseForm from './CreditPurchaseForm'
import InvoicePaymentForm from './InvoicePaymentForm'
import type { CardPurchase, CreditCard, InvoiceSummary } from './types'

/**
 * The amount a credit-card form takes is only meaningful in the currency of the
 * card it belongs to: the label names it, the parse honours its fraction digits
 * and the edit form pre-fills it the way the currency is written.
 */

const YEN_NO_CENTS = 'O iene não tem centavos: informe um valor inteiro.'

/* ---------- fixtures ---------- */

function cardOf(currency: CurrencyCode, creditLimit = 5000): CreditCard {
  return {
    id: 1,
    name: 'Cartão Viagem',
    issuer: 'Banco Teste',
    brand: 'VISA',
    lastFourDigits: '4242',
    currency,
    closingDay: 10,
    dueDay: 17,
    defaultPaymentAccountId: null,
    defaultPaymentAccountName: null,
    archived: false,
    limit: {
      currency,
      creditLimit,
      usedLimit: 0,
      availableLimit: creditLimit,
      utilizationPercent: 0,
    },
    currentCycle: {
      invoiceId: 9,
      referenceMonth: '2031-03',
      closingDate: '2031-03-10',
      dueDate: '2031-03-17',
    },
    nextDueInvoice: null,
  }
}

function invoiceOf(currency: CurrencyCode, outstandingAmount: number): InvoiceSummary {
  return {
    id: 9,
    cardId: 1,
    currency,
    referenceMonth: '2031-03',
    closingDate: '2031-03-10',
    dueDate: '2031-03-17',
    status: 'CLOSED',
    purchaseTotal: outstandingAmount,
    adjustmentsNet: 0,
    invoiceTotal: outstandingAmount,
    amountPaid: 0,
    outstandingAmount,
    installmentCount: 1,
  }
}

function purchaseOf(totalAmount: number): CardPurchase {
  return {
    id: 5,
    cardId: 1,
    description: 'Hotel',
    merchant: null,
    category: { id: 3, name: 'Viagem' },
    purchaseDate: '2031-03-02',
    totalAmount,
    installmentCount: 1,
    status: 'ACTIVE',
    wishlistItemId: null,
    notes: null,
    installments: [],
  }
}

const categories: Category[] = [
  { id: 3, name: 'Viagem', type: 'EXPENSE', active: true, isDefault: false },
]

function accountOf(id: number, name: string, currency: CurrencyCode): Account {
  return {
    id,
    name,
    type: 'CHECKING',
    openingBalance: 0,
    currentBalance: 100000,
    currency,
    archived: false,
    displayOrder: 0,
  }
}

/* ---------- API double and render helper ---------- */

function stubApi(routes: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).split('?')[0].replace(/^.*\/api/, '')
      if (path in routes) {
        return new Response(JSON.stringify(routes[path]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ title: `sem rota ${path}` }), {
        status: 404,
        headers: { 'Content-Type': 'application/problem+json' },
      })
    }),
  )
}

function renderWithProviders(ui: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/* ---------- CreditCardForm ---------- */

describe('CreditCardForm currency', () => {
  function renderCardForm(
    options: { initial?: CreditCard; baseCurrency?: CurrencyCode; accounts?: Account[] } = {},
  ) {
    stubApi({
      '/accounts': options.accounts ?? [],
      ...(options.baseCurrency ? { '/settings': { baseCurrency: options.baseCurrency } } : {}),
    })
    const onSubmit = vi.fn()
    renderWithProviders(
      <CreditCardForm
        initial={options.initial}
        busy={false}
        submitError={null}
        onSubmit={onSubmit}
        onCancel={() => undefined}
      />,
    )
    return onSubmit
  }

  async function fillAndSubmit(limitLabel: string, limit: string) {
    await userEvent.type(screen.getByLabelText('Nome do cartão'), 'Cartão Teste')
    await userEvent.clear(screen.getByLabelText(limitLabel))
    await userEvent.type(screen.getByLabelText(limitLabel), limit)
    await userEvent.type(screen.getByLabelText('Dia de fechamento'), '10')
    await userEvent.type(screen.getByLabelText('Dia de vencimento'), '17')
    await userEvent.click(screen.getByRole('button', { name: 'Adicionar cartão' }))
  }

  it('offers a currency selector on create, defaulting to the base currency', async () => {
    renderCardForm({ baseCurrency: 'USD' })
    expect(await screen.findByLabelText('Limite (USD)')).toBeInTheDocument()
    const select = screen.getByRole('combobox', { name: 'Moeda' }) as HTMLSelectElement
    expect(select.value).toBe('USD')
    expect(within(select).getAllByRole('option').length).toBeGreaterThan(1)
  })

  it('names the first catalogue currency while the settings are not known', async () => {
    renderCardForm()
    expect(await screen.findByLabelText('Limite (BRL)')).toBeInTheDocument()
    expect((screen.getByRole('combobox', { name: 'Moeda' }) as HTMLSelectElement).value).toBe(
      'BRL',
    )
  })

  it('sends 12,34 as 12.34 together with the base currency', async () => {
    const onSubmit = renderCardForm({ baseCurrency: 'USD' })
    await screen.findByLabelText('Limite (USD)')
    await fillAndSubmit('Limite (USD)', '12,34')
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ creditLimit: 12.34, currency: 'USD' })
  })

  it('omits the currency when the base currency is unknown and nothing was chosen', async () => {
    // /settings answers 404: the form must not invent BRL for an immutable card.
    const onSubmit = renderCardForm()
    await fillAndSubmit('Limite (BRL)', '12,34')
    expect(onSubmit).toHaveBeenCalledTimes(1)
    const request = onSubmit.mock.calls[0][0] as Record<string, unknown>
    expect(request.creditLimit).toBe(12.34)
    expect('currency' in request).toBe(false)
  })

  it('still sends the currency the user picked when the base currency is unknown', async () => {
    const onSubmit = renderCardForm()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Moeda' }), 'JPY')
    await fillAndSubmit('Limite (JPY)', '1.500')
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ creditLimit: 1500, currency: 'JPY' })
  })

  it('shows the zero message, not the yen one, for 0 yen', async () => {
    const onSubmit = renderCardForm({ baseCurrency: 'JPY' })
    await screen.findByLabelText('Limite (JPY)')
    await fillAndSubmit('Limite (JPY)', '0')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(await screen.findByText('Informe um limite maior que zero.')).toBeInTheDocument()
    expect(screen.queryByText(YEN_NO_CENTS)).toBeNull()
  })

  describe('default payment account', () => {
    const accounts = [accountOf(1, 'Conta Real', 'BRL'), accountOf(2, 'Conta Dólar', 'USD')]

    it('offers only accounts in the chosen currency and drops a mismatched choice', async () => {
      const onSubmit = renderCardForm({ baseCurrency: 'BRL', accounts })
      await screen.findByLabelText('Limite (BRL)')
      const account = screen.getByRole('combobox', {
        name: 'Conta padrão de pagamento (opcional)',
      }) as HTMLSelectElement
      await within(account).findByRole('option', { name: 'Conta Real' })
      expect(within(account).queryByRole('option', { name: 'Conta Dólar' })).toBeNull()

      await userEvent.selectOptions(account, 'Conta Real')
      expect(account.value).toBe('1')

      await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Moeda' }), 'USD')
      expect(within(account).queryByRole('option', { name: 'Conta Real' })).toBeNull()
      expect(within(account).getByRole('option', { name: 'Conta Dólar' })).toBeInTheDocument()
      expect(account.value).toBe('')

      await fillAndSubmit('Limite (USD)', '800,00')
      const request = onSubmit.mock.calls[0][0] as { defaultPaymentAccountId: number | null }
      expect(request.defaultPaymentAccountId).toBeNull()
    })

    it('sends a default account that matches the chosen currency', async () => {
      const onSubmit = renderCardForm({ baseCurrency: 'USD', accounts })
      await screen.findByLabelText('Limite (USD)')
      const account = screen.getByRole('combobox', {
        name: 'Conta padrão de pagamento (opcional)',
      })
      await within(account).findByRole('option', { name: 'Conta Dólar' })
      await userEvent.selectOptions(account, 'Conta Dólar')
      await fillAndSubmit('Limite (USD)', '800,00')
      expect(onSubmit.mock.calls[0][0]).toMatchObject({ defaultPaymentAccountId: 2 })
    })

    const accountSelectName = 'Conta padrão de pagamento (opcional)'

    it('offers no account while the base currency is still unknown and sends none once it resolves', async () => {
      // /accounts answers at once, /settings only after the user has tried to pick.
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const path = String(input).split('?')[0].replace(/^.*\/api/, '')
          if (path === '/settings') {
            await gate
          }
          const routes: Record<string, unknown> = {
            '/accounts': accounts,
            '/settings': { baseCurrency: 'USD' },
          }
          return new Response(JSON.stringify(routes[path]), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }),
      )
      const onSubmit = vi.fn()
      renderWithProviders(
        <CreditCardForm busy={false} submitError={null} onSubmit={onSubmit} onCancel={() => undefined} />,
      )
      const account = screen.getByRole('combobox', { name: accountSelectName }) as HTMLSelectElement
      // The label already falls back to BRL, but no account may be offered for it.
      await screen.findByLabelText('Limite (BRL)')
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(within(account).queryByRole('option', { name: 'Conta Real' })).toBeNull()
      expect(within(account).queryByRole('option', { name: 'Conta Dólar' })).toBeNull()

      release()
      await screen.findByLabelText('Limite (USD)')
      await within(account).findByRole('option', { name: 'Conta Dólar' })
      expect(within(account).queryByRole('option', { name: 'Conta Real' })).toBeNull()
      expect(account.value).toBe('')

      await fillAndSubmit('Limite (USD)', '800,00')
      expect(onSubmit.mock.calls[0][0]).toMatchObject({
        currency: 'USD',
        defaultPaymentAccountId: null,
      })
    })

    it('offers no account and sends none when /settings fails and no currency is sent', async () => {
      const onSubmit = renderCardForm({ accounts })
      await screen.findByLabelText('Limite (BRL)')
      const account = screen.getByRole('combobox', { name: accountSelectName }) as HTMLSelectElement
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(within(account).getAllByRole('option')).toHaveLength(1)
      expect(within(account).queryByRole('option', { name: 'Conta Real' })).toBeNull()

      await fillAndSubmit('Limite (BRL)', '800,00')
      const request = onSubmit.mock.calls[0][0] as Record<string, unknown>
      expect(request.defaultPaymentAccountId).toBeNull()
      expect('currency' in request).toBe(false)
    })

    it('keeps a BRL account once /settings resolves as BRL', async () => {
      const onSubmit = renderCardForm({ baseCurrency: 'BRL', accounts })
      await screen.findByLabelText('Limite (BRL)')
      const account = screen.getByRole('combobox', { name: accountSelectName }) as HTMLSelectElement
      await within(account).findByRole('option', { name: 'Conta Real' })
      await userEvent.selectOptions(account, 'Conta Real')
      await fillAndSubmit('Limite (BRL)', '800,00')
      expect(onSubmit.mock.calls[0][0]).toMatchObject({
        currency: 'BRL',
        defaultPaymentAccountId: 1,
      })
    })

    it('keeps the card’s default account on edit, in the card’s currency', async () => {
      const onSubmit = renderCardForm({
        initial: { ...cardOf('USD'), defaultPaymentAccountId: 2 },
        accounts,
      })
      const account = screen.getByRole('combobox', { name: accountSelectName }) as HTMLSelectElement
      await within(account).findByRole('option', { name: 'Conta Dólar' })
      expect(account.value).toBe('2')
      await userEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }))
      expect(onSubmit.mock.calls[0][0]).toMatchObject({ defaultPaymentAccountId: 2 })
    })

    it('filters by the card’s own currency on edit', async () => {
      renderCardForm({ initial: cardOf('USD'), accounts })
      const account = screen.getByRole('combobox', {
        name: 'Conta padrão de pagamento (opcional)',
      })
      await within(account).findByRole('option', { name: 'Conta Dólar' })
      expect(within(account).queryByRole('option', { name: 'Conta Real' })).toBeNull()
    })
  })

  it('lets the user’s choice win over the base currency', async () => {
    const onSubmit = renderCardForm({ baseCurrency: 'USD' })
    await screen.findByLabelText('Limite (USD)')
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Moeda' }), 'EUR')
    expect(screen.getByLabelText('Limite (EUR)')).toBeInTheDocument()
    expect(screen.queryByLabelText('Limite (USD)')).toBeNull()
    await fillAndSubmit('Limite (EUR)', '800,00')
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ creditLimit: 800, currency: 'EUR' })
  })

  it('reads 1.500 as 1500 yen and asks for whole numbers in yen', async () => {
    const onSubmit = renderCardForm({ baseCurrency: 'JPY' })
    const input = await screen.findByLabelText('Limite (JPY)')
    expect(input).toHaveAttribute('placeholder', '0')
    expect(input).toHaveAttribute('inputmode', 'numeric')
    await fillAndSubmit('Limite (JPY)', '1.500')
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ creditLimit: 1500, currency: 'JPY' })
  })

  it('keeps two decimal places and the decimal keypad for a non-yen currency', async () => {
    renderCardForm({ baseCurrency: 'USD' })
    const input = await screen.findByLabelText('Limite (USD)')
    expect(input).toHaveAttribute('placeholder', '0,00')
    expect(input).toHaveAttribute('inputmode', 'decimal')
  })

  it.each(['0,5', '100,50'])('refuses %s yen with a message and no request', async (amount) => {
    const onSubmit = renderCardForm({ baseCurrency: 'JPY' })
    await screen.findByLabelText('Limite (JPY)')
    await fillAndSubmit('Limite (JPY)', amount)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(await screen.findByText(YEN_NO_CENTS)).toBeInTheDocument()
  })

  it.each([
    ['abc', 'Informe um valor numérico válido.'],
    ['   ', 'Informe um limite maior que zero.'],
  ])('answers the limit "%s" with "%s"', async (typed, message) => {
    const onSubmit = renderCardForm({ baseCurrency: 'JPY' })
    await screen.findByLabelText('Limite (JPY)')
    await fillAndSubmit('Limite (JPY)', typed)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(screen.queryByText(YEN_NO_CENTS)).toBeNull()
  })

  it('shows the card’s own currency read-only on edit, with no selector', async () => {
    renderCardForm({ initial: cardOf('JPY', 1500) })
    expect(screen.queryByRole('combobox', { name: 'Moeda' })).toBeNull()
    const currency = screen.getByRole('textbox', { name: 'Moeda' })
    expect(currency).toHaveAttribute('readonly')
    expect(currency).toHaveValue('JPY — Iene japonês')
    expect(screen.getByText(/A moeda não pode ser alterada/)).toBeInTheDocument()
    expect(screen.getByLabelText('Limite (JPY)')).toBeInTheDocument()
  })

  it('refuses a limit with more than two decimals in the shared words', async () => {
    const onSubmit = renderCardForm({ baseCurrency: 'USD' })
    await screen.findByLabelText('Limite (USD)')
    await fillAndSubmit('Limite (USD)', '10,1234')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(await screen.findByText('Use no máximo duas casas decimais.')).toBeInTheDocument()
  })

  it('never rounds a stored yen limit with centavos in the field', () => {
    renderCardForm({ initial: cardOf('JPY', 100.5) })
    expect(screen.getByLabelText('Limite (JPY)')).toHaveValue('100,50')
  })

  it('pre-fills a yen limit without decimals', () => {
    renderCardForm({ initial: cardOf('JPY', 1500) })
    expect(screen.getByLabelText('Limite (JPY)')).toHaveValue('1500')
  })

  it('pre-fills a dollar limit with two decimals and a comma', () => {
    renderCardForm({ initial: cardOf('USD', 5000) })
    expect(screen.getByLabelText('Limite (USD)')).toHaveValue('5000,00')
  })

  it('does not send the currency on update', async () => {
    const onSubmit = renderCardForm({ initial: cardOf('USD', 5000), baseCurrency: 'BRL' })
    await userEvent.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    expect(onSubmit).toHaveBeenCalledTimes(1)
    const request = onSubmit.mock.calls[0][0] as Record<string, unknown>
    expect(request.creditLimit).toBe(5000)
    expect('currency' in request).toBe(false)
  })
})

/* ---------- CreditPurchaseForm ---------- */

describe('CreditPurchaseForm currency', () => {
  function renderPurchaseForm(card: CreditCard, initial?: CardPurchase) {
    stubApi({ '/categories': categories })
    const onSubmit = vi.fn()
    renderWithProviders(
      <CreditPurchaseForm
        card={card}
        initial={initial}
        busy={false}
        submitError={null}
        onSubmit={onSubmit}
        onCancel={() => undefined}
      />,
    )
    return onSubmit
  }

  async function fillAndSubmit(label: string, amount: string) {
    await userEvent.type(screen.getByLabelText('Descrição'), 'Hotel')
    await screen.findByRole('option', { name: 'Viagem' })
    await userEvent.selectOptions(screen.getByLabelText('Categoria'), 'Viagem')
    await userEvent.type(screen.getByLabelText(label), amount)
    await userEvent.click(screen.getByRole('button', { name: 'Registrar compra' }))
  }

  it('names the card currency on the amount and sends 12,34 as 12.34', async () => {
    const onSubmit = renderPurchaseForm(cardOf('USD'))
    await fillAndSubmit('Valor total (USD)', '12,34')
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ totalAmount: 12.34 })
    expect(screen.queryByRole('combobox', { name: 'Moeda' })).toBeNull()
  })

  it('reads 1.500 as 1500 yen on a yen card', async () => {
    const onSubmit = renderPurchaseForm(cardOf('JPY'))
    const input = screen.getByLabelText('Valor total (JPY)')
    expect(input).toHaveAttribute('placeholder', '0')
    expect(input).toHaveAttribute('inputmode', 'numeric')
    await fillAndSubmit('Valor total (JPY)', '1.500')
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ totalAmount: 1500 })
  })

  it.each(['0,5', '100,50'])('refuses %s yen with a message and no request', async (amount) => {
    const onSubmit = renderPurchaseForm(cardOf('JPY'))
    await fillAndSubmit('Valor total (JPY)', amount)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(await screen.findByText(YEN_NO_CENTS)).toBeInTheDocument()
  })

  it.each([
    ['abc', 'Informe um valor numérico válido.'],
    ['   ', 'Informe um valor maior que zero.'],
  ])('answers the total "%s" with "%s"', async (typed, message) => {
    const onSubmit = renderPurchaseForm(cardOf('JPY'))
    await fillAndSubmit('Valor total (JPY)', typed)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(screen.queryByText(YEN_NO_CENTS)).toBeNull()
  })

  it('shows the zero message, not the yen one, for 0 yen', async () => {
    const onSubmit = renderPurchaseForm(cardOf('JPY'))
    await fillAndSubmit('Valor total (JPY)', '0')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(await screen.findByText('Informe um valor maior que zero.')).toBeInTheDocument()
    expect(screen.queryByText(YEN_NO_CENTS)).toBeNull()
  })

  it.each([
    ['USD', '1,500.00'],
    ['USD', '1,500'],
    // In yen "1,500" is unclear, not centavos: the generic message.
    ['JPY', '1,500'],
  ] as const)('refuses an unclear %s amount %s with the field error and no request', async (currency, typed) => {
    const onSubmit = renderPurchaseForm(cardOf(currency))
    await fillAndSubmit(`Valor total (${currency})`, typed)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(await screen.findByText('Informe um valor numérico válido.')).toBeInTheDocument()
    expect(screen.queryByText(YEN_NO_CENTS)).toBeNull()
  })

  it('refuses a purchase with more than two decimals in the shared words', async () => {
    const onSubmit = renderPurchaseForm(cardOf('USD'))
    await fillAndSubmit('Valor total (USD)', '10,1234')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(await screen.findByText('Use no máximo duas casas decimais.')).toBeInTheDocument()
  })

  it('never rounds a stored yen purchase with centavos in the field', () => {
    renderPurchaseForm(cardOf('JPY'), purchaseOf(100.5))
    expect(screen.getByLabelText('Valor total (JPY)')).toHaveValue('100,50')
  })

  it('pre-fills a yen purchase on edit without decimals', () => {
    renderPurchaseForm(cardOf('JPY'), purchaseOf(90000))
    expect(screen.getByLabelText('Valor total (JPY)')).toHaveValue('90000')
  })

  it('pre-fills a dollar purchase on edit with two decimals', () => {
    renderPurchaseForm(cardOf('USD'), purchaseOf(900))
    expect(screen.getByLabelText('Valor total (USD)')).toHaveValue('900,00')
  })
})

/* ---------- InvoicePaymentForm ---------- */

describe('InvoicePaymentForm currency', () => {
  const accounts = [accountOf(2, 'Conta Dólar', 'USD'), accountOf(3, 'Conta Iene', 'JPY')]

  async function renderPaymentForm(invoice: InvoiceSummary, accountId: number) {
    stubApi({ '/accounts': accounts })
    const onSubmit = vi.fn()
    renderWithProviders(
      <InvoicePaymentForm
        invoice={invoice}
        defaultAccountId={accountId}
        busy={false}
        submitError={null}
        onSubmit={onSubmit}
        onCancel={() => undefined}
      />,
    )
    const select = await screen.findByRole('combobox', { name: 'Conta' })
    await within(select).findAllByRole('option', { name: /saldo/ })
    return onSubmit
  }

  async function payPartial(label: string, amount: string) {
    await userEvent.click(screen.getByRole('button', { name: 'Valor parcial' }))
    await userEvent.type(screen.getByLabelText(label), amount)
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar pagamento' }))
  }

  it('names the invoice currency on the partial amount and sends 12,34 as 12.34', async () => {
    const onSubmit = await renderPaymentForm(invoiceOf('USD', 200), 2)
    await payPartial('Valor parcial (USD)', '12,34')
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ accountId: 2, amount: 12.34 })
    expect(screen.queryByRole('combobox', { name: 'Moeda' })).toBeNull()
  })

  it('reads 1.500 as 1500 yen on a yen invoice', async () => {
    const onSubmit = await renderPaymentForm(invoiceOf('JPY', 20000), 3)
    await userEvent.click(screen.getByRole('button', { name: 'Valor parcial' }))
    const input = screen.getByLabelText('Valor parcial (JPY)')
    expect(input).toHaveAttribute('placeholder', '0')
    expect(input).toHaveAttribute('inputmode', 'numeric')
    await userEvent.type(input, '1.500')
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar pagamento' }))
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ accountId: 3, amount: 1500 })
  })

  it.each(['0,5', '100,50'])('refuses %s yen with a message and no request', async (amount) => {
    const onSubmit = await renderPaymentForm(invoiceOf('JPY', 20000), 3)
    await payPartial('Valor parcial (JPY)', amount)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(await screen.findByText(YEN_NO_CENTS)).toBeInTheDocument()
  })

  it.each([
    ['abc', 'Informe um valor numérico válido.'],
    ['   ', 'Informe um valor maior que zero.'],
  ])('answers the partial amount "%s" with "%s"', async (typed, message) => {
    const onSubmit = await renderPaymentForm(invoiceOf('JPY', 20000), 3)
    await payPartial('Valor parcial (JPY)', typed)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(screen.queryByText(YEN_NO_CENTS)).toBeNull()
  })

  it('shows the zero message, not the yen one, for 0 yen', async () => {
    const onSubmit = await renderPaymentForm(invoiceOf('JPY', 20000), 3)
    await payPartial('Valor parcial (JPY)', '0')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(await screen.findByText('Informe um valor maior que zero.')).toBeInTheDocument()
    expect(screen.queryByText(YEN_NO_CENTS)).toBeNull()
  })

  it.each([
    ['USD', 2, '1,500.00'],
    ['USD', 2, '1,500'],
    ['JPY', 3, '1,500'],
  ] as const)('refuses an unclear %s partial amount (account %s) %s with no request', async (currency, accountId, typed) => {
    const onSubmit = await renderPaymentForm(invoiceOf(currency, 20000), accountId)
    await payPartial(`Valor parcial (${currency})`, typed)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(await screen.findByText('Informe um valor numérico válido.')).toBeInTheDocument()
    expect(screen.queryByText(YEN_NO_CENTS)).toBeNull()
  })

  it('refuses a partial amount with more than two decimals in the shared words', async () => {
    const onSubmit = await renderPaymentForm(invoiceOf('USD', 200), 2)
    await payPartial('Valor parcial (USD)', '10,1234')
    expect(onSubmit).not.toHaveBeenCalled()
    expect(await screen.findByText('Use no máximo duas casas decimais.')).toBeInTheDocument()
  })

  it('clears the amount error when the payment mode changes back to the full amount', async () => {
    const onSubmit = await renderPaymentForm(invoiceOf('JPY', 20000), 3)
    await payPartial('Valor parcial (JPY)', '0')
    expect(await screen.findByText('Informe um valor maior que zero.')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /Total em aberto/ }))
    expect(screen.queryByText('Informe um valor maior que zero.')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Confirmar pagamento' }))
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0].amount).toBe(20000)
  })

  it('sends the outstanding amount untouched in full mode', async () => {
    const onSubmit = await renderPaymentForm(invoiceOf('USD', 123.45), 2)
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar pagamento' }))
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0].amount).toBe(123.45)
  })

  it('sends the outstanding amount of a yen invoice untouched in full mode', async () => {
    const onSubmit = await renderPaymentForm(invoiceOf('JPY', 20000), 3)
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar pagamento' }))
    expect(onSubmit.mock.calls[0][0].amount).toBe(20000)
  })
})
