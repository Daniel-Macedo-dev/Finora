import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import GoalsPage from './GoalsPage'
import type { Goal } from './types'
import type { CurrencyCode } from '../../lib/money'

/**
 * Goal amounts are typed in the goal's own currency: the create form follows the
 * chosen currency (the base one by default), edit and contribution follow the
 * goal's, and a yen amount with centavos is refused rather than rounded.
 */

const YEN_MESSAGE = 'O iene não tem centavos: informe um valor inteiro.'

function goal(currency: CurrencyCode, amounts: { target: number; current: number }): Goal {
  return {
    id: 1,
    name: 'Viagem',
    currency,
    targetAmount: amounts.target,
    currentAmount: amounts.current,
    remainingAmount: amounts.target - amounts.current,
    percentAchieved: 25,
    targetDate: null,
    status: 'IN_PROGRESS',
    suggestedMonthlyContribution: null,
    version: 0,
  }
}

function settings(baseCurrency: CurrencyCode) {
  return {
    baseCurrency,
    baseCurrencyChangeable: true,
    minimumCashBuffer: 0,
    maxInstallmentCommitmentRatio: 0.3,
    monthlyOpportunityRate: 0.01,
    budgetWarningThreshold: 80,
  }
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function mockApi(baseCurrency: CurrencyCode, item: Goal) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'POST' || init?.method === 'PUT') return json({})
    if (url.includes('/settings')) return json(settings(baseCurrency))
    return json([item])
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function writes(fetchMock: ReturnType<typeof mockApi>) {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST' || init?.method === 'PUT')
}

