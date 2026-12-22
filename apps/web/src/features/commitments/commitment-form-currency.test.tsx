import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import CommitmentForm from './CommitmentForm'
import type { Commitment, CommitmentRequest } from './types'

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

const CATEGORIES = [
  { id: 1, name: 'Assinaturas', type: 'EXPENSE', active: true, isDefault: true },
]

function account(id: number, name: string, currency: string) {
  return {
    id,
    name,
    type: 'CHECKING',
    currency,
    openingBalance: 0,
    currentBalance: 100,
    archived: false,
    displayOrder: 0,
  }
}

const ACCOUNTS = [account(10, 'Conta Real', 'BRL'), account(11, 'Conta Dólar', 'USD')]
const CARDS = [
  { id: 20, name: 'Cartão Real', currency: 'BRL', archived: false },
  { id: 21, name: 'Cartão Iene', currency: 'JPY', archived: false },
]

/** A /settings response the test releases (or fails) itself, so "pending" is observable. */
function deferredSettings() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((done) => {
    resolve = done
  })
  return {
    promise,
    resolveWith: (baseCurrency: string) =>
      resolve(jsonResponse({ baseCurrency, baseCurrencyChangeable: true })),
    failWith: () => resolve(new Response('{}', { status: 500 })),
  }
}

function mockApi(baseCurrency = 'BRL', settingsResponse?: Promise<Response>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/categories')) {
        return jsonResponse(CATEGORIES)
      }
      if (url.includes('/accounts')) {
        return jsonResponse(ACCOUNTS)
      }
      if (url.includes('/credit-cards')) {
        return jsonResponse(CARDS)
      }
      if (url.includes('/settings')) {
        return settingsResponse ?? jsonResponse({ baseCurrency, baseCurrencyChangeable: true })
      }
      return jsonResponse([])
    }),
  )
}

let lastQueryClient: QueryClient

function renderForm({
  editing = null,
  baseCurrency = 'BRL',
  settingsResponse,
}: {
  editing?: Commitment | null
  baseCurrency?: string
  settingsResponse?: Promise<Response>
} = {}) {
  mockApi(baseCurrency, settingsResponse)
  const onSubmit = vi.fn<(request: CommitmentRequest) => void>()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  lastQueryClient = queryClient
  render(
    <QueryClientProvider client={queryClient}>
      <CommitmentForm
        editing={editing}
        busy={false}
        submitError={null}
        onSubmit={onSubmit}
        onCancel={() => undefined}
      />
    </QueryClientProvider>,
  )
  return onSubmit
}

function commitment(overrides: Partial<Commitment>): Commitment {
  return {
    id: 5,
    description: 'Aluguel',
    amount: 1500,
    currency: 'JPY',
    category: { id: 1, name: 'Assinaturas', type: 'EXPENSE' },
    cadence: 'MONTHLY',
    dueDay: 10,
    startDate: '2026-01-10',
    endDate: null,
    active: true,
    paymentMethod: null,
    nextDueDate: null,
    executionMode: 'MANUAL',
    targetKind: 'PROJECTION_ONLY',
    accountId: null,
    accountName: null,
    creditCardId: null,
    creditCardName: null,
    installmentCount: 1,
    legacyProjectionOnly: false,
    failedOccurrences: 0,
    ...overrides,
  }
}

async function ready() {
  await waitFor(() =>
    expect(screen.getByLabelText('O que cada ocorrência vira')).toBeInTheDocument(),
  )
}

