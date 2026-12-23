import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CurrencyCode } from '../../lib/money'
import { amount } from '../../test/money'
import CreditCardDetailPage from './CreditCardDetailPage'
import InvoiceDetailPage from './InvoiceDetailPage'
import type {
  AdjustmentRequest,
  CreditCard,
  InvoiceAdjustmentLine,
  InvoiceDetail,
  InvoiceSummary,
} from './types'

/**
 * Invoice adjustments (create + reverse) and card deletion.
 *
 * <p>The API is a stateful double: it records every call and answers GETs from
 * mutable state, so "the list refetches" and "the totals come from the server"
 * are observed, not assumed. The web never adds or subtracts an amount.
 */

/* ---------- API double ---------- */

interface Call {
  method: string
  path: string
  /** The raw query string, "" or "?type=EXPENSE". */
  search: string
  body: unknown
}

type Handler = (call: Call) => Response | unknown

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function problem(status: number, title: string, detail: string) {
  return new Response(JSON.stringify({ title, detail, status }), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  })
}

/**
 * Routes are keyed "METHOD /path" (no query string, no /api prefix); the query
 * string is kept on the recorded call so a handler can honour it.
 */
function stubApi(routes: Record<string, Handler>) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      const [rawPath, ...queryParts] = String(input).split('?')
      const path = rawPath.replace(/^.*\/api/, '')
      const search = queryParts.length > 0 ? `?${queryParts.join('?')}` : ''
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
      if (path === '/auth/csrf') {
        return json({})
      }
      const call = { method, path, search, body }
      calls.push(call)
      const handler = routes[`${method} ${path}`]
      if (!handler) {
        return problem(404, 'Não encontrado', `sem rota ${method} ${path}`)
      }
      const result = handler(call)
      return result instanceof Response ? result : json(result)
    }),
  )
  return calls
}

/** The list route: a marker plus a Back button to walk the history. */
function CardListStub() {
  const navigate = useNavigate()
  return (
    <>
      <p>Lista de cartões</p>
      <button type="button" onClick={() => navigate(-1)}>
        Voltar
      </button>
    </>
  )
}

