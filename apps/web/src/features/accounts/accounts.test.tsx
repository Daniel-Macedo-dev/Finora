import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CurrencyCode, CurrencyTotals } from '../../lib/money'
import type { Account } from '../shared/types'
import AccountsPage from './AccountsPage'

/**
 * Behaviour of the accounts screen against a fake API that keeps its own state,
 * so a create, an archive or a delete is seen the way a user sees it: through
 * the list that the next request returns.
 */

const BASE: CurrencyCode = 'BRL'

function account(overrides: Partial<Account> & Pick<Account, 'id' | 'name'>): Account {
  return {
    type: 'CHECKING',
    openingBalance: 0,
    currentBalance: 0,
    currency: BASE,
    archived: false,
    displayOrder: 0,
    ...overrides,
  }
}

/** Mirrors the backend grouping: one figure per currency, never one sum. */
function totalsOf(list: Account[]): CurrencyTotals {
  const byCurrency = new Map<CurrencyCode, number>()
  for (const item of list) {
    byCurrency.set(item.currency, (byCurrency.get(item.currency) ?? 0) + item.currentBalance)
  }
  const entries = [...byCurrency.entries()].map(([currency, amount]) => ({ currency, amount }))
  const homogeneous = entries.length <= 1
  const only = entries[0]?.currency ?? BASE
  const baseComplete = entries.every((entry) => entry.currency === BASE)
  return {
    baseCurrency: BASE,
    byCurrency: entries,
    homogeneous,
    homogeneousCurrency: homogeneous ? only : null,
    nativeTotal: homogeneous ? (entries[0]?.amount ?? 0) : null,
    baseComplete,
    baseTotal: baseComplete ? (entries[0]?.amount ?? 0) : null,
    unconvertedCurrencies: entries.map((entry) => entry.currency).filter((code) => code !== BASE),
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

interface Call {
  method: string
  path: string
  body: Record<string, unknown> | null
}

interface FakeApi {
  calls: Call[]
  accounts: Account[]
  /** Overrides the next response for a write, to simulate a server refusal. */
  failNext: { status: number; detail: string; code?: string } | null
  /** When true, the overview request fails until reset. */
  overviewDown: boolean
}

function installApi(initial: Account[]): FakeApi {
  // Copied row by row: a PUT edits the stored object, and the fixtures are shared.
  const state: FakeApi = {
    calls: [],
    accounts: initial.map((item) => ({ ...item })),
    failNext: null,
    overviewDown: false,
  }
  let nextId = 1000
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname.replace(/^\/api/, '')
      const method = (init?.method ?? 'GET').toUpperCase()
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null
      if (path === '/auth/csrf') return json({})
      state.calls.push({ method, path, body })

      if (method !== 'GET' && state.failNext) {
        const failure = state.failNext
        state.failNext = null
        return json(
          { title: 'Regra de negócio', detail: failure.detail, code: failure.code, status: failure.status },
          failure.status,
        )
      }

      if (path === '/accounts/overview' && method === 'GET') {
        if (state.overviewDown) return json({ detail: 'Falha no servidor.' }, 500)
        const active = state.accounts.filter((item) => !item.archived)
        const archived = state.accounts.filter((item) => item.archived)
        return json({
          accounts: state.accounts,
          totals: totalsOf(active),
          archivedTotals: totalsOf(archived),
        })
      }
      if (path === '/accounts' && method === 'POST' && body) {
        const created = account({
          id: nextId++,
          name: String(body.name),
          type: body.type as Account['type'],
          openingBalance: Number(body.openingBalance),
          currentBalance: Number(body.openingBalance),
          currency: (body.currency as CurrencyCode | undefined) ?? BASE,
        })
        state.accounts.push(created)
        return json(created, 201)
      }
      const match = path.match(/^\/accounts\/(\d+)$/)
      if (match && method === 'PUT' && body) {
        const target = state.accounts.find((item) => item.id === Number(match[1]))!
        target.name = String(body.name)
        target.type = body.type as Account['type']
        if (typeof body.archived === 'boolean') target.archived = body.archived
        return json(target)
      }
      if (match && method === 'DELETE') {
        state.accounts = state.accounts.filter((item) => item.id !== Number(match[1]))
        return new Response(null, { status: 204 })
      }
      return json({ detail: `Sem rota para ${method} ${path}` }, 404)
    }),
  )
  return state
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <AccountsPage />
    </QueryClientProvider>,
  )
  return { client, ...view }
}

