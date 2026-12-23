import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConvertedTotal, CurrencyTotals } from '../../lib/money'
import { screen, within } from '../../test/screen'
import type { Account } from '../shared/types'
import AccountsPage from './AccountsPage'

/**
 * The accounts balance sheet: an honest total label, currency groups that only
 * repeat what the API returned, an "Editar" button plus an overflow menu, an
 * archived section behind a disclosure and a currency that is shown, not typed
 * into.
 */

function account(
  id: number,
  name: string,
  overrides: Partial<Account> = {},
): Account {
  return {
    id,
    name,
    type: 'CHECKING',
    openingBalance: 100,
    currentBalance: 100,
    currency: 'BRL',
    archived: false,
    displayOrder: id,
    ...overrides,
  }
}

function totals(overrides: Partial<CurrencyTotals> = {}): CurrencyTotals {
  return {
    baseCurrency: 'BRL',
    byCurrency: [{ amount: 8000, currency: 'BRL' }],
    homogeneous: true,
    homogeneousCurrency: 'BRL',
    nativeTotal: 8000,
    baseComplete: true,
    baseTotal: 8000,
    unconvertedCurrencies: [],
    ...overrides,
  }
}

function mixed(converted?: ConvertedTotal | null): CurrencyTotals {
  return totals({
    byCurrency: [
      { amount: 8000, currency: 'BRL' },
      { amount: 1200, currency: 'USD' },
    ],
    homogeneous: false,
    homogeneousCurrency: null,
    nativeTotal: null,
    baseComplete: false,
    baseTotal: null,
    unconvertedCurrencies: ['USD'],
    ...(converted === undefined ? {} : { converted }),
  })
}

const COMPLETE: ConvertedTotal = {
  currency: 'BRL',
  amount: 14240,
  status: 'COMPLETE',
  appliedRates: [
    {
      from: 'USD',
      to: 'BRL',
      direction: 'DIRECT',
      rate: '5.2',
      rateDate: '2026-12-09',
      ageDays: 0,
      stale: false,
      actionableBlocked: false,
      source: 'MANUAL',
    },
  ],
  missing: [],
}

const PARTIAL: ConvertedTotal = {
  currency: 'BRL',
  amount: 8000,
  status: 'PARTIAL',
  appliedRates: [],
  missing: [{ from: 'USD', to: 'BRL', fromDate: '2026-12-09', toDate: '2026-12-09' }],
}

const MISSING: ConvertedTotal = { ...PARTIAL, amount: null, status: 'RATE_MISSING' }

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

interface Fake {
  accounts: Account[]
  puts: Array<Record<string, unknown>>
  deletes: string[]
}