/** `initialPath` may be a whole history; the last entry is the current page. */
function renderWithProviders(ui: ReactNode, initialPath: string | string[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={Array.isArray(initialPath) ? initialPath : [initialPath]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/* ---------- fixtures ---------- */

function invoiceOf(currency: CurrencyCode, adjustmentsNet: number): InvoiceSummary {
  return {
    id: 9,
    cardId: 1,
    currency,
    referenceMonth: '2031-03',
    closingDate: '2031-03-10',
    dueDate: '2031-03-17',
    status: 'CLOSED',
    purchaseTotal: 300,
    adjustmentsNet,
    invoiceTotal: 300 + adjustmentsNet,
    amountPaid: 0,
    outstandingAmount: 300 + adjustmentsNet,
    installmentCount: 1,
  }
}

function cardOf(currency: CurrencyCode): CreditCard {
  return {
    id: 1,
    name: 'Cartão Viagem',
    issuer: null,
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
      creditLimit: 5000,
      usedLimit: 0,
      availableLimit: 5000,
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

function adjustmentLine(overrides: Partial<InvoiceAdjustmentLine>): InvoiceAdjustmentLine {
  return {
    id: 2,
    kind: 'FEE',
    description: 'Anuidade',
    categoryName: null,
    amount: 40,
    status: 'ACTIVE',
    reversedAt: null,
    ...overrides,
  }
}

/** A mutable invoice the double serves and the POST handlers change. */
function invoiceState(currency: CurrencyCode, adjustments: InvoiceAdjustmentLine[]) {
  const state = { adjustments, adjustmentsNet: 40 }
  function detail(): InvoiceDetail {
    return {
      invoice: invoiceOf(currency, state.adjustmentsNet),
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
          amount: 300,
          status: 'ACTIVE',
        },
      ],
      adjustments: state.adjustments,
      payments: [],
    }
  }
  return { state, detail }
}

/* ---------- invoice page ---------- */

const CATEGORIES = [
  { id: 3, name: 'Tarifas', type: 'EXPENSE', active: true, isDefault: false },
  { id: 4, name: 'Lazer', type: 'EXPENSE', active: true, isDefault: false },
  { id: 5, name: 'Antiga', type: 'EXPENSE', active: false, isDefault: false },
  { id: 6, name: 'Salário', type: 'INCOME', active: true, isDefault: false },
  { id: 7, name: 'Freelance', type: 'INCOME', active: true, isDefault: false },
]

/** Like the API: no `type` returns everything, `type=X` only that type. */
function categoriesFor(call: Call) {
  const type = new URLSearchParams(call.search).get('type')
  return type ? CATEGORIES.filter((category) => category.type === type) : CATEGORIES
}

function renderInvoice(currency: CurrencyCode, extra: Record<string, Handler> = {}) {
  const { state, detail } = invoiceState(currency, [adjustmentLine({})])
  const calls = stubApi({
    'GET /credit-cards/1': () => cardOf(currency),
    'GET /credit-cards/1/invoices/9': () => detail(),
    'GET /categories': categoriesFor,
    ...extra,
  })
  renderWithProviders(
    <Routes>
      <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
    </Routes>,
    '/credit-cards/1/invoices/9',
  )
  return { calls, state }
}

async function openAdjustmentForm() {
  await userEvent.click(await screen.findByRole('button', { name: 'Novo ajuste' }))
  return within(screen.getByRole('dialog', { name: 'Novo ajuste' }))
}

/** Picks "Tarifas" (id 3) once the expense categories have loaded. */
async function chooseCategory(form: ReturnType<typeof within>, name = 'Tarifas') {
  await form.findByRole('option', { name })
  await userEvent.selectOptions(form.getByLabelText('Categoria'), name)
}

function adjustmentPosts(calls: Call[]) {
  return calls.filter((call) => call.method === 'POST' && call.path.endsWith('/adjustments'))
}

describe('creating an invoice adjustment', () => {
  it('posts a BRL adjustment with the parsed amount and refreshes the totals from the API', async () => {
    const { calls, state } = renderInvoice('BRL', {
      'POST /credit-cards/1/invoices/9/adjustments': (call) => {
        const request = call.body as AdjustmentRequest
        state.adjustments = [
          ...state.adjustments,
          adjustmentLine({
            id: 3,
            kind: request.kind,
            description: request.description,
            amount: request.amount,
          }),
        ]
        state.adjustmentsNet = 52.5
        return json({ id: 3, invoiceId: 9, ...request, categoryId: null, categoryName: null })
      },
    })

    const form = await openAdjustmentForm()
    await userEvent.selectOptions(form.getByLabelText('Tipo'), 'INTEREST')
    await userEvent.type(form.getByLabelText('Descrição'), 'Juros de mora')
    await userEvent.type(form.getByLabelText('Valor (BRL)'), '12,50')
    await chooseCategory(form)
    await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))

    await waitFor(() => expect(adjustmentPosts(calls)).toHaveLength(1))
    expect(adjustmentPosts(calls)[0].body).toEqual({
      kind: 'INTEREST',
      description: 'Juros de mora',
      amount: 12.5,
      categoryId: 3,
    })

    // The dialog closes and the new line + the server's new net total appear.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Novo ajuste' })).toBeNull())
    const lines = within(await screen.findByRole('region', { name: 'Lançamentos' }))
    expect(await lines.findByRole('row', { name: /Juros de mora/ })).toBeInTheDocument()
    const summary = within(screen.getByRole('region', { name: 'Resumo da fatura' }))
    // 52,50 net and 352,50 total are the server's figures, not a local sum.
    expect(await summary.findByText(amount(/^\+?R\$\s52,50$/))).toBeInTheDocument()
    expect(summary.getAllByText(amount(/^R\$\s352,50$/)).length).toBeGreaterThan(0)
  })

  it('labels the amount with the invoice currency, not reais', async () => {
    renderInvoice('USD')
    const form = await openAdjustmentForm()
    expect(form.getByLabelText('Valor (USD)')).toBeInTheDocument()
    expect(form.queryByLabelText(/R\$/)).toBeNull()
  })

  it('refuses an empty description and a non-positive amount before calling the API', async () => {
    const { calls } = renderInvoice('BRL')
    const form = await openAdjustmentForm()
    await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))
    expect(await form.findByText('Informe a descrição do ajuste.')).toBeInTheDocument()
    expect(form.getByText('Informe um valor maior que zero.')).toBeInTheDocument()
    expect(form.getByText('Selecione a categoria do ajuste.')).toBeInTheDocument()

    await userEvent.type(form.getByLabelText('Descrição'), 'Tarifa')
    await userEvent.type(form.getByLabelText('Valor (BRL)'), '0')
    await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))
    expect(form.getByText('Informe um valor maior que zero.')).toBeInTheDocument()
    expect(adjustmentPosts(calls)).toHaveLength(0)
  })

  it('takes an amount of only spaces as not filled, not as unreadable text', async () => {
    const { calls } = renderInvoice('BRL')
    const form = await openAdjustmentForm()
    await userEvent.type(form.getByLabelText('Valor (BRL)'), '   ')
    await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))

    expect(await form.findByText('Informe um valor maior que zero.')).toBeInTheDocument()
    expect(form.queryByText('Informe um valor numérico válido.')).toBeNull()
    expect(adjustmentPosts(calls)).toHaveLength(0)
  })

  it('refuses a description over 200 characters', async () => {
    const { calls } = renderInvoice('BRL')
    const form = await openAdjustmentForm()
    await userEvent.type(form.getByLabelText('Valor (BRL)'), '5')
    // paste: typing 201 characters one by one is slow and proves nothing more.
    await userEvent.click(form.getByLabelText('Descrição'))
    await userEvent.paste('x'.repeat(201))
    await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))
    expect(
      await form.findByText('A descrição pode ter no máximo 200 caracteres.'),
    ).toBeInTheDocument()
    expect(adjustmentPosts(calls)).toHaveLength(0)
  })

  it('rejects centavos for a yen invoice and shows no decimal hint', async () => {
    const { calls } = renderInvoice('JPY')
    const form = await openAdjustmentForm()
    const amount = form.getByLabelText('Valor (JPY)')
    expect(amount.getAttribute('placeholder') ?? '').not.toContain(',')

    await userEvent.type(form.getByLabelText('Descrição'), 'Tarifa')
    await userEvent.type(amount, '10,50')
    await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))

    expect(await form.findByText(/iene não tem centavos|valor inteiro/i)).toBeInTheDocument()
    expect(adjustmentPosts(calls)).toHaveLength(0)
  })

  it.each([
    ['JPY', '10,50', 'O iene não tem centavos: informe um valor inteiro.'],
    ['BRL', '-10,1234', 'Use no máximo duas casas decimais.'],
  ] as const)('refuses %s "%s" in the words every money field uses', async (currency, typed, message) => {
    const { calls } = renderInvoice(currency)
    const form = await openAdjustmentForm()
    await userEvent.type(form.getByLabelText('Descrição'), 'Tarifa')
    await userEvent.type(form.getByLabelText(`Valor (${currency})`), typed)
    await chooseCategory(form)
    await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))

    expect(await form.findByText(message)).toBeInTheDocument()
    expect(adjustmentPosts(calls)).toHaveLength(0)
  })

  it('accepts a grouped whole yen amount and posts it as an integer', async () => {
    const { calls } = renderInvoice('JPY', {
      'POST /credit-cards/1/invoices/9/adjustments': (call) => ({
        id: 3,
        invoiceId: 9,
        ...(call.body as AdjustmentRequest),
        categoryId: null,
        categoryName: null,
        status: 'ACTIVE',
        reversedAt: null,
      }),
    })
    const form = await openAdjustmentForm()
    await userEvent.type(form.getByLabelText('Descrição'), 'Tarifa de saque')
    await userEvent.type(form.getByLabelText('Valor (JPY)'), '1.500')
    await chooseCategory(form)
    await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))

    await waitFor(() => expect(adjustmentPosts(calls)).toHaveLength(1))
    expect(adjustmentPosts(calls)[0].body).toEqual({
      kind: 'FEE',
      description: 'Tarifa de saque',
      amount: 1500,
      categoryId: 3,
    })
  })

  it.each(['0.500', '0.001', '00.500', '01.500', '0.500.000'])(
    'refuses %s for a yen invoice instead of stripping the dot into a different amount',
    async (typed) => {
      const { calls } = renderInvoice('JPY')
      const form = await openAdjustmentForm()
      await userEvent.type(form.getByLabelText('Descrição'), 'Tarifa')
      await userEvent.type(form.getByLabelText('Valor (JPY)'), typed)
      await chooseCategory(form)
      await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))

      expect(await form.findByText(/iene não tem centavos|valor inteiro|valor numérico/i)).toBeInTheDocument()
      expect(adjustmentPosts(calls)).toHaveLength(0)
    },
  )

  it.each([
    ['BRL', '1,500.00'],
    ['BRL', '1,500'],
    ['JPY', '1,500'],
  ] as const)(
    'refuses an unclear %s amount %s with the field error and no request',
    async (currency, typed) => {
      const { calls } = renderInvoice(currency)
      const form = await openAdjustmentForm()
      await userEvent.type(form.getByLabelText('Descrição'), 'Tarifa')
      await userEvent.type(form.getByLabelText(`Valor (${currency})`), typed)
      await chooseCategory(form)
      await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))

      expect(await form.findByText('Informe um valor numérico válido.')).toBeInTheDocument()
      expect(adjustmentPosts(calls)).toHaveLength(0)
    },
  )

  it.each([
    ['1.500', 1500],
    ['999.999', 999999],
    ['1.234.567', 1234567],
  ])('still posts the grouped yen amount %s as %d', async (typed, expected) => {
    const { calls } = renderInvoice('JPY', {
      'POST /credit-cards/1/invoices/9/adjustments': (call) => ({
        id: 3,
        invoiceId: 9,
        ...(call.body as AdjustmentRequest),
        status: 'ACTIVE',
        reversedAt: null,
      }),
    })
    const form = await openAdjustmentForm()
    await userEvent.type(form.getByLabelText('Descrição'), 'Tarifa')
    await userEvent.type(form.getByLabelText('Valor (JPY)'), typed)
    await chooseCategory(form)
    await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))

    await waitFor(() => expect(adjustmentPosts(calls)).toHaveLength(1))
    expect((adjustmentPosts(calls)[0].body as AdjustmentRequest).amount).toBe(expected)
  })

  it('keeps a BRL amount below one real valid', async () => {
    const { calls } = renderInvoice('BRL', {
      'POST /credit-cards/1/invoices/9/adjustments': (call) => ({
        id: 3,
        invoiceId: 9,
        ...(call.body as AdjustmentRequest),
        status: 'ACTIVE',
        reversedAt: null,
      }),
    })
    const form = await openAdjustmentForm()
    await userEvent.type(form.getByLabelText('Descrição'), 'Tarifa')
    await userEvent.type(form.getByLabelText('Valor (BRL)'), '0,50')
    await chooseCategory(form)
    await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))

    await waitFor(() => expect(adjustmentPosts(calls)).toHaveLength(1))
    expect((adjustmentPosts(calls)[0].body as AdjustmentRequest).amount).toBe(0.5)
  })

  it('shows the server problem detail in the form and keeps it open', async () => {
    renderInvoice('BRL', {
      'POST /credit-cards/1/invoices/9/adjustments': () =>
        problem(409, 'Conflito', 'A fatura está paga e não aceita novos ajustes.'),
    })
    const form = await openAdjustmentForm()
    await userEvent.type(form.getByLabelText('Descrição'), 'Tarifa')
    await userEvent.type(form.getByLabelText('Valor (BRL)'), '10')
    await chooseCategory(form)
    await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))

    const alert = await form.findByText('A fatura está paga e não aceita novos ajustes.')
    expect(alert).toHaveAttribute('role', 'alert')
    expect(screen.getByRole('dialog', { name: 'Novo ajuste' })).toBeInTheDocument()
  })
})