/** The mixed ledger the screen has to keep apart: reais, dollars and yen. */
const MIXED: Account[] = [
  account({ id: 1, name: 'Nubank', currentBalance: 1000, openingBalance: 800 }),
  account({ id: 2, name: 'Carteira', type: 'CASH', currentBalance: 500.5, openingBalance: 500.5 }),
  account({ id: 3, name: 'Wise USD', currency: 'USD', currentBalance: 250, openingBalance: 250 }),
  account({ id: 4, name: 'Conta Tóquio', currency: 'JPY', currentBalance: 12000, openingBalance: 12000 }),
]

const user = userEvent.setup()

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function card(name: string): HTMLElement {
  return screen.getByRole('heading', { name }).closest('li')!
}

function group(currency: CurrencyCode): HTMLElement {
  return screen.getByRole('group', { name: `Contas em ${currency}` })
}

/** The subtotal in a currency group's heading. */
function groupTotal(currency: CurrencyCode): Element | null {
  return group(currency).querySelector('.accounts-group-total')
}

/** Archive, restore and delete live in the row's "Mais ações" menu. */
async function chooseFromMenu(accountName: string, item: string) {
  await user.click(screen.getByRole('button', { name: `Mais ações de ${accountName}` }))
  const menu = screen.getByRole('menu', { name: `Ações de ${accountName}` })
  await user.click(within(menu).getByRole('menuitem', { name: item }))
}