function bodyOf(call: Parameters<ReturnType<typeof mockApi>>) {
  return JSON.parse(String(call[1]?.body))
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function openCreate() {
  await userEvent.click(await screen.findByRole('button', { name: 'Nova meta' }))
  return screen.findByRole('dialog', { name: 'Nova meta' })
}

async function openEdit() {
  await userEvent.click(await screen.findByRole('button', { name: 'Editar Viagem' }))
  return screen.findByRole('dialog', { name: 'Editar meta' })
}

async function openContribute() {
  await userEvent.click(await screen.findByRole('button', { name: 'Registrar aporte em Viagem' }))
  return screen.findByRole('dialog', { name: /Registrar aporte/ })
}

const BRL_GOAL = goal('BRL', { target: 5000, current: 0 })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('goal create form', () => {
  it('defaults to the base currency from /settings and sends 12,34 as 12.34', async () => {
    const fetchMock = mockApi('USD', BRL_GOAL)
    renderPage()
    const dialog = await openCreate()

    const select = within(dialog).getByLabelText('Moeda')
    await waitFor(() => expect(select).toHaveValue('USD'))
    expect(within(dialog).getByLabelText('Valor alvo (USD)')).toHaveAttribute('placeholder', '0,00')
    expect(within(dialog).getByLabelText('Valor atual (USD)')).toBeInTheDocument()

    await userEvent.type(within(dialog).getByLabelText('Nome da meta'), 'Carro')
    await userEvent.type(within(dialog).getByLabelText('Valor alvo (USD)'), '12,34')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Criar meta' }))

    const calls = writes(fetchMock)
    expect(calls).toHaveLength(1)
    expect(bodyOf(calls[0])).toMatchObject({ name: 'Carro', targetAmount: 12.34, currency: 'USD' })
  })

  it('follows the chosen currency in the labels and in the request', async () => {
    const fetchMock = mockApi('USD', BRL_GOAL)
    renderPage()
    const dialog = await openCreate()
    const select = within(dialog).getByLabelText('Moeda')
    await waitFor(() => expect(select).toHaveValue('USD'))

    await userEvent.selectOptions(select, 'JPY')
    expect(within(dialog).getByLabelText('Valor alvo (JPY)')).toHaveAttribute('placeholder', '0')
    expect(within(dialog).getByLabelText('Valor atual (JPY)')).toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Valor alvo (USD)')).not.toBeInTheDocument()

    await userEvent.type(within(dialog).getByLabelText('Nome da meta'), 'Japão')
    await userEvent.type(within(dialog).getByLabelText('Valor alvo (JPY)'), '1.500')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Criar meta' }))

    const calls = writes(fetchMock)
    expect(calls).toHaveLength(1)
    expect(bodyOf(calls[0])).toMatchObject({ targetAmount: 1500, currency: 'JPY' })
  })

  it('refuses 0,5 yen with the yen message and sends no request', async () => {
    const fetchMock = mockApi('JPY', BRL_GOAL)
    renderPage()
    const dialog = await openCreate()
    await waitFor(() => expect(within(dialog).getByLabelText('Moeda')).toHaveValue('JPY'))

    await userEvent.type(within(dialog).getByLabelText('Nome da meta'), 'Japão')
    await userEvent.type(within(dialog).getByLabelText('Valor alvo (JPY)'), '0,5')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Criar meta' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(YEN_MESSAGE)
    expect(writes(fetchMock)).toHaveLength(0)
  })

  it('refuses a fractional yen current amount as well', async () => {
    const fetchMock = mockApi('JPY', BRL_GOAL)
    renderPage()
    const dialog = await openCreate()
    await waitFor(() => expect(within(dialog).getByLabelText('Moeda')).toHaveValue('JPY'))

    await userEvent.type(within(dialog).getByLabelText('Nome da meta'), 'Japão')
    await userEvent.type(within(dialog).getByLabelText('Valor alvo (JPY)'), '5000')
    await userEvent.type(within(dialog).getByLabelText('Valor atual (JPY)'), '10,5')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Criar meta' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(YEN_MESSAGE)
    expect(writes(fetchMock)).toHaveLength(0)
  })
})

describe('goal current amount', () => {
  const INVALID = 'Informe um valor numérico válido.'
  const NEGATIVE = 'O valor atual não pode ser negativo.'

  async function createWithCurrent(currency: 'BRL' | 'JPY', current: string) {
    const fetchMock = mockApi(currency, BRL_GOAL)
    renderPage()
    const dialog = await openCreate()
    await waitFor(() => expect(within(dialog).getByLabelText('Moeda')).toHaveValue(currency))

    await userEvent.type(within(dialog).getByLabelText('Nome da meta'), 'Carro')
    await userEvent.type(within(dialog).getByLabelText(`Valor alvo (${currency})`), '5000')
    await userEvent.type(within(dialog).getByLabelText(`Valor atual (${currency})`), current)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Criar meta' }))
    return { dialog, fetchMock }
  }

  it.each([
    ['BRL', 'abc', INVALID],
    ['BRL', '1,500', INVALID],
    ['BRL', '1,500.00', INVALID],
    ['BRL', '-5', NEGATIVE],
    ['BRL', '-1.000', NEGATIVE],
    ['JPY', '1,500', INVALID],
    ['JPY', '01.500', INVALID],
    ['JPY', 'abc', INVALID],
    ['JPY', '-1.500', NEGATIVE],
    ['JPY', '0.500', YEN_MESSAGE],
  ] as const)('refuses the %s current amount "%s" with "%s"', async (currency, typed, message) => {
    const { dialog, fetchMock } = await createWithCurrent(currency, typed)

    expect(within(dialog).getByRole('alert')).toHaveTextContent(message)
    expect(writes(fetchMock)).toHaveLength(0)
  })

  it('takes a current amount of only spaces as not filled: zero', async () => {
    const { fetchMock } = await createWithCurrent('BRL', '   ')

    const calls = writes(fetchMock)
    expect(calls).toHaveLength(1)
    expect(bodyOf(calls[0])).toMatchObject({ currentAmount: 0 })
  })

  it('sends 1.500 yen as 1500', async () => {
    const { fetchMock } = await createWithCurrent('JPY', '1.500')

    const calls = writes(fetchMock)
    expect(calls).toHaveLength(1)
    expect(bodyOf(calls[0])).toMatchObject({ currentAmount: 1500 })
  })
})

describe('goal edit form', () => {
  it('has no currency selector and pre-fills a yen goal without centavos', async () => {
    mockApi('BRL', goal('JPY', { target: 500000, current: 1500 }))
    renderPage()
    const dialog = await openEdit()

    expect(within(dialog).queryByLabelText('Moeda')).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText('Valor alvo (JPY)')).toHaveValue('500000')
    expect(within(dialog).getByLabelText('Valor atual (JPY)')).toHaveValue('1500')
  })

  it('never rounds a stored yen amount with centavos, and refuses it on save', async () => {
    const fetchMock = mockApi('JPY', goal('JPY', { target: 500000.5, current: 100.5 }))
    renderPage()
    const dialog = await openEdit()

    expect(within(dialog).getByLabelText('Valor alvo (JPY)')).toHaveValue('500000,50')
    expect(within(dialog).getByLabelText('Valor atual (JPY)')).toHaveValue('100,50')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(YEN_MESSAGE)
    expect(writes(fetchMock)).toHaveLength(0)
  })

  it.each([
    ['Valor alvo (USD)', 'target'],
    ['Valor atual (USD)', 'current'],
  ])('refuses more than two decimals in %s, in the shared words', async (label) => {
    const fetchMock = mockApi('USD', goal('USD', { target: 5000, current: 1250.5 }))
    renderPage()
    const dialog = await openEdit()
    const field = within(dialog).getByLabelText(label)
    await userEvent.clear(field)
    await userEvent.type(field, '10,1234')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Use no máximo duas casas decimais.',
    )
    expect(writes(fetchMock)).toHaveLength(0)
  })

  it('refuses more than two decimals in a contribution, in the shared words', async () => {
    const fetchMock = mockApi('USD', goal('USD', { target: 5000, current: 0 }))
    renderPage()
    const dialog = await openContribute()
    await userEvent.type(within(dialog).getByRole('textbox'), '10,1234')
    await userEvent.keyboard('{Enter}')

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Use no máximo duas casas decimais.',
    )
    expect(writes(fetchMock)).toHaveLength(0)
  })

  it('pre-fills a dollar goal with two decimals and sends no currency on update', async () => {
    const fetchMock = mockApi('USD', goal('USD', { target: 5000, current: 1250.5 }))
    renderPage()
    const dialog = await openEdit()

    expect(within(dialog).getByLabelText('Valor atual (USD)')).toHaveValue('1250,50')
    const target = within(dialog).getByLabelText('Valor alvo (USD)')
    await userEvent.clear(target)
    await userEvent.type(target, '12,34')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }))

    const calls = writes(fetchMock)
    expect(calls).toHaveLength(1)
    expect(calls[0][1]?.method).toBe('PUT')
    const body = bodyOf(calls[0])
    expect(body.targetAmount).toBe(12.34)
    expect(body).not.toHaveProperty('currency')
  })

  it('refuses a fractional yen target on update without any request', async () => {
    const fetchMock = mockApi('JPY', goal('JPY', { target: 500000, current: 1500 }))
    renderPage()
    const dialog = await openEdit()
    const target = within(dialog).getByLabelText('Valor alvo (JPY)')
    await userEvent.clear(target)
    await userEvent.type(target, '0,5')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(YEN_MESSAGE)
    expect(writes(fetchMock)).toHaveLength(0)
  })
})

