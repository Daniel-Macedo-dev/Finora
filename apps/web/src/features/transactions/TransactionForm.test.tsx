import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import TransactionForm from './TransactionForm'
import type { Transaction, TransactionRequest } from './types'
import type { Account, Category } from '../shared/types'
import type { CurrencyCode } from '../../lib/money'

/**
 * The amount is typed in the currency of the record: the label names it, the
 * parser follows its fraction digits, and only the account-less create lets the
 * user choose it.
 */

/* ---------- fixtures ---------- */

const CATEGORY: Category = {
  id: 1,
  name: 'Alimentação',
  type: 'EXPENSE',
  active: true,
  isDefault: false,
}

function account(id: number, name: string, currency: CurrencyCode): Account {
  return {
    id,
    name,
    type: 'CHECKING',
    openingBalance: 0,
    currentBalance: 0,
    currency,
    archived: false,
    displayOrder: id,
  }
}

const ACCOUNTS: Account[] = [
  account(10, 'Conta dólar', 'USD'),
  account(20, 'Conta iene', 'JPY'),
  account(30, 'Conta real', 'BRL'),
]

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 1,
    type: 'EXPENSE',
    amount: 12.5,
    currency: 'USD',
    description: 'Compra sintética',
    date: '2026-08-10',
    category: { id: 1, name: 'Alimentação', type: 'EXPENSE' },
    account: null,
    paymentMethod: null,
    legacyCredit: false,
    financiallyActive: true,
    legacyConversionStatus: null,
    generatedCardPurchaseId: null,
    wishlistItemId: null,
    notes: null,
    version: 1,
    ...overrides,
  }
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function mockApi(baseCurrency: CurrencyCode = 'BRL') {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/settings')) {
        return jsonResponse({ baseCurrency })
      }
      if (url.includes('/categories')) {
        return jsonResponse([CATEGORY])
      }
      if (url.includes('/accounts')) {
        return jsonResponse(ACCOUNTS)
      }
      return jsonResponse([])
    }),
  )
}

function renderForm(initial?: Transaction) {
  const onSubmit = vi.fn<(request: TransactionRequest) => void>()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TransactionForm
          initial={initial}
          busy={false}
          submitError={null}
          onSubmit={onSubmit}
          onCancel={() => {}}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { onSubmit, user: userEvent.setup() }
}

/** Waits for the category and account lists, then fills the fields that are not under test. */
async function fillRest(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('option', { name: 'Alimentação' })
  await user.type(screen.getByLabelText('Descrição'), 'Almoço')
  await user.selectOptions(screen.getByLabelText('Categoria'), 'Alimentação')
}

async function pickAccount(user: ReturnType<typeof userEvent.setup>, name: string) {
  await screen.findByRole('option', { name })
  await user.selectOptions(screen.getByLabelText('Conta (opcional)'), name)
}