async function fillCommon(amount: string) {
  await userEvent.type(screen.getByLabelText('Descrição'), 'Internet')
  await userEvent.type(screen.getByLabelText(/^Valor \(/), amount)
  await userEvent.selectOptions(screen.getByLabelText('Categoria'), '1')
  await userEvent.type(screen.getByLabelText('Dia de vencimento'), '10')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('CommitmentForm amount currency', () => {
  it('renders no "Passo N de M" counter, the form is a single step', async () => {
    renderForm()
    await ready()
    expect(document.body.textContent).not.toMatch(/Passo \d+ de \d+/)
  })

  it('types the amount in the currency of the chosen account', async () => {
    const onSubmit = renderForm()
    await ready()
    await userEvent.selectOptions(
      screen.getByLabelText('O que cada ocorrência vira'),
      'ACCOUNT_TRANSACTION',
    )
    expect(screen.getByLabelText('Valor (BRL)')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Conta'), '11')
    expect(screen.getByLabelText('Valor (USD)')).toBeInTheDocument()
    expect(screen.queryByLabelText('Moeda')).not.toBeInTheDocument()

    await fillCommon('12,34')
    await userEvent.click(screen.getByRole('button', { name: 'Criar recorrente' }))

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    const request = onSubmit.mock.calls[0][0]
    expect(request.amount).toBe(12.34)
    expect(request.accountId).toBe(11)
    expect(request.currency).toBeUndefined()
  })

  it('follows the account when the choice changes', async () => {
    renderForm()
    await ready()
    await userEvent.selectOptions(
      screen.getByLabelText('O que cada ocorrência vira'),
      'ACCOUNT_TRANSACTION',
    )
    await userEvent.selectOptions(screen.getByLabelText('Conta'), '11')
    expect(screen.getByLabelText('Valor (USD)')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Conta'), '10')
    expect(screen.getByLabelText('Valor (BRL)')).toBeInTheDocument()
  })

  it('follows the card currency and does not send currency', async () => {
    const onSubmit = renderForm({ baseCurrency: 'USD' })
    await ready()
    await userEvent.selectOptions(
      screen.getByLabelText('O que cada ocorrência vira'),
      'CREDIT_CARD_PURCHASE',
    )
    await screen.findByLabelText('Valor (USD)')
    expect(screen.queryByLabelText('Moeda')).not.toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Cartão'), '21')
    expect(screen.getByLabelText('Valor (JPY)')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Cartão'), '20')
    expect(screen.getByLabelText('Valor (BRL)')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Cartão'), '21')

    await fillCommon('1500')
    await userEvent.click(screen.getByRole('button', { name: 'Criar recorrente' }))

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    const request = onSubmit.mock.calls[0][0]
    expect(request.amount).toBe(1500)
    expect(request.creditCardId).toBe(21)
    expect(request.currency).toBeUndefined()
  })

  it('defaults a projection-only commitment to the base currency and lets the user change it', async () => {
    const onSubmit = renderForm({ baseCurrency: 'USD' })
    await ready()
    expect(await screen.findByLabelText('Valor (USD)')).toBeInTheDocument()
    const selector = screen.getByLabelText('Moeda')
    expect(selector).toHaveValue('USD')

    await userEvent.selectOptions(selector, 'JPY')
    expect(screen.getByLabelText('Valor (JPY)')).toBeInTheDocument()
    expect(screen.getByLabelText('Valor (JPY)')).toHaveAttribute('placeholder', '0')

    await fillCommon('1500')
    await userEvent.click(screen.getByRole('button', { name: 'Criar recorrente' }))

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    const request = onSubmit.mock.calls[0][0]
    expect(request.amount).toBe(1500)
    expect(request.currency).toBe('JPY')
  })

  it('reads a pt-BR thousands grouping in yen as a whole amount', async () => {
    const onSubmit = renderForm({ baseCurrency: 'USD' })
    await ready()
    await screen.findByLabelText('Valor (USD)')
    await userEvent.selectOptions(screen.getByLabelText('Moeda'), 'JPY')
    expect(screen.getByLabelText('Valor (JPY)')).toBeInTheDocument()

    await fillCommon('1.500')
    await userEvent.click(screen.getByRole('button', { name: 'Criar recorrente' }))

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    const request = onSubmit.mock.calls[0][0]
    expect(request.amount).toBe(1500)
    expect(request.currency).toBe('JPY')
  })

  it('keeps the currency the user chose when the base currency arrives later', async () => {
    const settings = deferredSettings()
    renderForm({ settingsResponse: settings.promise })
    await ready()
    await userEvent.selectOptions(screen.getByLabelText('Moeda'), 'EUR')
    expect(screen.getByLabelText('Valor (EUR)')).toBeInTheDocument()

    settings.resolveWith('USD')
    await waitFor(() =>
      expect(lastQueryClient.getQueryData<{ baseCurrency: string }>(['settings'])?.baseCurrency).toBe(
        'USD',
      ),
    )
    expect(screen.getByLabelText('Moeda')).toHaveValue('EUR')
    expect(screen.getByLabelText('Valor (EUR)')).toBeInTheDocument()
  })

  it('does not invent a BRL currency while the base currency is still loading', async () => {
    const settings = deferredSettings()
    const onSubmit = renderForm({ settingsResponse: settings.promise })
    await ready()
    await fillCommon('10,50')
    await userEvent.click(screen.getByRole('button', { name: 'Criar recorrente' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0][0].amount).toBe(10.5)
    expect(onSubmit.mock.calls[0][0].currency).toBeUndefined()
  })

  it('does not invent a BRL currency when the settings request failed', async () => {
    const settings = deferredSettings()
    const onSubmit = renderForm({ settingsResponse: settings.promise })
    await ready()
    settings.failWith()
    await waitFor(() => expect(lastQueryClient.getQueryState(['settings'])?.status).toBe('error'))
    await fillCommon('10,50')
    await userEvent.click(screen.getByRole('button', { name: 'Criar recorrente' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0][0].currency).toBeUndefined()
  })

  it('still sends the currency the user picked while the base currency is unknown', async () => {
    const settings = deferredSettings()
    const onSubmit = renderForm({ settingsResponse: settings.promise })
    await ready()
    await userEvent.selectOptions(screen.getByLabelText('Moeda'), 'EUR')
    await fillCommon('10,50')
    await userEvent.click(screen.getByRole('button', { name: 'Criar recorrente' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0][0].currency).toBe('EUR')
  })

  it('sends the base currency of a projection-only commitment when nothing was changed', async () => {
    const onSubmit = renderForm({ baseCurrency: 'USD' })
    await ready()
    await screen.findByLabelText('Valor (USD)')
    await fillCommon('10,50')
    await userEvent.click(screen.getByRole('button', { name: 'Criar recorrente' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0][0].currency).toBe('USD')
    expect(onSubmit.mock.calls[0][0].amount).toBe(10.5)
  })

  it('refuses centavos in yen with a visible message', async () => {
    const onSubmit = renderForm({ baseCurrency: 'JPY' })
    await ready()
    await screen.findByLabelText('Valor (JPY)')
    await fillCommon('0,5')
    await userEvent.click(screen.getByRole('button', { name: 'Criar recorrente' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('O iene não tem centavos')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('refuses more than two decimals in the shared words', async () => {
    const onSubmit = renderForm()
    await ready()
    await fillCommon('10,1234')
    await userEvent.click(screen.getByRole('button', { name: 'Criar recorrente' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Use no máximo duas casas decimais.')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('never rounds a stored yen amount with centavos in the field', async () => {
    renderForm({ editing: commitment({ amount: 100.5, currency: 'JPY' }) })
    await ready()
    expect(screen.getByLabelText('Valor (JPY)')).toHaveValue('100,50')
  })

  it.each([
    ['abc', 'Informe um valor numérico válido.'],
    ['0', 'Informe um valor maior que zero.'],
    ['   ', 'Informe um valor maior que zero.'],
  ])('answers the amount "%s" with "%s"', async (typed, message) => {
    const onSubmit = renderForm()
    await ready()
    await fillCommon(typed)
    await userEvent.click(screen.getByRole('button', { name: 'Criar recorrente' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(onSubmit).not.toHaveBeenCalled()
  })
})

describe('CommitmentForm editing', () => {
  it('pre-fills a yen amount without decimals and fixes the currency', async () => {
    const onSubmit = renderForm({ editing: commitment({ amount: 1500, currency: 'JPY' }) })
    await ready()
    expect(screen.getByLabelText('Valor (JPY)')).toHaveValue('1500')
    expect(screen.queryByRole('combobox', { name: 'Moeda' })).not.toBeInTheDocument()
    const fixed = screen.getByLabelText('Moeda')
    expect(fixed).toHaveAttribute('readonly')
    expect(fixed).toHaveValue('JPY — Iene japonês')

    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0][0].amount).toBe(1500)
    expect(onSubmit.mock.calls[0][0].currency).toBeUndefined()
  })

  it('pre-fills a two-digit currency with a comma and two decimals', async () => {
    const onSubmit = renderForm({ editing: commitment({ amount: 12.5, currency: 'USD' }) })
    await ready()
    expect(screen.getByLabelText('Valor (USD)')).toHaveValue('12,50')
    expect(screen.queryByRole('combobox', { name: 'Moeda' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit.mock.calls[0][0].amount).toBe(12.5)
    expect(onSubmit.mock.calls[0][0].currency).toBeUndefined()
  })

  it('keeps the commitment currency even when the target is an account in another one', async () => {
    renderForm({
      editing: commitment({
        amount: 20,
        currency: 'USD',
        targetKind: 'ACCOUNT_TRANSACTION',
        accountId: 11,
        accountName: 'Conta Dólar',
      }),
    })
    await ready()
    expect(screen.getByLabelText('Valor (USD)')).toHaveValue('20,00')
    // Switching the account to one in another currency must not move the commitment's own.
    await screen.findByRole('option', { name: 'Conta Real' })
    await userEvent.selectOptions(screen.getByLabelText('Conta'), 'Conta Real')
    expect(screen.getByRole('option', { name: 'Conta Real' })).toHaveProperty('selected', true)
    expect(screen.getByLabelText('Valor (USD)')).toBeInTheDocument()
    expect(screen.queryByLabelText('Valor (BRL)')).not.toBeInTheDocument()
  })
})