describe('the category of an invoice adjustment', () => {
  const okHandler: Handler = (call) => ({
    id: 3,
    invoiceId: 9,
    ...(call.body as AdjustmentRequest),
    categoryId: null,
    categoryName: null,
    status: 'ACTIVE',
    reversedAt: null,
  })
  const route = { 'POST /credit-cards/1/invoices/9/adjustments': okHandler }

  it.each([
    ['FEE', 'Tarifa'],
    ['INTEREST', 'Juros'],
    ['OTHER_DEBIT', 'Outro débito'],
  ])('requires a category for %s and does not post without one', async (_kind, label) => {
    const { calls } = renderInvoice('BRL', route)
    const form = await openAdjustmentForm()
    await userEvent.selectOptions(form.getByLabelText('Tipo'), label)
    await userEvent.type(form.getByLabelText('Descrição'), 'Cobrança')
    await userEvent.type(form.getByLabelText('Valor (BRL)'), '10')
    await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))

    expect(await form.findByText('Selecione a categoria do ajuste.')).toBeInTheDocument()
    expect(form.getByLabelText('Categoria')).toBeInvalid()
    expect(adjustmentPosts(calls)).toHaveLength(0)
  })

  it('offers only active expense categories', async () => {
    const { calls } = renderInvoice('BRL')
    const form = await openAdjustmentForm()
    await form.findByRole('option', { name: 'Tarifas' })
    expect(form.getByRole('option', { name: 'Lazer' })).toBeInTheDocument()
    expect(form.queryByRole('option', { name: 'Antiga' })).toBeNull()
    // Income categories exist in the data: they show up only if the form asks
    // for the wrong type (or for no type at all).
    expect(form.queryByRole('option', { name: 'Salário' })).toBeNull()
    expect(form.queryByRole('option', { name: 'Freelance' })).toBeNull()

    const searches = new Set(calls.filter((call) => call.path === '/categories').map((call) => call.search))
    // The form asks for expense categories only. The page itself reads the whole
    // list once, to give each line's category its dot; nothing else is asked.
    expect(searches.has('?type=EXPENSE')).toBe(true)
    for (const search of searches) {
      expect(['?type=EXPENSE', '']).toContain(search)
    }
  })

  it('posts the chosen category as a number for a debit kind', async () => {
    const { calls } = renderInvoice('BRL', route)
    const form = await openAdjustmentForm()
    await userEvent.selectOptions(form.getByLabelText('Tipo'), 'Outro débito')
    await userEvent.type(form.getByLabelText('Descrição'), 'Seguro')
    await userEvent.type(form.getByLabelText('Valor (BRL)'), '8')
    await chooseCategory(form, 'Lazer')
    await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))

    await waitFor(() => expect(adjustmentPosts(calls)).toHaveLength(1))
    expect(adjustmentPosts(calls)[0].body).toEqual({
      kind: 'OTHER_DEBIT',
      description: 'Seguro',
      amount: 8,
      categoryId: 4,
    })
  })

  it.each([
    ['CREDIT', 'Crédito'],
    ['REFUND', 'Estorno da loja'],
  ])('has no category field for %s and posts without categoryId', async (kind, label) => {
    const { calls } = renderInvoice('BRL', route)
    const form = await openAdjustmentForm()
    // A category picked for a debit must not leak into the credit.
    await chooseCategory(form)
    await userEvent.selectOptions(form.getByLabelText('Tipo'), label)
    expect(form.queryByLabelText('Categoria')).toBeNull()

    await userEvent.type(form.getByLabelText('Descrição'), 'Desconto')
    await userEvent.type(form.getByLabelText('Valor (BRL)'), '5')
    await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))

    await waitFor(() => expect(adjustmentPosts(calls)).toHaveLength(1))
    const body = adjustmentPosts(calls)[0].body as Record<string, unknown>
    expect(body).toEqual({ kind, description: 'Desconto', amount: 5 })
    expect(body).not.toHaveProperty('categoryId')
  })

  it('clears the category error when the kind changes to one that needs none', async () => {
    renderInvoice('BRL', route)
    const form = await openAdjustmentForm()
    await userEvent.click(form.getByRole('button', { name: 'Registrar ajuste' }))
    expect(await form.findByText('Selecione a categoria do ajuste.')).toBeInTheDocument()

    await userEvent.selectOptions(form.getByLabelText('Tipo'), 'Crédito')
    expect(form.queryByText('Selecione a categoria do ajuste.')).toBeNull()

    // Back to a debit: the field returns clean, the error only on the next submit.
    await userEvent.selectOptions(form.getByLabelText('Tipo'), 'Juros')
    expect(form.getByLabelText('Categoria')).not.toBeInvalid()
    expect(form.queryByText('Selecione a categoria do ajuste.')).toBeNull()
  })
})