async function submit(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Adicionar transação' }))
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/* ---------- create with an account ---------- */

describe('TransactionForm — conta escolhida', () => {
  it('rotula o valor com a moeda da conta e envia o valor sem o campo currency', async () => {
    mockApi()
    const { onSubmit, user } = renderForm()
    await fillRest(user)
    await pickAccount(user, 'Conta dólar')

    await user.type(screen.getByLabelText('Valor (USD)'), '12,34')
    await submit(user)

    expect(onSubmit).toHaveBeenCalledTimes(1)
    const request = onSubmit.mock.calls[0][0]
    expect(request.amount).toBe(12.34)
    expect(request.accountId).toBe(10)
    expect(request).not.toHaveProperty('currency')
    expect(screen.queryByLabelText('Moeda')).toBeNull()
  })

  it('aceita o ponto de milhar em ienes e envia 1500', async () => {
    mockApi()
    const { onSubmit, user } = renderForm()
    await fillRest(user)
    await pickAccount(user, 'Conta iene')

    await user.type(screen.getByLabelText('Valor (JPY)'), '1.500')
    await submit(user)

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0].amount).toBe(1500)
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('currency')
  })

  it('recusa centavos em ienes sem arredondar e sem enviar', async () => {
    mockApi()
    const { onSubmit, user } = renderForm()
    await fillRest(user)
    await pickAccount(user, 'Conta iene')

    await user.type(screen.getByLabelText('Valor (JPY)'), '0,5')
    await submit(user)

    expect(await screen.findByText('O iene não tem centavos: informe um valor inteiro.')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it.each([
    ['Conta dólar', 'USD', '1,500.00'],
    ['Conta dólar', 'USD', '1,500'],
    // Em ienes "1,500" é ambíguo, não é centavo: mensagem geral.
    ['Conta iene', 'JPY', '1,500'],
  ])('recusa o valor ambíguo em %s (%s) "%s" sem enviar', async (name, code, typed) => {
    mockApi()
    const { onSubmit, user } = renderForm()
    await fillRest(user)
    await pickAccount(user, name)

    await user.type(screen.getByLabelText(`Valor (${code})`), typed)
    await submit(user)

    expect(await screen.findByText('Informe um valor numérico válido.')).toBeTruthy()
    expect(screen.queryByText('O iene não tem centavos: informe um valor inteiro.')).toBeNull()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('trata um valor só com espaços como não preenchido', async () => {
    mockApi()
    const { onSubmit, user } = renderForm()
    await fillRest(user)
    await pickAccount(user, 'Conta dólar')

    await user.type(screen.getByLabelText('Valor (USD)'), '   ')
    await submit(user)

    expect(await screen.findByText('Informe um valor maior que zero.')).toBeTruthy()
    expect(screen.queryByText('Informe um valor numérico válido.')).toBeNull()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it.each([
    ['0.500', 'O iene não tem centavos: informe um valor inteiro.'],
    ['0.005', 'O iene não tem centavos: informe um valor inteiro.'],
    ['01.500', 'Informe um valor numérico válido.'],
    ['0.500.000', 'Informe um valor numérico válido.'],
  ])('em ienes, não tira o ponto de "%s" para virar outro valor', async (typed, message) => {
    mockApi()
    const { onSubmit, user } = renderForm()
    await fillRest(user)
    await pickAccount(user, 'Conta iene')

    await user.type(screen.getByLabelText('Valor (JPY)'), typed)
    await submit(user)

    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText(message)).toBeTruthy()
  })

  it('recusa mais de duas casas decimais com a mensagem comum', async () => {
    mockApi()
    const { onSubmit, user } = renderForm()
    await fillRest(user)
    await pickAccount(user, 'Conta dólar')

    await user.type(screen.getByLabelText('Valor (USD)'), '10,1234')
    await submit(user)

    expect(await screen.findByText('Use no máximo duas casas decimais.')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('mantém a mensagem de valor maior que zero para valor vazio', async () => {
    mockApi()
    const { onSubmit, user } = renderForm()
    await fillRest(user)
    await pickAccount(user, 'Conta dólar')

    await submit(user)

    expect(await screen.findByText('Informe um valor maior que zero.')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('mantém a mensagem de valor maior que zero para zero em ienes', async () => {
    mockApi()
    const { onSubmit, user } = renderForm()
    await fillRest(user)
    await pickAccount(user, 'Conta iene')

    await user.type(screen.getByLabelText('Valor (JPY)'), '0')
    await submit(user)

    expect(await screen.findByText('Informe um valor maior que zero.')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('troca o rótulo e o placeholder quando a conta muda', async () => {
    mockApi()
    const { user } = renderForm()
    await fillRest(user)

    await pickAccount(user, 'Conta dólar')
    expect(screen.getByLabelText('Valor (USD)').getAttribute('placeholder')).toBe('0,00')

    await user.selectOptions(screen.getByLabelText('Conta (opcional)'), 'Conta iene')
    expect(screen.getByLabelText('Valor (JPY)').getAttribute('placeholder')).toBe('0')
    expect(screen.queryByLabelText('Valor (USD)')).toBeNull()

    await user.selectOptions(screen.getByLabelText('Conta (opcional)'), 'Conta real')
    expect(screen.getByLabelText('Valor (BRL)')).toBeTruthy()
  })
})

/* ---------- create without an account ---------- */

describe('TransactionForm — sem conta', () => {
  it('oferece a moeda, começando pela moeda base das configurações', async () => {
    mockApi('USD')
    const { user } = renderForm()
    await fillRest(user)

    const selector = screen.getByLabelText('Moeda') as HTMLSelectElement
    await waitFor(() => expect(selector.value).toBe('USD'))
    expect(screen.getByLabelText('Valor (USD)')).toBeTruthy()
  })

  it('envia a moeda escolhida no corpo', async () => {
    mockApi('USD')
    const { onSubmit, user } = renderForm()
    await fillRest(user)
    const selector = screen.getByLabelText('Moeda') as HTMLSelectElement
    await waitFor(() => expect(selector.value).toBe('USD'))

    await user.selectOptions(selector, 'JPY')
    await user.type(screen.getByLabelText('Valor (JPY)'), '1500')
    await submit(user)

    expect(onSubmit).toHaveBeenCalledTimes(1)
    const request = onSubmit.mock.calls[0][0]
    expect(request.amount).toBe(1500)
    expect(request.currency).toBe('JPY')
    expect(request.accountId).toBeNull()
  })

  it('não troca a moeda que o usuário escolheu quando as configurações chegam', async () => {
    mockApi('USD')
    const { user } = renderForm()
    const selector = screen.getByLabelText('Moeda') as HTMLSelectElement
    await user.selectOptions(selector, 'EUR')

    await screen.findByRole('option', { name: 'Alimentação' })
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(selector.value).toBe('EUR')
  })

  it('some o seletor de moeda ao escolher uma conta', async () => {
    mockApi('USD')
    const { user } = renderForm()
    await fillRest(user)
    expect(screen.getByLabelText('Moeda')).toBeTruthy()

    await pickAccount(user, 'Conta real')
    expect(screen.queryByLabelText('Moeda')).toBeNull()
  })
})

/* ---------- edit ---------- */

describe('TransactionForm — edição', () => {
  it('preenche ienes sem centavos', async () => {
    mockApi()
    renderForm(transaction({ amount: 1500, currency: 'JPY' }))

    const input = screen.getByLabelText('Valor (JPY)') as HTMLInputElement
    expect(input.value).toBe('1500')
  })

  it.each([
    ['JPY', 100.5, '100,50'],
    ['BRL', 1.005, '1,005'],
  ] as const)('não arredonda um valor %s gravado como %s', async (currency, stored, shown) => {
    mockApi()
    const { onSubmit, user } = renderForm(transaction({ amount: stored, currency }))
    await screen.findByRole('option', { name: 'Alimentação' })

    expect((screen.getByLabelText(`Valor (${currency})`) as HTMLInputElement).value).toBe(shown)
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('preenche dólares com duas casas e vírgula', async () => {
    mockApi()
    renderForm(transaction({ amount: 12.5, currency: 'USD' }))

    const input = screen.getByLabelText('Valor (USD)') as HTMLInputElement
    expect(input.value).toBe('12,50')
  })

  it('mantém a moeda fixa: sem seletor e sem currency no corpo', async () => {
    mockApi()
    const { onSubmit, user } = renderForm(transaction({ amount: 1500, currency: 'JPY' }))
    await screen.findByRole('option', { name: 'Alimentação' })

    expect(screen.queryByLabelText('Moeda')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }))

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0].amount).toBe(1500)
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('currency')
  })

  it('não troca a moeda ao mudar a conta de uma transação existente', async () => {
    mockApi()
    const { user } = renderForm(transaction({ amount: 12.5, currency: 'USD' }))
    await pickAccount(user, 'Conta real')

    expect(screen.getByLabelText('Valor (USD)')).toBeTruthy()
  })
})