describe('accounts list', () => {
  it('announces loading while the overview is on its way', async () => {
    installApi(MIXED)
    renderPage()
    expect(screen.getByText('Carregando…')).toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: 'Nubank' })).toBeInTheDocument()
    expect(screen.queryByText('Carregando…')).not.toBeInTheDocument()
  })

  it('shows each balance in the account own currency', async () => {
    installApi(MIXED)
    renderPage()
    await screen.findByRole('heading', { name: 'Nubank' })

    expect(card('Nubank')).toHaveTextContent(/R\$\s*1\.000,00/)
    expect(card('Wise USD')).toHaveTextContent(/US\$\s*250,00/)
    expect(card('Wise USD')).not.toHaveTextContent('R$')
    expect(card('Conta Tóquio')).toHaveTextContent(/JP¥\s*12\.000/)
    expect(card('Conta Tóquio')).not.toHaveTextContent(/12\.000,00/)
  })

  it('gives one total per currency and never adds reais to dollars to yen', async () => {
    installApi(MIXED)
    renderPage()
    await screen.findByRole('heading', { name: 'Nubank' })

    const totals = screen.getByRole('region', { name: 'Saldo das contas ativas' })
    expect(totals).toHaveTextContent(/R\$\s*1\.500,50/)
    expect(totals).toHaveTextContent(/US\$\s*250,00/)
    expect(totals).toHaveTextContent(/JP¥\s*12\.000/)
    // 1.500,50 + 250 + 12.000 = 13.750,50: a number that means nothing.
    expect(document.body).not.toHaveTextContent(/13\.750/)
  })

  it('says the total of a single currency once, with no estimate line', async () => {
    installApi([
      account({ id: 1, name: 'Nubank', currentBalance: 1000 }),
      account({ id: 2, name: 'Carteira', currentBalance: 500 }),
    ])
    renderPage()
    await screen.findByRole('heading', { name: 'Nubank' })

    const totals = screen.getByRole('region', { name: 'Saldo das contas ativas' })
    expect(totals.textContent?.match(/R\$\s1\.500,00/g)).toHaveLength(1)
    expect(groupTotal('BRL')).toHaveTextContent(/^total R\$\s1\.500,00$/)
    expect(screen.getAllByRole('group', { name: /^Contas em / })).toHaveLength(1)
    expect(document.body).not.toHaveTextContent(/estimad/i)
    expect(document.body).not.toHaveTextContent(/total convertido/i)
  })

  it('gives each of two currencies its own total and adds them nowhere', async () => {
    installApi([
      account({ id: 1, name: 'Nubank', currentBalance: 4345 }),
      account({ id: 2, name: 'Wise', currency: 'USD', currentBalance: 800 }),
    ])
    renderPage()
    await screen.findByRole('heading', { name: 'Nubank' })

    expect(groupTotal('BRL')).toHaveTextContent(/^total R\$\s4\.345,00$/)
    expect(groupTotal('USD')).toHaveTextContent(/^total US\$\s800,00$/)
    expect(within(group('BRL')).getByRole('heading', { name: 'Nubank' })).toBeInTheDocument()
    expect(within(group('USD')).getByRole('heading', { name: 'Wise' })).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/5\.145/)
  })

  it('keeps archived accounts and their totals in a section of their own', async () => {
    installApi([
      ...MIXED,
      account({ id: 5, name: 'Poupança antiga', type: 'SAVINGS', archived: true, currentBalance: 90 }),
    ])
    renderPage()
    await screen.findByRole('heading', { name: 'Nubank' })

    // The archived section is closed until asked for.
    await user.click(screen.getByRole('button', { name: 'Contas arquivadas (1)' }))
    const archivedSection = screen.getByRole('region', { name: 'Contas arquivadas' })
    expect(within(archivedSection).getByRole('heading', { name: 'Poupança antiga' })).toBeInTheDocument()
    expect(within(archivedSection).queryByRole('heading', { name: 'Nubank' })).not.toBeInTheDocument()
    expect(archivedSection).toHaveTextContent(/R\$\s*90,00/)

    const active = screen.getByRole('region', { name: 'Saldo das contas ativas' })
    expect(active).not.toHaveTextContent(/R\$\s*1\.590/)
    expect(card('Poupança antiga')).toHaveTextContent('Arquivada')
  })

  it('wraps a very long name instead of widening the card', async () => {
    const long = 'Conta de investimentos de longo prazo com um nome absurdamente comprido '.repeat(3).trim()
    installApi([account({ id: 9, name: long })])
    renderPage()
    expect(await screen.findByRole('heading', { name: long })).toHaveClass('account-name')
  })

  it('explains an empty ledger and offers the way out', async () => {
    installApi([])
    renderPage()
    expect(await screen.findByText('Nenhuma conta cadastrada')).toBeInTheDocument()
    expect(screen.getByText(/saldo inicial/i)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Nova conta' }))
    expect(screen.getByRole('dialog', { name: 'Nova conta' })).toBeInTheDocument()
  })

  it('shows a load failure with a retry that asks again', async () => {
    const api = installApi(MIXED)
    api.overviewDown = true
    renderPage()
    expect(await screen.findByText('Não foi possível carregar os dados')).toBeInTheDocument()
    expect(screen.getByText('Falha no servidor.')).toBeInTheDocument()

    api.overviewDown = false
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByRole('heading', { name: 'Nubank' })).toBeInTheDocument()
  })
})