describe('reversing an invoice adjustment', () => {
  function reverseHandlers(state: ReturnType<typeof invoiceState>['state']) {
    return {
      'POST /credit-cards/1/invoices/9/adjustments/2/reverse': () => {
        state.adjustments = state.adjustments.map((line) =>
          line.id === 2 ? { ...line, status: 'REVERSED' as const, reversedAt: '2031-03-12T10:00:00Z' } : line,
        )
        state.adjustmentsNet = 0
        return json({ id: 2, status: 'REVERSED' })
      },
    }
  }

  function renderReversible() {
    const { detail, state } = invoiceState('BRL', [adjustmentLine({})])
    const calls = stubApi({
      'GET /credit-cards/1': () => cardOf('BRL'),
      'GET /credit-cards/1/invoices/9': () => detail(),
      ...reverseHandlers(state),
    })
    renderWithProviders(
      <Routes>
        <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
      </Routes>,
      '/credit-cards/1/invoices/9',
    )
    return calls
  }

  it('offers the reversal only for active adjustments', async () => {
    const { detail } = invoiceState('BRL', [
      adjustmentLine({ id: 2, description: 'Anuidade' }),
      adjustmentLine({ id: 3, description: 'Juros antigos', status: 'REVERSED' }),
    ])
    stubApi({
      'GET /credit-cards/1': () => cardOf('BRL'),
      'GET /credit-cards/1/invoices/9': () => detail(),
    })
    renderWithProviders(
      <Routes>
        <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
      </Routes>,
      '/credit-cards/1/invoices/9',
    )
    expect(
      await screen.findByRole('button', { name: 'Estornar ajuste Anuidade' }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Estornar ajuste Juros antigos' })).toBeNull()
  })

  it('keeps the table valid: every row covers exactly the columns of the header', async () => {
    renderReversible()
    const lines = within(await screen.findByRole('region', { name: 'Lançamentos' }))
    const headers = lines.getAllByRole('columnheader')
    expect(headers.some((header) => header.textContent === 'Ações')).toBe(true)
    for (const row of lines.getAllByRole('row').slice(1)) {
      // An adjustment has no purchase date: one cell less, its description spans two.
      const adjustment = row.classList.contains('cc-row-adjustment')
      const cells = within(row).getAllByRole('cell') as HTMLTableCellElement[]
      expect(cells).toHaveLength(adjustment ? headers.length - 1 : headers.length)
      expect(cells[0].colSpan).toBe(adjustment ? 2 : 1)
      expect(cells.reduce((columns, cell) => columns + cell.colSpan, 0)).toBe(headers.length)
    }
  })

  it('does nothing when the confirmation is cancelled', async () => {
    const calls = renderReversible()
    await userEvent.click(await screen.findByRole('button', { name: 'Estornar ajuste Anuidade' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Estornar ajuste' }))
    await userEvent.click(dialog.getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('dialog', { name: 'Estornar ajuste' })).toBeNull()
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0)
  })

  it('posts the reversal on confirm and shows what the API returns afterwards', async () => {
    const calls = renderReversible()
    await userEvent.click(await screen.findByRole('button', { name: 'Estornar ajuste Anuidade' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Estornar ajuste' }))
    await userEvent.click(dialog.getByRole('button', { name: 'Estornar' }))

    await waitFor(() =>
      expect(
        calls.filter((call) => call.path === '/credit-cards/1/invoices/9/adjustments/2/reverse'),
      ).toHaveLength(1),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Estornar ajuste' })).toBeNull())

    const lines = within(screen.getByRole('region', { name: 'Lançamentos' }))
    const row = await lines.findByRole('row', { name: /Anuidade.*Estornado/ })
    expect(row).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Estornar ajuste Anuidade' })).toBeNull()
    // The refreshed net total is the server's, not a local subtraction.
    const summary = within(screen.getByRole('region', { name: 'Resumo da fatura' }))
    await waitFor(() => expect(summary.getByText('Ajustes').nextElementSibling?.textContent).toMatch(/0,00/))
  })

  it('shows the server problem detail inside the dialog and keeps it open', async () => {
    const { detail } = invoiceState('BRL', [adjustmentLine({})])
    stubApi({
      'GET /credit-cards/1': () => cardOf('BRL'),
      'GET /credit-cards/1/invoices/9': () => detail(),
      'POST /credit-cards/1/invoices/9/adjustments/2/reverse': () =>
        problem(409, 'Conflito', 'Este ajuste já foi estornado.'),
    })
    renderWithProviders(
      <Routes>
        <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
      </Routes>,
      '/credit-cards/1/invoices/9',
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Estornar ajuste Anuidade' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Estornar ajuste' }))
    await userEvent.click(dialog.getByRole('button', { name: 'Estornar' }))

    expect(await dialog.findByText('Este ajuste já foi estornado.')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Estornar ajuste' })).toBeInTheDocument()
  })

  it('forgets the refusal once the dialog is cancelled and reopened', async () => {
    const { detail } = invoiceState('BRL', [adjustmentLine({})])
    stubApi({
      'GET /credit-cards/1': () => cardOf('BRL'),
      'GET /credit-cards/1/invoices/9': () => detail(),
      'POST /credit-cards/1/invoices/9/adjustments/2/reverse': () =>
        problem(409, 'Conflito', 'Este ajuste já foi estornado.'),
    })
    renderWithProviders(
      <Routes>
        <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
      </Routes>,
      '/credit-cards/1/invoices/9',
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Estornar ajuste Anuidade' }))
    const first = within(screen.getByRole('dialog', { name: 'Estornar ajuste' }))
    await userEvent.click(first.getByRole('button', { name: 'Estornar' }))
    await first.findByText('Este ajuste já foi estornado.')
    await userEvent.click(first.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('dialog', { name: 'Estornar ajuste' })).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Estornar ajuste Anuidade' }))
    const second = within(screen.getByRole('dialog', { name: 'Estornar ajuste' }))
    expect(second.queryByText('Este ajuste já foi estornado.')).toBeNull()
    expect(second.getByText(/Estornar o ajuste "Anuidade"\?/)).toBeInTheDocument()
  })

  it('forgets a refused payment reversal once the dialog is cancelled and reopened', async () => {
    const { detail } = invoiceState('BRL', [])
    const base = detail()
    stubApi({
      'GET /credit-cards/1': () => cardOf('BRL'),
      'GET /credit-cards/1/invoices/9': () => ({
        ...base,
        payments: [
          {
            id: 7,
            paidOn: '2031-03-12',
            accountName: 'Conta corrente',
            amount: 100,
            status: 'COMPLETED',
          },
        ],
      }),
      'POST /credit-cards/1/invoices/9/payments/7/reverse': () =>
        problem(409, 'Conflito', 'Este pagamento já foi estornado.'),
    })
    renderWithProviders(
      <Routes>
        <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
      </Routes>,
      '/credit-cards/1/invoices/9',
    )
    await userEvent.click(await screen.findByRole('button', { name: /Estornar pagamento de/ }))
    const first = within(screen.getByRole('dialog', { name: 'Estornar pagamento' }))
    await userEvent.click(first.getByRole('button', { name: 'Estornar' }))
    await first.findByText('Este pagamento já foi estornado.')
    await userEvent.click(first.getByRole('button', { name: 'Cancelar' }))

    await userEvent.click(screen.getByRole('button', { name: /Estornar pagamento de/ }))
    const second = within(screen.getByRole('dialog', { name: 'Estornar pagamento' }))
    expect(second.queryByText('Este pagamento já foi estornado.')).toBeNull()
  })
})

/* ---------- card page: delete ---------- */

describe('deleting a credit card', () => {
  const purchasesPage = { content: [], page: 0, size: 10, totalElements: 0, totalPages: 0 }

  /**
   * Once a DELETE succeeds the card is gone: every GET under /credit-cards/1
   * answers 404, as the real API does. `gone` records that moment.
   */
  function renderCard(deleteHandler: Handler, history: string[] = ['/credit-cards/1']) {
    let gone = false
    const ifPresent =
      (body: () => unknown): Handler =>
      () =>
        gone ? problem(404, 'Não encontrado', 'Cartão não encontrado.') : body()
    const calls = stubApi({
      'GET /credit-cards/1': ifPresent(() => cardOf('BRL')),
      'GET /credit-cards/1/invoices': ifPresent(() => []),
      'GET /credit-cards/1/purchases': ifPresent(() => purchasesPage),
      'GET /credit-cards': () => [],
      'DELETE /credit-cards/1': (call) => {
        const result = deleteHandler(call)
        if (!(result instanceof Response) || result.ok) {
          gone = true
        }
        return result
      },
    })
    renderWithProviders(
      <Routes>
        <Route path="/credit-cards" element={<CardListStub />} />
        <Route path="/credit-cards/:cardId" element={<CreditCardDetailPage />} />
      </Routes>,
      history,
    )
    return calls
  }

  /** "Excluir cartão" now lives in the "Mais ações" menu, as a menu item. */
  async function askToDelete() {
    await userEvent.click(await screen.findByRole('button', { name: 'Mais ações' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Excluir cartão' }))
    return within(screen.getByRole('dialog', { name: 'Excluir cartão' }))
  }

  it('does nothing when the confirmation is cancelled', async () => {
    const calls = renderCard(() => new Response(null, { status: 204 }))
    const dialog = await askToDelete()
    await userEvent.click(dialog.getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('dialog', { name: 'Excluir cartão' })).toBeNull()
    expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(0)
  })

  it('shows the refusal inside the dialog, stays open and does not navigate', async () => {
    const calls = renderCard(() =>
      problem(409, 'Conflito', 'O cartão possui compras e não pode ser excluído. Arquive-o.'),
    )
    const dialog = await askToDelete()
    await userEvent.click(dialog.getByRole('button', { name: 'Excluir' }))

    expect(
      await dialog.findByText('O cartão possui compras e não pode ser excluído. Arquive-o.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Excluir cartão' })).toBeInTheDocument()
    expect(screen.queryByText('Lista de cartões')).toBeNull()
    expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(1)
  })

  it('forgets the refusal once the dialog is cancelled', async () => {
    renderCard(() => problem(409, 'Conflito', 'O cartão possui compras.'))
    const first = await askToDelete()
    await userEvent.click(first.getByRole('button', { name: 'Excluir' }))
    await first.findByText('O cartão possui compras.')
    await userEvent.click(first.getByRole('button', { name: 'Cancelar' }))

    const second = await askToDelete()
    expect(second.queryByText('O cartão possui compras.')).toBeNull()
  })

  it('navigates to the card list after a successful delete', async () => {
    const calls = renderCard(() => new Response(null, { status: 204 }))
    const dialog = await askToDelete()
    await userEvent.click(dialog.getByRole('button', { name: 'Excluir' }))

    expect(await screen.findByText('Lista de cartões')).toBeInTheDocument()
    expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(1)
  })

  it('never requests the deleted card again and shows no error before leaving', async () => {
    const calls = renderCard(() => new Response(null, { status: 204 }))
    const dialog = await askToDelete()
    await userEvent.click(dialog.getByRole('button', { name: 'Excluir' }))
    expect(await screen.findByText('Lista de cartões')).toBeInTheDocument()
    // Let any stray refetch (they are async) land before asserting.
    await new Promise((resolve) => setTimeout(resolve, 50))

    const deleteIndex = calls.findIndex((call) => call.method === 'DELETE')
    expect(deleteIndex).toBeGreaterThan(-1)
    const after = calls.slice(deleteIndex + 1)
    expect(after.filter((call) => /^\/credit-cards\/1(\/|$)/.test(call.path))).toEqual([])
    expect(screen.queryByText('Cartão não encontrado.')).toBeNull()
  })

  it('replaces the card page in history, so Back cannot return to the deleted card', async () => {
    renderCard(() => new Response(null, { status: 204 }), ['/credit-cards', '/credit-cards/1'])
    const dialog = await askToDelete()
    await userEvent.click(dialog.getByRole('button', { name: 'Excluir' }))
    await screen.findByText('Lista de cartões')

    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))
    // Back lands on the entry below the card page: still the list, not the card.
    expect(screen.getByText('Lista de cartões')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Mais ações' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Excluir cartão' })).toBeNull()
  })

  /**
   * Holds a successful delete between the hook-level callbacks and the
   * mutate-level one (where the page navigates): the MutationCache's onSettled
   * runs exactly there. The client is the one the page was mounted with.
   */
  function holdBeforeLeaving(client: QueryClient) {
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const reached = vi.fn(() => held)
    client.getMutationCache().config.onSettled = reached
    return { reached, release: () => release() }
  }

  function cardRequestsAfterDelete(calls: Call[]) {
    const deleteIndex = calls.findIndex((call) => call.method === 'DELETE')
    return calls
      .slice(deleteIndex + 1)
      .map((call) => call.path)
      .filter((path) => /^\/credit-cards\/1(\/|$)/.test(path))
  }

  function cachedUnderCard(client: QueryClient) {
    return client
      .getQueryCache()
      .findAll({ queryKey: ['credit-cards', 1] })
      .map((query) => query.queryKey)
  }

  it('asks nothing about the card when the page renders again before it leaves', async () => {
    const mount = vi.spyOn(QueryClient.prototype, 'mount')
    const calls = renderCard(() => new Response(null, { status: 204 }))
    const dialog = await askToDelete()
    const client = mount.mock.contexts[0] as QueryClient
    // Cache nothing on screen reads, such as an invoice opened earlier.
    client.setQueryData(['credit-cards', 1, 'invoices', 9], {})
    const leaving = holdBeforeLeaving(client)
    await userEvent.click(dialog.getByRole('button', { name: 'Excluir' }))
    await waitFor(() => expect(leaving.reached).toHaveBeenCalled())

    // The mutation's own deferred notification may have rendered the page by
    // now; a state change of the page renders it again for certain.
    expect(cardRequestsAfterDelete(calls)).toEqual([])
    fireEvent.click(screen.getAllByRole('button', { name: 'Nova compra' })[0])
    expect(cardRequestsAfterDelete(calls)).toEqual([])
    expect(screen.getByRole('heading', { name: 'Cartão Viagem' })).toBeInTheDocument()

    leaving.release()
    expect(await screen.findByText('Lista de cartões')).toBeInTheDocument()
    await waitFor(() => expect(cachedUnderCard(client)).toEqual([]))
    expect(cardRequestsAfterDelete(calls)).toEqual([])
  })

  it('ignores a card request still in flight when the delete succeeds', async () => {
    const mount = vi.spyOn(QueryClient.prototype, 'mount')
    renderCard(() => new Response(null, { status: 204 }))
    const dialog = await askToDelete()
    const client = mount.mock.contexts[0] as QueryClient

    // A refetch of the invoices that only answers (404) after the DELETE.
    const api = fetch
    let answer = () => {}
    const late = new Promise<Response>((resolve) => {
      answer = () => resolve(problem(404, 'Não encontrado', 'Cartão não encontrado.'))
    })
    const held = vi.fn(() => late)
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/credit-cards/1/invoices') ? held() : api(input, init),
    )
    void client.refetchQueries({ queryKey: ['credit-cards', 1, 'invoices'] })
    await waitFor(() => expect(held).toHaveBeenCalled())

    const leaving = holdBeforeLeaving(client)
    await userEvent.click(dialog.getByRole('button', { name: 'Excluir' }))
    await waitFor(() => expect(leaving.reached).toHaveBeenCalled())
    await act(async () => {
      answer()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(screen.queryByText('Cartão não encontrado.')).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: 'Nova compra' })[0])
    expect(screen.queryByText('Cartão não encontrado.')).toBeNull()

    leaving.release()
    expect(await screen.findByText('Lista de cartões')).toBeInTheDocument()
  })
})