describe('goal amounts that are not amounts', () => {
  it.each([
    ['1,500', 'Informe um valor numérico válido.'],
    ['   ', 'Informe um valor alvo maior que zero.'],
  ])('answers the target "%s" with "%s"', async (typed, message) => {
    const fetchMock = mockApi('USD', BRL_GOAL)
    renderPage()
    const dialog = await openCreate()
    await waitFor(() => expect(within(dialog).getByLabelText('Moeda')).toHaveValue('USD'))

    await userEvent.type(within(dialog).getByLabelText('Nome da meta'), 'Carro')
    await userEvent.type(within(dialog).getByLabelText('Valor alvo (USD)'), typed)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Criar meta' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(message)
    expect(writes(fetchMock)).toHaveLength(0)
  })

  it.each([
    ['1,500', 'Informe um valor numérico válido.'],
    ['   ', 'Informe um valor diferente de zero (negativo para retirar).'],
  ])('answers the contribution "%s" with "%s"', async (typed, message) => {
    const fetchMock = mockApi('USD', goal('USD', { target: 5000, current: 0 }))
    renderPage()
    const dialog = await openContribute()

    await userEvent.type(within(dialog).getByLabelText('Valor do aporte (USD)'), typed)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Registrar' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(message)
    expect(writes(fetchMock)).toHaveLength(0)
  })
})

describe('goal contribution dialog', () => {
  it('names the goal currency and sends 12,34 as 12.34', async () => {
    const fetchMock = mockApi('BRL', goal('USD', { target: 5000, current: 100 }))
    renderPage()
    const dialog = await openContribute()

    const field = within(dialog).getByLabelText('Valor do aporte (USD)')
    expect(field).toHaveAttribute('placeholder', '0,00')
    await userEvent.type(field, '12,34')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Registrar' }))

    const calls = writes(fetchMock)
    expect(calls).toHaveLength(1)
    expect(String(calls[0][0])).toContain('/goals/1/contributions')
    expect(bodyOf(calls[0])).toEqual({ amount: 12.34 })
  })

  it('sends 1.500 as 1500 yen', async () => {
    const fetchMock = mockApi('BRL', goal('JPY', { target: 500000, current: 100 }))
    renderPage()
    const dialog = await openContribute()

    const field = within(dialog).getByLabelText('Valor do aporte (JPY)')
    expect(field).toHaveAttribute('placeholder', '0')
    await userEvent.type(field, '1.500')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Registrar' }))

    expect(bodyOf(writes(fetchMock)[0])).toEqual({ amount: 1500 })
  })

  it('refuses 0,5 yen with the yen message and sends no request', async () => {
    const fetchMock = mockApi('BRL', goal('JPY', { target: 500000, current: 100 }))
    renderPage()
    const dialog = await openContribute()

    await userEvent.type(within(dialog).getByLabelText('Valor do aporte (JPY)'), '0,5')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Registrar' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(YEN_MESSAGE)
    expect(writes(fetchMock)).toHaveLength(0)
  })
})