describe('balances changed elsewhere', () => {
  it('asks the server again when the page is reopened inside the stale window', async () => {
    // Same cache, and a stale window as long as the app's own: a transaction
    // posted on another screen only invalidates ['accounts'], so this page's
    // cached overview would otherwise be served as fresh.
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 30_000 }, mutations: { retry: false } },
    })
    const api = installApi([account({ id: 1, name: 'Nubank', currentBalance: 1000 })])
    const overviewGets = () =>
      api.calls.filter((call) => call.method === 'GET' && call.path === '/accounts/overview').length

    const first = render(
      <QueryClientProvider client={client}>
        <AccountsPage />
      </QueryClientProvider>,
    )
    await screen.findByRole('heading', { name: 'Nubank' })
    expect(card('Nubank')).toHaveTextContent(/R\$\s*1\.000,00/)
    expect(overviewGets()).toBe(1)
    first.unmount()

    // A write on another screen moves the balance while this page is closed.
    api.accounts[0].currentBalance = 850

    render(
      <QueryClientProvider client={client}>
        <AccountsPage />
      </QueryClientProvider>,
    )
    await waitFor(() => expect(overviewGets()).toBe(2))
    await waitFor(() => expect(card('Nubank')).toHaveTextContent(/R\$\s*850,00/))
  })
})

