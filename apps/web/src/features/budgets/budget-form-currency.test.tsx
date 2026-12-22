import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import BudgetsPage from './BudgetsPage'
import type { BudgetSummary } from './types'
import { currentMonth } from '../../lib/month'
import { emptyTotals, type CurrencyCode } from '../../lib/money'

/**
 * The budget limit is typed in the budget's own currency, which is always the
 * user's base currency: the label names it, the parser follows it, and a yen
 * limit with centavos is refused instead of being rounded.
 */

const YEN_MESSAGE = 'O iene não tem centavos: informe um valor inteiro.'

function summary(currency: CurrencyCode, limitAmount: number): BudgetSummary {
  return {
    month: currentMonth(),
    baseCurrency: currency,
    totalLimit: limitAmount,
    totalConsumed: 0,
    consumedTotals: emptyTotals(currency),
    totalRemaining: limitAmount,
    percentUsed: 0,
    exceededCount: 0,
    warningCount: 0,
    incompleteCount: 0,
    budgets: [
      {
        id: 3,
        month: currentMonth(),
        category: { id: 1, name: 'Alimentação', type: 'EXPENSE' },
        limitAmount,
        currency,
        consumedAmount: 0,
        consumedTotals: emptyTotals(currency),
        remainingAmount: limitAmount,
        percentUsed: 0,
        status: 'HEALTHY',
        version: 1,
      },
    ],
  }
}

const CATEGORIES = [
  { id: 1, name: 'Alimentação', type: 'EXPENSE', active: true },
  { id: 2, name: 'Lazer', type: 'EXPENSE', active: true },
]

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function mockApi(currency: CurrencyCode, limitAmount: number) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'POST' || init?.method === 'PUT') return json({})
    if (url.includes('/categories')) return json(CATEGORIES)
    if (url.includes('/budgets')) return json(summary(currency, limitAmount))
    return json([])
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function writes(fetchMock: ReturnType<typeof mockApi>) {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST' || init?.method === 'PUT')
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BudgetsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function openCreate() {
  await userEvent.click(await screen.findByRole('button', { name: 'Novo orçamento' }))
  const dialog = await screen.findByRole('dialog', { name: 'Novo orçamento' })
  await userEvent.selectOptions(within(dialog).getByLabelText('Categoria'), 'Lazer')
  return dialog
}

async function openEdit() {
  await userEvent.click(
    await screen.findByRole('button', { name: 'Editar orçamento de Alimentação' }),
  )
  return screen.findByRole('dialog', { name: /Editar orçamento/ })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('budget create form', () => {
  it('names the base currency and sends 12,34 as 12.34', async () => {
    const fetchMock = mockApi('USD', 500)
    renderPage()
    const dialog = await openCreate()

    const field = within(dialog).getByLabelText('Limite mensal (USD)')
    expect(field).toHaveAttribute('placeholder', '0,00')
    await userEvent.type(field, '12,34')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Criar orçamento' }))

    const [, init] = writes(fetchMock)[0]
    expect(init?.method).toBe('POST')
    expect(JSON.parse(String(init?.body))).toMatchObject({ categoryId: 2, limitAmount: 12.34 })
  })

  it('never labels the limit as reais for a dollar user', async () => {
    mockApi('USD', 500)
    renderPage()
    const dialog = await openCreate()
    expect(within(dialog).queryByLabelText('Limite mensal (R$)')).not.toBeInTheDocument()
  })

  it('sends 1.500 as 1500 yen with a whole-number placeholder', async () => {
    const fetchMock = mockApi('JPY', 80000)
    renderPage()
    const dialog = await openCreate()

    const field = within(dialog).getByLabelText('Limite mensal (JPY)')
    expect(field).toHaveAttribute('placeholder', '0')
    await userEvent.type(field, '1.500')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Criar orçamento' }))

    const [, init] = writes(fetchMock)[0]
    expect(JSON.parse(String(init?.body))).toMatchObject({ categoryId: 2, limitAmount: 1500 })
  })

  it('refuses 0,5 yen with the yen message and sends no request', async () => {
    const fetchMock = mockApi('JPY', 80000)
    renderPage()
    const dialog = await openCreate()

    await userEvent.type(within(dialog).getByLabelText('Limite mensal (JPY)'), '0,5')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Criar orçamento' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(YEN_MESSAGE)
    expect(writes(fetchMock)).toHaveLength(0)
  })
})

describe('budget limit that is not an amount', () => {
  it.each([
    ['1,500', 'Informe um valor numérico válido.'],
    ['   ', 'Informe um limite maior que zero.'],
  ])('answers "%s" with "%s" and sends nothing', async (typed, message) => {
    const fetchMock = mockApi('USD', 500)
    renderPage()
    const dialog = await openCreate()

    await userEvent.type(within(dialog).getByLabelText('Limite mensal (USD)'), typed)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Criar orçamento' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(message)
    expect(writes(fetchMock)).toHaveLength(0)
  })
})

describe('budget edit form', () => {
  it('pre-fills a yen limit without centavos', async () => {
    mockApi('JPY', 1500)
    renderPage()
    const dialog = await openEdit()
    const field = within(dialog).getByLabelText('Limite mensal (JPY)')
    expect(field).toHaveValue('1500')
  })

  it.each([
    ['JPY', 100.5, '100,50'],
    ['BRL', 1.005, '1,005'],
  ] as const)('never rounds a stored %s limit of %s in the field', async (currency, stored, shown) => {
    const fetchMock = mockApi(currency, stored)
    renderPage()
    const dialog = await openEdit()
    expect(within(dialog).getByLabelText(`Limite mensal (${currency})`)).toHaveValue(shown)

    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }))

    expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
    expect(writes(fetchMock)).toHaveLength(0)
  })

  it('refuses a limit with more than two decimals in the shared words', async () => {
    const fetchMock = mockApi('USD', 1250.5)
    renderPage()
    const dialog = await openEdit()
    const field = within(dialog).getByLabelText('Limite mensal (USD)')
    await userEvent.clear(field)
    await userEvent.type(field, '10,1234')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Use no máximo duas casas decimais.',
    )
    expect(writes(fetchMock)).toHaveLength(0)
  })

  it('pre-fills a dollar limit with two decimals', async () => {
    mockApi('USD', 1250.5)
    renderPage()
    const dialog = await openEdit()
    expect(within(dialog).getByLabelText('Limite mensal (USD)')).toHaveValue('1250,50')
  })

  it('refuses a fractional yen limit on update without any request', async () => {
    const fetchMock = mockApi('JPY', 1500)
    renderPage()
    const dialog = await openEdit()
    const field = within(dialog).getByLabelText('Limite mensal (JPY)')
    await userEvent.clear(field)
    await userEvent.type(field, '0,5')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(YEN_MESSAGE)
    expect(writes(fetchMock)).toHaveLength(0)
  })

  it('sends a dollar edit as a decimal number', async () => {
    const fetchMock = mockApi('USD', 1250.5)
    renderPage()
    const dialog = await openEdit()
    const field = within(dialog).getByLabelText('Limite mensal (USD)')
    await userEvent.clear(field)
    await userEvent.type(field, '12,34')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }))

    const [, init] = writes(fetchMock)[0]
    expect(init?.method).toBe('PUT')
    expect(JSON.parse(String(init?.body))).toMatchObject({ limitAmount: 12.34 })
  })
})