/** An API that keeps the accounts, and answers the totals it is told to. */
function install(
  initial: Account[],
  activeTotals: CurrencyTotals = totals(),
  archivedTotals: CurrencyTotals = totals({ byCurrency: [], nativeTotal: 0, baseTotal: 0 }),
): Fake {
  const state: Fake = { accounts: initial.map((item) => ({ ...item })), puts: [], deletes: [] }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname.replace(/^\/api/, '')
      const method = (init?.method ?? 'GET').toUpperCase()
      if (path === '/auth/csrf') return json({})
      if (path === '/accounts/overview') {
        return json({ accounts: state.accounts, totals: activeTotals, archivedTotals })
      }
      const match = path.match(/^\/accounts\/(\d+)$/)
      if (match && method === 'PUT') {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>
        state.puts.push(body)
        const target = state.accounts.find((item) => item.id === Number(match[1]))!
        if (typeof body.archived === 'boolean') target.archived = body.archived
        return json(target)
      }
      if (match && method === 'DELETE') {
        state.deletes.push(match[1])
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
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AccountsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const user = userEvent.setup()

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const FIRST: Account[] = [
  account(1, 'Conta corrente'),
  account(2, 'Conta nos EUA', { currency: 'USD', currentBalance: 1200 }),
]

function row(name: string): HTMLElement {
  return screen.getByRole('heading', { name }).closest('li')!
}

/** The subtotal in a currency group's heading. */
function groupTotal(panel: HTMLElement, currency: string): Element | null {
  return within(panel)
    .getByRole('group', { name: `Contas em ${currency}` })
    .querySelector('.accounts-group-total')
}

async function openMenu(name: string) {
  await user.click(screen.getByRole('button', { name: `Mais ações de ${name}` }))
  return screen.getByRole('menu', { name: `Ações de ${name}` })
}

describe('the total says what it is', () => {
  it('calls a completely converted total an estimate in the base currency', async () => {
    install(FIRST, mixed(COMPLETE))
    renderPage()
    const panel = await screen.findByRole('region', { name: 'Saldo das contas ativas' })

    expect(within(panel).getByText('Total estimado em BRL')).toBeInTheDocument()
    expect(within(panel).getByText('R$ 14.240,00')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Saldo de cada conta na sua própria moeda; o total é uma estimativa convertida em BRL.',
      ),
    ).toBeInTheDocument()
    // The old subtitle contradicted the converted figure.
    expect(document.body).not.toHaveTextContent(/sem somar moedas/i)
  })

  it.each([
    ['PARTIAL', PARTIAL],
    ['RATE_MISSING', MISSING],
  ])('shows the missing-rate notice instead of an estimate when the conversion is %s', async (_status, converted) => {
    install(FIRST, mixed(converted))
    renderPage()
    const panel = await screen.findByRole('region', { name: 'Saldo das contas ativas' })

    expect(within(panel).getByText('Sem total convertido completo', { exact: false })).toBeInTheDocument()
    expect(within(panel).getByText(/falta cotação de USD para BRL/)).toBeInTheDocument()
    expect(within(panel).getByRole('link', { name: /Cadastrar cotações/ })).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/estimad/i)
    expect(screen.getByText(/ainda não há total convertido completo/)).toBeInTheDocument()
  })

  it('keeps plain wording for a base-currency total, with no estimate claim', async () => {
    install([account(1, 'Conta corrente')], totals())
    renderPage()
    const panel = await screen.findByRole('region', { name: 'Saldo das contas ativas' })

    expect(groupTotal(panel, 'BRL')).toHaveTextContent(/^total R\$\s8\.000,00$/)
    expect(document.body).not.toHaveTextContent(/estimad|convertid/i)
    expect(screen.getByText('Saldo de cada conta na sua própria moeda.')).toBeInTheDocument()
  })

  it('does not claim a conversion for a foreign-only total that has no rate', async () => {
    install(
      [account(2, 'Conta nos EUA', { currency: 'USD', currentBalance: 300 })],
      totals({
        byCurrency: [{ amount: 300, currency: 'USD' }],
        homogeneousCurrency: 'USD',
        nativeTotal: 300,
        baseComplete: false,
        baseTotal: null,
        unconvertedCurrencies: ['USD'],
        converted: MISSING,
      }),
    )
    renderPage()
    const panel = await screen.findByRole('region', { name: 'Saldo das contas ativas' })

    expect(groupTotal(panel, 'USD')).toHaveTextContent(/^total US\$\s300,00$/)
    expect(within(panel).getByText('Valor em USD, não em BRL')).toBeInTheDocument()
    expect(within(panel).getByText(/falta cotação de USD para BRL/)).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/estimad/i)
  })
})

describe('the currency groups', () => {
  it('takes the groups and their subtotals from the API, not from the rows', async () => {
    // EUR has no account in the list and no row holds 8.000: the headings must
    // come from the totals, not from adding up rows.
    install(FIRST, {
      ...mixed(COMPLETE),
      byCurrency: [
        { amount: 8000, currency: 'BRL' },
        { amount: 1200, currency: 'USD' },
        { amount: 77, currency: 'EUR' },
      ],
    })
    renderPage()
    const panel = await screen.findByRole('region', { name: 'Saldo das contas ativas' })

    const headings = within(panel)
      .getAllByRole('group')
      .map((item) => item.querySelector('.accounts-group-heading')?.textContent?.replace(/\s+/g, ' '))
    expect(headings).toEqual(['BRLtotal R$ 8.000,00', 'USDtotal US$ 1.200,00', 'EURtotal € 77,00'])
  })

  it('shows one group to a user with a single currency', async () => {
    install([account(1, 'Conta corrente')], totals())
    renderPage()
    const panel = await screen.findByRole('region', { name: 'Saldo das contas ativas' })
    expect(within(panel).getAllByRole('group')).toHaveLength(1)
  })

  it('does not repeat the currency totals under the groups when nothing converts them', async () => {
    install(FIRST, mixed(MISSING))
    renderPage()
    const panel = await screen.findByRole('region', { name: 'Saldo das contas ativas' })
    expect(panel.textContent?.match(/R\$\s8\.000,00/g)).toHaveLength(1)
    expect(groupTotal(panel, 'USD')).toHaveTextContent(/US\$\s1\.200,00/)
    expect(within(panel).getAllByRole('list')).toHaveLength(2)
  })
})