describe('creating an account', () => {
  async function openCreate() {
    renderPage()
    await screen.findByRole('heading', { name: 'Nubank' })
    await user.click(screen.getByRole('button', { name: 'Nova conta' }))
    return screen.getByRole('dialog', { name: 'Nova conta' })
  }

  it('creates a dollar account and lists it in dollars', async () => {
    const api = installApi(MIXED)
    const dialog = await openCreate()

    await user.type(within(dialog).getByLabelText('Nome da conta'), 'Cofre em dólar')
    await user.selectOptions(within(dialog).getByLabelText('Tipo'), 'SAVINGS')
    await user.selectOptions(within(dialog).getByLabelText('Moeda'), 'USD')
    await user.type(within(dialog).getByLabelText('Saldo inicial'), '1.250,50')
    await user.click(within(dialog).getByRole('button', { name: 'Criar conta' }))

    const created = await screen.findByRole('heading', { name: 'Cofre em dólar' })
    expect(created.closest('li')).toHaveTextContent(/US\$\s*1\.250,50/)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    const post = api.calls.find((call) => call.method === 'POST' && call.path === '/accounts')
    expect(post?.body).toEqual({
      name: 'Cofre em dólar',
      type: 'SAVINGS',
      openingBalance: 1250.5,
      currency: 'USD',
    })
  })

  it('offers exactly the currencies the API accepts', async () => {
    installApi(MIXED)
    const dialog = await openCreate()
    const codes = within(within(dialog).getByLabelText('Moeda'))
      .getAllByRole('option')
      .map((option) => (option as HTMLOptionElement).value)
    expect(codes).toEqual(['BRL', 'USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'JPY'])
  })

  it('creates a yen account with a whole amount, and hints that yen has no centavos', async () => {
    const api = installApi(MIXED)
    const dialog = await openCreate()

    await user.type(within(dialog).getByLabelText('Nome da conta'), 'Dinheiro no Japão')
    await user.selectOptions(within(dialog).getByLabelText('Moeda'), 'JPY')
    expect(within(dialog).getByText(/iene não tem centavos/i)).toBeInTheDocument()

    // A fractional yen is stopped before the request: it is only a hint, the
    // server stays the rule.
    await user.type(within(dialog).getByLabelText('Saldo inicial'), '1500,5')
    await user.click(within(dialog).getByRole('button', { name: 'Criar conta' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/iene/i)
    expect(api.calls.some((call) => call.method === 'POST')).toBe(false)

    await user.clear(within(dialog).getByLabelText('Saldo inicial'))
    await user.type(within(dialog).getByLabelText('Saldo inicial'), '1500')
    await user.click(within(dialog).getByRole('button', { name: 'Criar conta' }))

    const created = await screen.findByRole('heading', { name: 'Dinheiro no Japão' })
    expect(created.closest('li')).toHaveTextContent(/JP¥\s*1\.500/)
    const post = api.calls.find((call) => call.method === 'POST')
    expect(post?.body).toMatchObject({ currency: 'JPY', openingBalance: 1500 })
  })

  it.each([
    ['1,500', 'Informe um valor numérico válido.'],
    ['1,500.00', 'Informe um valor numérico válido.'],
    ['100,50', 'O iene não tem centavos: informe um valor inteiro.'],
  ])('refuses the yen opening balance %s with its own message and no request', async (typed, message) => {
    const api = installApi(MIXED)
    const dialog = await openCreate()

    await user.type(within(dialog).getByLabelText('Nome da conta'), 'Dinheiro no Japão')
    await user.selectOptions(within(dialog).getByLabelText('Moeda'), 'JPY')
    await user.type(within(dialog).getByLabelText('Saldo inicial'), typed)
    await user.click(within(dialog).getByRole('button', { name: 'Criar conta' }))

    expect(within(dialog).getByRole('alert')).toHaveTextContent(message)
    expect(api.calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('takes an opening balance of only spaces as not filled: zero', async () => {
    const api = installApi(MIXED)
    const dialog = await openCreate()

    await user.type(within(dialog).getByLabelText('Nome da conta'), 'Poupança')
    await user.type(within(dialog).getByLabelText('Saldo inicial'), '   ')
    await user.click(within(dialog).getByRole('button', { name: 'Criar conta' }))

    await screen.findByRole('heading', { name: 'Poupança' })
    const post = api.calls.find((call) => call.method === 'POST')
    expect(post?.body).toMatchObject({ openingBalance: 0 })
  })

  it('refuses more than two decimals in the opening balance, in the shared words', async () => {
    const api = installApi(MIXED)
    const dialog = await openCreate()

    await user.type(within(dialog).getByLabelText('Nome da conta'), 'Poupança')
    await user.type(within(dialog).getByLabelText('Saldo inicial'), '10,1234')
    await user.click(within(dialog).getByRole('button', { name: 'Criar conta' }))

    expect(within(dialog).getByRole('alert')).toHaveTextContent('Use no máximo duas casas decimais.')
    expect(api.calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('refuses a missing name without calling the server', async () => {
    const api = installApi(MIXED)
    const dialog = await openCreate()
    await user.click(within(dialog).getByRole('button', { name: 'Criar conta' }))
    expect(await within(dialog).findByText('Informe o nome da conta.')).toBeInTheDocument()
    expect(api.calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('shows the server refusal inside the dialog and keeps what was typed', async () => {
    const api = installApi(MIXED)
    const dialog = await openCreate()
    api.failNext = {
      status: 422,
      detail: 'Já existe uma conta com esse nome.',
      code: 'ACCOUNT_NAME_TAKEN',
    }

    await user.type(within(dialog).getByLabelText('Nome da conta'), 'Nubank')
    await user.click(within(dialog).getByRole('button', { name: 'Criar conta' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Já existe uma conta com esse nome.',
    )
    expect(within(dialog).getByLabelText('Nome da conta')).toHaveValue('Nubank')
  })
})

describe('editing an account', () => {
  it('changes name and type, and shows the currency as a value that cannot be typed into', async () => {
    const api = installApi(MIXED)
    renderPage()
    await screen.findByRole('heading', { name: 'Wise USD' })

    await user.click(screen.getByRole('button', { name: 'Editar Wise USD' }))
    const dialog = screen.getByRole('dialog', { name: 'Editar conta' })

    // Not a read-only input any more: static text that the label still names.
    const currency = within(dialog).getByLabelText('Moeda')
    expect(currency).toHaveTextContent('USD — Dólar americano')
    expect(within(dialog).queryByRole('textbox', { name: 'Moeda' })).not.toBeInTheDocument()
    expect(within(dialog).getByText(/não pode ser alterada/i)).toBeInTheDocument()

    const name = within(dialog).getByLabelText('Nome da conta')
    await user.clear(name)
    await user.type(name, 'Wise dólar')
    await user.selectOptions(within(dialog).getByLabelText('Tipo'), 'SAVINGS')
    await user.click(within(dialog).getByRole('button', { name: 'Salvar' }))

    expect(await screen.findByRole('heading', { name: 'Wise dólar' })).toBeInTheDocument()
    const put = api.calls.find((call) => call.method === 'PUT')
    expect(put?.path).toBe('/accounts/3')
    // The opening balance and the archive flag are sent back unchanged: the
    // API replaces the whole record, and an edit of two fields must not move
    // the third.
    expect(put?.body).toEqual({
      name: 'Wise dólar',
      type: 'SAVINGS',
      openingBalance: 250,
      archived: false,
    })
  })
})

describe('saving an edit', () => {
  it('shows the new balance on the row and in the total of its group only', async () => {
    const api = installApi(MIXED)
    renderPage()
    await screen.findByRole('heading', { name: 'Wise USD' })

    await user.click(screen.getByRole('button', { name: 'Editar Wise USD' }))
    const dialog = screen.getByRole('dialog', { name: 'Editar conta' })
    // The balance moved on the server meanwhile: the save must bring it in.
    api.accounts[2].currentBalance = 400
    await user.selectOptions(within(dialog).getByLabelText('Tipo'), 'SAVINGS')
    await user.click(within(dialog).getByRole('button', { name: 'Salvar' }))

    await waitFor(() => expect(groupTotal('USD')).toHaveTextContent(/US\$\s400,00/))
    expect(card('Wise USD').querySelector('.account-balance')).toHaveTextContent(/US\$\s400,00/)
    expect(groupTotal('BRL')).toHaveTextContent(/R\$\s1\.500,50/)
    expect(screen.getByText('Conta "Wise USD" atualizada.')).toBeInTheDocument()
  })
})

describe('archiving', () => {
  it('archives an account and moves it to the archived section', async () => {
    const api = installApi(MIXED)
    renderPage()
    await screen.findByRole('heading', { name: 'Carteira' })

    await chooseFromMenu('Carteira', 'Arquivar')

    // It lands in the archived section, which stays closed until opened.
    await user.click(await screen.findByRole('button', { name: 'Contas arquivadas (1)' }))
    const archived = screen.getByRole('region', { name: 'Contas arquivadas' })
    expect(within(archived).getByRole('heading', { name: 'Carteira' })).toBeInTheDocument()
    expect(api.calls.find((call) => call.method === 'PUT')?.body).toMatchObject({ archived: true })
    expect(await screen.findByText('Conta "Carteira" arquivada.')).toBeInTheDocument()
  })

  it('unarchives it back into the active list', async () => {
    const api = installApi([
      ...MIXED,
      account({ id: 5, name: 'Poupança antiga', archived: true, currentBalance: 90 }),
    ])
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Contas arquivadas (1)' }))
    await screen.findByRole('heading', { name: 'Poupança antiga' })

    await chooseFromMenu('Poupança antiga', 'Desarquivar')

    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Contas arquivadas' })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('heading', { name: 'Poupança antiga' })).toBeInTheDocument()
    expect(api.calls.find((call) => call.method === 'PUT')?.body).toMatchObject({ archived: false })
  })

  it('shows a refused archive on that row only', async () => {
    const api = installApi(MIXED)
    renderPage()
    await screen.findByRole('heading', { name: 'Carteira' })
    api.failNext = { status: 500, detail: 'Não foi possível arquivar agora.' }

    await chooseFromMenu('Carteira', 'Arquivar')

    expect(await within(card('Carteira')).findByRole('alert')).toHaveTextContent(
      'Não foi possível arquivar agora.',
    )
    expect(within(card('Nubank')).queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('deleting', () => {
  it('asks first, and cancelling deletes nothing', async () => {
    const api = installApi(MIXED)
    renderPage()
    await screen.findByRole('heading', { name: 'Carteira' })

    await chooseFromMenu('Carteira', 'Excluir')
    const dialog = screen.getByRole('dialog', { name: 'Excluir conta' })
    expect(dialog).toHaveTextContent('Carteira')
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.calls.some((call) => call.method === 'DELETE')).toBe(false)
    expect(screen.getByRole('heading', { name: 'Carteira' })).toBeInTheDocument()
  })

  it('deletes after confirmation, announces it and moves focus to the list heading', async () => {
    const api = installApi(MIXED)
    const { client } = renderPage()
    client.setQueryData(['forecast', 30, null], {})
    await screen.findByRole('heading', { name: 'Carteira' })

    await chooseFromMenu('Carteira', 'Excluir')
    await user.click(
      within(screen.getByRole('dialog', { name: 'Excluir conta' })).getByRole('button', {
        name: 'Excluir',
      }),
    )

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Carteira' })).not.toBeInTheDocument(),
    )
    expect(api.calls.find((call) => call.method === 'DELETE')?.path).toBe('/accounts/2')
    expect(screen.getByText('Conta "Carteira" excluída.')).toBeInTheDocument()
    expect(client.getQueryState(['forecast', 30, null])?.isInvalidated).toBe(true)
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Contas ativas' })).toHaveFocus(),
    )
  })

  it('moves focus to the empty-state action after the last account is deleted', async () => {
    installApi([account({ id: 1, name: 'Carteira' })])
    renderPage()
    await screen.findByRole('heading', { name: 'Carteira' })

    await chooseFromMenu('Carteira', 'Excluir')
    await user.click(
      within(screen.getByRole('dialog', { name: 'Excluir conta' })).getByRole('button', {
        name: 'Excluir',
      }),
    )

    expect(await screen.findByText('Nenhuma conta cadastrada')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Nova conta' })).toHaveFocus())
  })

  it('keeps the dialog open and says why when the server refuses', async () => {
    const api = installApi(MIXED)
    renderPage()
    await screen.findByRole('heading', { name: 'Nubank' })
    api.failNext = {
      status: 422,
      detail:
        'Esta conta possui transações e não pode ser excluída. Arquive a conta para preservá-la no histórico.',
      code: 'ACCOUNT_HAS_TRANSACTIONS',
    }

    await chooseFromMenu('Nubank', 'Excluir')
    const dialog = screen.getByRole('dialog', { name: 'Excluir conta' })
    await user.click(within(dialog).getByRole('button', { name: 'Excluir' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/possui transações/)
    expect(screen.getByRole('heading', { name: 'Nubank' })).toBeInTheDocument()
  })
})

describe('reading a row', () => {
  it('shows the opening balance in the account own currency beside the current one', async () => {
    installApi(MIXED)
    renderPage()
    await screen.findByRole('heading', { name: 'Nubank' })

    expect(card('Nubank')).toHaveTextContent(/Saldo inicial: R\$\s*800,00/)
    expect(card('Wise USD')).toHaveTextContent(/Saldo inicial: US\$\s*250,00/)
    expect(card('Conta Tóquio')).toHaveTextContent(/Saldo inicial: JP¥\s*12\.000/)
  })

  it('writes the opening balance through the shared Money element, in the account own currency', async () => {
    installApi(MIXED)
    renderPage()
    await screen.findByRole('heading', { name: 'Nubank' })

    const opening = (name: string) => card(name).querySelector('.account-opening .money')
    expect(opening('Nubank')).toHaveTextContent(/^R\$\s*800,00$/)
    expect(opening('Wise USD')).toHaveTextContent(/^US\$\s*250,00$/)
    expect(opening('Conta Tóquio')).toHaveTextContent(/^JP¥\s*12\.000$/)
  })

  it('keeps the minus sign on an overdrawn account and keeps its total apart from the others', async () => {
    installApi([
      account({ id: 1, name: 'Nubank', currentBalance: 1000 }),
      account({ id: 2, name: 'Cheque especial', currentBalance: -250.75 }),
    ])
    renderPage()
    await screen.findByRole('heading', { name: 'Cheque especial' })

    expect(card('Cheque especial')).toHaveTextContent(/-R\$\s*250,75/)
    expect(screen.getByRole('region', { name: 'Saldo das contas ativas' })).toHaveTextContent(
      /R\$\s*749,25/,
    )
  })

  it('names every row action after its account, so no two buttons share a name', async () => {
    installApi(MIXED)
    renderPage()
    await screen.findByRole('heading', { name: 'Nubank' })

    for (const name of ['Nubank', 'Carteira', 'Wise USD', 'Conta Tóquio']) {
      expect(screen.getAllByRole('button', { name: `Editar ${name}` })).toHaveLength(1)
      expect(screen.getAllByRole('button', { name: `Mais ações de ${name}` })).toHaveLength(1)
    }
  })
})

/* ---------- the stylesheet keeps its promises to the design tokens ---------- */

describe('accounts.css', () => {
  // Vitest hands back an empty string for `.css?raw`, so the sheet is read from disk.
  async function loadCss(): Promise<string> {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'accounts.css'), 'utf8')
    expect(css.length).toBeGreaterThan(1000)
    return css
  }

  it('uses tokens only: no raw colours, no pixel font sizes or radii, no legacy scales', async () => {
    const css = await loadCss()
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([])
    expect(css.match(/font-size:\s*[\d.]+px/g) ?? []).toEqual([])
    expect(css.match(/border-radius:\s*[\d.]+px/g) ?? []).toEqual([])
    expect(css).not.toMatch(/--text-(xs|sm|md|lg|xl)\b|--space-[1-7]\b/)
  })

  it('keeps the row actions at 44px and the balance on one line', async () => {
    const css = await loadCss()
    const actions = css.match(/\.account-actions \.btn\s*\{[^}]*\}/)?.[0] ?? ''
    expect(actions).toContain('min-height: var(--target-min)')
    const trigger = css.match(/\.account-actions \.account-menu-trigger\s*\{[^}]*\}/)?.[0] ?? ''
    expect(trigger).toContain('min-width: var(--target-min)')
    const balance = css.match(/\.account-balance\s*\{[^}]*\}/)?.[0] ?? ''
    expect(balance).toContain('white-space: nowrap')
  })

  it('aligns the balance with the first line of the name, and never animates "all"', async () => {
    const css = await loadCss()
    expect(css.match(/\.account-balance\s*\{[^}]*\}/)?.[0]).toContain('align-self: baseline')
    expect(css.match(/\.account-title\s*\{[^}]*\}/)?.[0]).toContain('align-self: baseline')
    expect(css).not.toMatch(/transition:\s*all\b/)
    // Motion only where the user has not asked for less.
    const outside = css.replace(/@media \(prefers-reduced-motion: no-preference\)[\s\S]*$/, '')
    expect(outside).not.toMatch(/transition/)
  })
})

/* ---------- no BRL-only helper survives in this feature ---------- */

describe('currency helpers', () => {
  it('uses no BRL-only formatter, no <Money> without a currency and no hard-coded reais', async () => {
    const modules = {
      ...import.meta.glob('./*.tsx', { query: '?raw', import: 'default' }),
      ...import.meta.glob('./*.ts', { query: '?raw', import: 'default' }),
    }
    const brlFormatter: string[] = []
    const bareMoney: string[] = []
    const brlLiteral: string[] = []
    const scanned: string[] = []
    for (const [path, load] of Object.entries(modules)) {
      if (path.includes('.test.')) continue
      scanned.push(path)
      const source = (await load()) as string
      if (/\bformatBRL\b/.test(source)) brlFormatter.push(path)
      if (/<Money\b(?![^>]*\bcurrency=)/.test(source)) bareMoney.push(path)
      if (/['"]BRL['"]/.test(source)) brlLiteral.push(path)
    }
    expect(brlFormatter).toEqual([])
    expect(bareMoney).toEqual([])
    expect(brlLiteral).toEqual([])
    expect(scanned).toContain('./AccountsPage.tsx')
    expect(scanned).toContain('./api.ts')
  })
})