describe('row actions', () => {
  it('keeps one "Editar" button and a labelled menu trigger on each row', async () => {
    install(FIRST, mixed(COMPLETE))
    renderPage()
    await screen.findByRole('heading', { name: 'Conta corrente' })

    const edit = within(row('Conta corrente')).getByRole('button', { name: 'Editar Conta corrente' })
    expect(edit).toHaveAttribute('title', 'Editar')

    const trigger = within(row('Conta corrente')).getByRole('button', {
      name: 'Mais ações de Conta corrente',
    })
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    // Archive and delete are not on the row any more.
    expect(screen.queryByRole('button', { name: /^Arquivar/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Excluir/ })).not.toBeInTheDocument()
  })

  it('opens a menu of words, closes it with Escape and hands focus back', async () => {
    install(FIRST, mixed(COMPLETE))
    renderPage()
    await screen.findByRole('heading', { name: 'Conta corrente' })

    const trigger = screen.getByRole('button', { name: 'Mais ações de Conta corrente' })
    const menu = await openMenu('Conta corrente')
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Arquivar', 'Excluir'])

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('closes on a click outside', async () => {
    install(FIRST, mixed(COMPLETE))
    renderPage()
    await screen.findByRole('heading', { name: 'Conta corrente' })
    await openMenu('Conta corrente')

    await user.click(screen.getByRole('heading', { name: 'Contas', level: 1 }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('moves between the items with the arrow keys', async () => {
    install(FIRST, mixed(COMPLETE))
    renderPage()
    await screen.findByRole('heading', { name: 'Conta corrente' })
    const menu = await openMenu('Conta corrente')

    const [archive, remove] = within(menu).getAllByRole('menuitem')
    expect(archive).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(remove).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(archive).toHaveFocus()
  })

  it('archives through the menu, and puts focus on the archived disclosure', async () => {
    const api = install(FIRST, mixed(COMPLETE))
    renderPage()
    await screen.findByRole('heading', { name: 'Conta corrente' })

    const menu = await openMenu('Conta corrente')
    await user.click(within(menu).getByRole('menuitem', { name: 'Arquivar' }))

    expect(await screen.findByText('Conta "Conta corrente" arquivada.')).toBeInTheDocument()
    expect(api.puts[0]).toMatchObject({ archived: true })
    const disclosure = await screen.findByRole('button', { name: 'Contas arquivadas (1)' })
    // The archived section stays collapsed: focus goes to the control that is
    // still on screen, not to <body>.
    await waitFor(() => expect(disclosure).toHaveFocus())
    expect(disclosure).toHaveAttribute('aria-expanded', 'false')
  })

  it('restores through the menu with its own wording, and puts focus on the row trigger', async () => {
    const api = install(
      [...FIRST, account(5, 'Poupança antiga', { archived: true })],
      mixed(COMPLETE),
    )
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Contas arquivadas (1)' }))

    const menu = await openMenu('Poupança antiga')
    expect(within(menu).queryByRole('menuitem', { name: 'Arquivar' })).not.toBeInTheDocument()
    await user.click(within(menu).getByRole('menuitem', { name: 'Desarquivar' }))

    expect(await screen.findByText('Conta "Poupança antiga" desarquivada.')).toBeInTheDocument()
    expect(api.puts[0]).toMatchObject({ archived: false })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Mais ações de Poupança antiga' })).toHaveFocus(),
    )
    expect(screen.queryByRole('button', { name: /^Contas arquivadas/ })).not.toBeInTheDocument()
  })

  it('reaches the delete confirmation through the menu', async () => {
    const api = install(FIRST, mixed(COMPLETE))
    renderPage()
    await screen.findByRole('heading', { name: 'Conta corrente' })

    const menu = await openMenu('Conta corrente')
    await user.click(within(menu).getByRole('menuitem', { name: 'Excluir' }))
    const dialog = screen.getByRole('dialog', { name: 'Excluir conta' })
    expect(dialog).toHaveTextContent('Conta corrente')
    expect(api.deletes).toEqual([])

    await user.click(within(dialog).getByRole('button', { name: 'Excluir' }))
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Conta corrente' })).not.toBeInTheDocument(),
    )
    expect(api.deletes).toEqual(['1'])
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Contas ativas' })).toHaveFocus())
  })

  it('marks the type of each account with a decorative icon, since the text says it already', async () => {
    install([
      account(1, 'Conta corrente'),
      account(2, 'Cofrinho', { type: 'SAVINGS' }),
      account(3, 'Carteira', { type: 'CASH' }),
    ])
    renderPage()
    await screen.findByRole('heading', { name: 'Cofrinho' })

    for (const name of ['Conta corrente', 'Cofrinho', 'Carteira']) {
      const tile = row(name).querySelector('.account-type-tile')
      expect(tile).toHaveAttribute('aria-hidden', 'true')
      expect(tile?.querySelector('svg')).toBeInTheDocument()
    }
    expect(row('Cofrinho')).toHaveTextContent('Poupança')
  })
})

describe('archived accounts', () => {
  const WITH_ARCHIVED = [
    ...FIRST,
    account(5, 'Poupança antiga', { archived: true, currentBalance: 90 }),
    account(6, 'Conta Londres', { archived: true, currency: 'GBP', currentBalance: 600 }),
  ]
  const archivedTotals = totals({
    byCurrency: [
      { amount: 90, currency: 'BRL' },
      { amount: 600, currency: 'GBP' },
    ],
    homogeneous: false,
    homogeneousCurrency: null,
    nativeTotal: null,
    baseComplete: false,
    baseTotal: null,
    unconvertedCurrencies: ['GBP'],
  })

  it('stays collapsed behind a disclosure that counts the archived rows', async () => {
    install(WITH_ARCHIVED, mixed(COMPLETE), archivedTotals)
    renderPage()
    const disclosure = await screen.findByRole('button', { name: 'Contas arquivadas (2)' })

    expect(disclosure).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('heading', { name: 'Poupança antiga' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Saldo das contas arquivadas' })).not.toBeInTheDocument()
    // The active list is untouched by it.
    expect(screen.getByRole('heading', { name: 'Conta corrente' })).toBeInTheDocument()
  })

  it('opens on click with its own totals, and closes again', async () => {
    install(WITH_ARCHIVED, mixed(COMPLETE), archivedTotals)
    renderPage()
    const disclosure = await screen.findByRole('button', { name: 'Contas arquivadas (2)' })

    await user.click(disclosure)
    expect(disclosure).toHaveAttribute('aria-expanded', 'true')
    const panelId = disclosure.getAttribute('aria-controls')
    expect(panelId).toBeTruthy()
    expect(document.getElementById(panelId!)).toBeVisible()

    expect(screen.getByRole('heading', { name: 'Poupança antiga' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Conta Londres' })).toBeInTheDocument()
    const totalsPanel = screen.getByRole('region', { name: 'Saldo das contas arquivadas' })
    expect(totalsPanel).toHaveTextContent(/R\$\s*90,00/)
    expect(totalsPanel).toHaveTextContent(/£\s*600,00/)
    expect(row('Conta Londres')).toHaveTextContent('Arquivada')

    await user.click(disclosure)
    expect(disclosure).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('heading', { name: 'Poupança antiga' })).not.toBeInTheDocument()
  })

  it('is not there at all without archived accounts', async () => {
    install(FIRST, mixed(COMPLETE))
    renderPage()
    await screen.findByRole('heading', { name: 'Conta corrente' })
    expect(screen.queryByRole('button', { name: /Contas arquivadas/ })).not.toBeInTheDocument()
  })

  it('keeps the empty note when every account is archived', async () => {
    install([account(5, 'Poupança antiga', { archived: true })], totals(), archivedTotals)
    renderPage()
    expect(await screen.findByText(/Nenhuma conta ativa/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Contas arquivadas (1)' })).toBeInTheDocument()
  })
})

describe('the locked currency of an account being edited', () => {
  it('is a labelled value, not a field that looks editable', async () => {
    install(FIRST, mixed(COMPLETE))
    renderPage()
    await screen.findByRole('heading', { name: 'Conta nos EUA' })

    await user.click(screen.getByRole('button', { name: 'Editar Conta nos EUA' }))
    const dialog = screen.getByRole('dialog', { name: 'Editar conta' })

    expect(within(dialog).queryByRole('textbox', { name: 'Moeda' })).not.toBeInTheDocument()
    const currency = within(dialog).getByLabelText('Moeda')
    expect(currency.tagName).not.toBe('INPUT')
    expect(currency).toHaveTextContent('USD — Dólar americano')
    expect(within(dialog).getByText(/não pode ser alterada/i)).toBeInTheDocument()
    // The name stays editable.
    expect(within(dialog).getByRole('textbox', { name: 'Nome da conta' })).toBeEnabled()
  })

  it('keeps the create form unchanged: a real currency selector', async () => {
    install(FIRST, mixed(COMPLETE))
    renderPage()
    await screen.findByRole('heading', { name: 'Conta corrente' })

    await user.click(screen.getByRole('button', { name: 'Nova conta' }))
    const dialog = screen.getByRole('dialog', { name: 'Nova conta' })
    expect(within(dialog).getByRole('combobox', { name: 'Moeda' })).toHaveValue('BRL')
  })
})
