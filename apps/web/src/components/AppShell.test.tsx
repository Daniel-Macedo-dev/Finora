/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAccountsOverview } from '../features/accounts/api'
import { useBudgets } from '../features/budgets/api'
import { useDashboard, useInsights } from '../features/dashboard/api'
import { useForecast } from '../features/forecast/api'
import { useConversionInventory } from '../features/legacy-conversions/api'
import { useAnnualReport } from '../features/reports/api'
import { useAccounts } from '../features/shared/api'
import { useImportHistory } from '../features/statement-imports/api'
import TransactionDialog from '../features/transactions/TransactionDialog'
import { useTransactions } from '../features/transactions/api'
import { usePurchaseAnalysis } from '../features/wishlist/api'
import { api } from '../lib/api'
import { ConnectionProvider } from '../offline/connection'
import { contrast } from '../test/color'
import { DESTINATION_GROUPS, PLACES } from './appShellDestinations'

let vaultState = 'ABSENT'
let logoutPending = false
const queue = vi.fn()

function vaultStub() {
  return {
    state: vaultState,
    owner: { id: 1, displayName: 'Dona Ana', email: 'ana@finora.test' },
    counts: { total: 0 },
    entries: [],
    updatedAt: null,
    lock: vi.fn(),
    queue,
  }
}

vi.mock('../offline/VaultProvider', () => ({
  useVault: () => vaultStub(),
  useOptionalVault: () => vaultStub(),
}))
vi.mock('../features/auth/api', () => {
  const idle = () => ({ mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null })
  return {
    useCurrentUser: () => ({
      data: { id: 1, displayName: 'Dona Ana', email: 'ana@finora.test', createdAt: '2025-03-14T12:00:00Z' },
    }),
    useLogout: () => ({ ...idle(), isPending: logoutPending }),
    useUpdateProfile: idle,
    useChangePassword: idle,
  }
})
vi.mock('../pwa/PwaProvider', () => ({ usePwa: () => ({ updateAvailable: false }) }))
vi.mock('../offline/useVaultRemoval', () => ({
  useVaultRemoval: () => ({
    risk: 'NO_LOCAL_COPY', settling: false, removing: false, confirming: false,
    failure: null, ask: vi.fn(), dismiss: vi.fn(), remove: vi.fn(),
  }),
}))
vi.mock('../offline/VaultDeletionDialog', () => ({ default: () => null }))
vi.mock('../features/offline-sync/useReplayTriggers', () => ({ useReplayTriggers: () => undefined }))
vi.mock('../features/offline-sync/SyncIndicator', () => ({ default: () => null }))
vi.mock('../features/notifications/NotificationBell', () => ({
  default: () => <button type="button">Notificações: nenhuma não lida</button>,
}))

const { default: AppShell } = await import('./AppShell')

const CATEGORY = { id: 1, name: 'Alimentação', type: 'EXPENSE', active: true, isDefault: false }
const posted: string[] = []
/** Paths the frame and the page under it read, in the order they were asked. */
const read: string[] = []
/** Set by a test whose server cannot be reached for writes. */
let writesFail = false

function stubApi() {
  posted.length = 0
  read.length = 0
  writesFail = false
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (method === 'GET') read.push(new URL(url, 'http://test').pathname.replace(/^\/api/, ''))
      if (method !== 'GET') {
        if (writesFail) throw new TypeError('Failed to fetch')
        if (url.endsWith('/transactions') || url.includes('/transactions/')) posted.push(String(init?.body))
      }
      const body = url.includes('/categories') ? [CATEGORY]
        : url.includes('/settings') ? { baseCurrency: 'BRL' }
          : url.endsWith('/accounts') ? [] : {}
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }),
  )
}

/** The browser's own signals, which both the frame and the query client hear. */
function setOnLine(online: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
}
function goOffline() {
  setOnLine(false)
  act(() => { window.dispatchEvent(new Event('offline')) })
}
function goOnline() {
  setOnLine(true)
  act(() => { window.dispatchEvent(new Event('online')) })
}

function Page() {
  const { pathname } = useLocation()
  return (
    <>
      <h1>Página</h1>
      <p data-testid="path">{pathname}</p>
      <button type="button">Controle da página</button>
    </>
  )
}

function renderShell(path = '/dashboard', page = <Page />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="*" element={page} />
            </Route>
          </Routes>
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
}

const path = () => screen.getByTestId('path').textContent
const goToDialog = () => screen.getByRole('dialog', { name: 'Ir para' })
const goToButton = () => screen.getByRole('button', { name: 'Ir para…' })

async function openGoTo(user: ReturnType<typeof userEvent.setup>) {
  await user.click(goToButton())
  return goToDialog()
}

// A browser's showModal() focuses the element marked autofocus, else the first
// focusable one; the shared jsdom shim only opens the dialog.
const baseShowModal = HTMLDialogElement.prototype.showModal
function focusingShowModal(this: HTMLDialogElement) {
  baseShowModal.call(this)
  const target = this.querySelector<HTMLElement>('[autofocus]')
    ?? this.querySelector<HTMLElement>('a[href], button:not([disabled])')
  target?.focus()
}

beforeEach(() => {
  vaultState = 'ABSENT'
  logoutPending = false
  queue.mockReset()
  queue.mockResolvedValue({ clientMutationId: 'm-1' })
  stubApi()
  HTMLDialogElement.prototype.showModal = focusingShowModal
})
afterEach(() => {
  HTMLDialogElement.prototype.showModal = baseShowModal
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  // One manager for every query client: the next test starts connected.
  onlineManager.setOnline(true)
})

describe('the frame', () => {
  it('keeps the four places in sight, in order, the current one with aria-current', () => {
    renderShell('/budgets')
    const places = screen.getByRole('navigation', { name: 'Navegação principal' })
    const links = within(places).getAllByRole('link')
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
      ['Extrato', '/dashboard'],
      ['Contas', '/accounts'],
      ['Cartões', '/credit-cards'],
      ['Orçamentos', '/budgets'],
    ])
    expect(within(places).getByRole('link', { name: 'Orçamentos' })).toHaveAttribute('aria-current', 'page')
    expect(within(places).getByRole('link', { name: 'Contas' })).not.toHaveAttribute('aria-current')
    expect(screen.queryByRole('button', { name: 'Mais' })).not.toBeInTheDocument()
  })

  it('renders its controls in one header before <main>, never inside it', () => {
    renderShell()
    const main = document.getElementById('main-content')!
    const header = screen.getByRole('button', { name: /Notificações/ }).closest('header')!
    expect(header).toHaveClass('shell-header')
    expect(header.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // "Ir para…" then "Anotar gasto", after the places.
    const order = [...header.querySelectorAll('a, button')].map((element) => element.textContent)
    expect(order.indexOf('Orçamentos')).toBeLessThan(order.findIndex((text) => text?.startsWith('Ir para…')))
    expect(order.at(-1)).toBe('Anotar gasto')
    expect(main.querySelector('header')).toBeNull()
  })

  it('names no list or landmark like a page form label', async () => {
    const user = userEvent.setup()
    renderShell('/transactions')
    await openGoTo(user)
    const forbidden = ['Conta', 'Cartões', 'Transações', ...DESTINATION_GROUPS.map((group) => group.label)]
    for (const role of ['list', 'navigation', 'region', 'group'] as const) {
      for (const name of forbidden) {
        expect(screen.queryAllByRole(role, { name, hidden: true })).toHaveLength(0)
      }
    }
  })
})

describe('Ir para…', () => {
  it('reaches, with the four places, every route of App.tsx', () => {
    const app = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'App.tsx'), 'utf8')
    const routes = [...app.matchAll(/<Route path="([^"]+)"/g)]
      .map((match) => match[1])
      // Outside the frame, the catch-all, and pages of one record reached from their list.
      .filter((route) => !['/login', '/register', '*'].includes(route) && !route.includes(':'))
    const reachable = [...PLACES, ...DESTINATION_GROUPS.flatMap((group) => group.items)].map((item) => item.to)
    expect([...reachable].sort()).toEqual([...routes].sort())
    expect(new Set(reachable).size).toBe(reachable.length)
  })

  it('lists the other destinations in groups, each with a few words, the field focused', async () => {
    const user = userEvent.setup()
    renderShell('/goals')
    const dialog = await openGoTo(user)
    expect(within(dialog).getByRole('textbox', { name: 'Ir para' })).toHaveFocus()
    for (const group of DESTINATION_GROUPS) {
      expect(within(dialog).getByText(group.label)).toBeVisible()
      for (const item of group.items) {
        const link = within(dialog).getByRole('link', { name: item.label })
        expect(link).toHaveAttribute('href', item.to)
        expect(link).toHaveAccessibleDescription(item.words)
      }
    }
    expect(within(dialog).getByRole('link', { name: 'Metas' })).toHaveAttribute('aria-current', 'page')
  })

  it('filters while typing, ignoring accents and case', async () => {
    const user = userEvent.setup()
    renderShell()
    const dialog = await openGoTo(user)
    await user.keyboard('CAMBIO')
    const links = within(dialog).getAllByRole('link', { name: /./ }).filter((link) => link.closest('.goto-results'))
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/exchange-rates'])
    expect(within(dialog).getByRole('status')).toHaveTextContent('1 destino')

    await user.clear(within(dialog).getByRole('textbox'))
    await user.keyboard('zzz')
    expect(within(dialog).getByText(/Nada com esse nome/)).toBeInTheDocument()
  })

  it('opens the first match with Enter and closes', async () => {
    const user = userEvent.setup()
    renderShell()
    await openGoTo(user)
    await user.keyboard('metas{Enter}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(path()).toBe('/goals')
  })

  it('moves through the list with the arrows and goes back to the field on typing', async () => {
    const user = userEvent.setup()
    renderShell()
    const dialog = await openGoTo(user)
    const field = within(dialog).getByRole('textbox')
    await user.keyboard('{ArrowDown}')
    expect(within(dialog).getByRole('link', { name: 'Resumo do mês' })).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(within(dialog).getByRole('link', { name: 'Transações' })).toHaveFocus()
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(field).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(within(dialog).getByRole('link', { name: 'Sincronização offline' })).toHaveFocus()
    await user.keyboard('p')
    expect(field).toHaveFocus()
    await user.keyboard('revis{ArrowDown}{Enter}')
    await waitFor(() => expect(path()).toBe('/forecast'))
  })

  it('closes on Escape and gives the focus back', async () => {
    const user = userEvent.setup()
    renderShell()
    await openGoTo(user)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(goToButton()).toHaveFocus())
  })

  it.each([
    ['Ctrl', '{Control>}k{/Control}'],
    ['Cmd', '{Meta>}k{/Meta}'],
  ])('opens with %s+K from anywhere and returns the focus there', async (_name, keys) => {
    const user = userEvent.setup()
    renderShell()
    const control = screen.getByRole('button', { name: 'Controle da página' })
    control.focus()
    await user.keyboard(keys)
    expect(goToDialog()).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(control).toHaveFocus())
  })

  it('closes when a destination is followed, even the current page', async () => {
    const user = userEvent.setup()
    renderShell('/settings')
    const dialog = await openGoTo(user)
    await user.click(within(dialog).getByRole('link', { name: 'Configurações' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('carries the profile and sign-out', async () => {
    const user = userEvent.setup()
    renderShell()
    const dialog = await openGoTo(user)
    expect(within(dialog).getByRole('link', { name: 'Perfil de Dona Ana' })).toHaveAttribute('href', '/profile')
    expect(within(dialog).getByRole('button', { name: 'Sair da conta' })).toBeInTheDocument()
  })

  it('stays open while a sign-out is on the wire', async () => {
    logoutPending = true
    const user = userEvent.setup()
    renderShell()
    const dialog = await openGoTo(user)
    await user.keyboard('{Escape}')
    await user.click(within(dialog).getByRole('button', { name: 'Fechar' }))
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    expect(goToDialog()).toBeInTheDocument()
  })
})

describe('Anotar gasto', () => {
  async function record(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'Anotar gasto' }))
    const dialog = screen.getByRole('dialog', { name: 'Nova transação' })
    await within(dialog).findByRole('option', { name: 'Alimentação' })
    await user.type(within(dialog).getByLabelText('Valor (BRL)'), '12,50')
    await user.type(within(dialog).getByLabelText('Descrição'), 'Café')
    await user.selectOptions(within(dialog).getByLabelText('Categoria'), 'Alimentação')
    await user.click(within(dialog).getByRole('button', { name: 'Adicionar transação' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  }

  it('saves from any page and leaves the person where they were', async () => {
    const user = userEvent.setup()
    renderShell('/accounts')
    await record(user)
    expect(posted).toHaveLength(1)
    expect(JSON.parse(posted[0])).toMatchObject({ type: 'EXPENSE', amount: 12.5, description: 'Café' })
    expect(path()).toBe('/accounts')
    expect(screen.getByText('Gasto anotado.')).toHaveAttribute('role', 'status')
    expect(queue).not.toHaveBeenCalled()
  })

  it.each(['/transactions', '/dashboard', '/accounts'])(
    'goes into the offline queue when the copy is unlocked offline (%s)',
    async (route) => {
      vaultState = 'UNLOCKED_OFFLINE'
      const user = userEvent.setup()
      renderShell(route)
      await record(user)
      expect(queue).toHaveBeenCalledTimes(1)
      expect(queue.mock.calls[0][0]).toMatchObject({ resourceType: 'TRANSACTION', operation: 'CREATE' })
      expect(posted).toHaveLength(0)
    },
  )

  it('is not covered by "Ir para…" while the form is open', async () => {
    const user = userEvent.setup()
    renderShell()
    await user.click(screen.getByRole('button', { name: 'Anotar gasto' }))
    await user.keyboard('{Control>}k{/Control}')
    expect(screen.queryByRole('dialog', { name: 'Ir para' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Nova transação' })).toBeInTheDocument()
  })
})

/** Everything the app reads that a transaction write can change. */
const DERIVED_FROM_TRANSACTIONS = [
  '/transactions', '/dashboard', '/insights', '/budgets', '/accounts', '/accounts/overview',
  '/forecast', '/reports/annual', '/wishlist/7/analysis', '/settings', '/legacy-conversions',
  '/statement-imports',
]

function DerivedViews() {
  useTransactions({ month: '2026-01', page: 0 })
  useDashboard('2026-01')
  useInsights('2026-01')
  useBudgets('2026-01')
  useAccounts()
  useAccountsOverview()
  useForecast(90, null)
  useAnnualReport(2026)
  usePurchaseAnalysis(7, true)
  useQuery({ queryKey: ['settings'], queryFn: () => api.get('/settings') })
  useConversionInventory({ page: 0 })
  useImportHistory({ page: 0 })
  return <Page />
}

const expenseDialog = () => screen.getByRole('dialog', { name: 'Nova transação' })

async function openExpense(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Anotar gasto' }))
  return expenseDialog()
}

async function typeExpense(user: ReturnType<typeof userEvent.setup>) {
  await user.type(within(expenseDialog()).getByLabelText('Valor (BRL)'), '12,50')
  await user.type(within(expenseDialog()).getByLabelText('Descrição'), 'Café')
}

async function chooseCategory(user: ReturnType<typeof userEvent.setup>) {
  await within(expenseDialog()).findByRole('option', { name: 'Alimentação' })
  await user.selectOptions(within(expenseDialog()).getByLabelText('Categoria'), 'Alimentação')
}

const save = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(within(expenseDialog()).getByRole('button', { name: 'Adicionar transação' }))

const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

describe('after a save from the frame', () => {
  it('asks again for every view derived from transactions that is on screen', async () => {
    const user = userEvent.setup()
    renderShell('/accounts', <DerivedViews />)
    await waitFor(() => expect(read).toEqual(expect.arrayContaining(DERIVED_FROM_TRANSACTIONS)))
    await openExpense(user)
    await typeExpense(user)
    await chooseCategory(user)
    read.length = 0
    await save(user)
    await closed()
    await waitFor(() => expect(DERIVED_FROM_TRANSACTIONS.filter((path) => !read.includes(path))).toEqual([]))
  })
})

/** What each closed or missing copy makes the frame say; none may promise the queue. */
const WITHOUT_QUEUE = [
  ['ABSENT', /não tem cópia offline/],
  ['LOCKED', /cópia offline está bloqueada/],
  ['CORRUPTED', /cópia offline está bloqueada/],
  ['UNLOCKED_ONLINE', /foi aberta com internet/],
] as const

describe('Anotar gasto without a connection', () => {
  it('does not send while the copy is locked, says where to unlock it, and saves once back', async () => {
    vaultState = 'LOCKED'
    const user = userEvent.setup()
    renderShell('/accounts')
    await openExpense(user)
    await typeExpense(user)
    await chooseCategory(user)
    // The connection drops with the form already open.
    goOffline()
    await save(user)

    expect(within(expenseDialog()).getByRole('alert')).toHaveTextContent(
      /cópia offline está bloqueada.*recarregue o Finora.*senha offline/,
    )
    expect(within(expenseDialog()).queryByRole('button', { name: 'Salvando…' })).not.toBeInTheDocument()
    expect(within(expenseDialog()).getByRole('button', { name: 'Cancelar' })).toBeEnabled()
    expect(within(expenseDialog()).getByLabelText('Descrição')).toHaveValue('Café')
    expect(posted).toHaveLength(0)
    expect(queue).not.toHaveBeenCalled()

    goOnline()
    expect(within(expenseDialog()).queryByRole('alert')).not.toBeInTheDocument()
    // Nothing is typed again: the same values go.
    await save(user)
    await closed()
    expect(posted).toHaveLength(1)
    expect(JSON.parse(posted[0])).toMatchObject({ amount: 12.5, description: 'Café', categoryId: 1 })
  })

  it.each(WITHOUT_QUEUE)('neither sends nor hangs with a %s copy, and Cancelar works', async (state, why) => {
    vaultState = state
    const user = userEvent.setup()
    renderShell('/accounts')
    goOffline()
    await openExpense(user)
    await typeExpense(user)
    await save(user)

    const dialog = expenseDialog()
    expect(within(dialog).getByRole('alert')).toHaveTextContent(why)
    // In place of the list that could not be loaded: a short line, not the whole
    // reason a second time and not "choose a category".
    expect(within(dialog).queryByRole('combobox', { name: 'Categoria' })).not.toBeInTheDocument()
    expect(within(dialog).getByRole('group', { name: 'Categoria' })).toHaveTextContent(
      'As categorias não carregaram sem conexão.',
    )
    expect(within(dialog).getAllByText(why)).toHaveLength(1)
    expect(within(dialog).queryByText(/Escolha uma categoria/)).not.toBeInTheDocument()
    expect(posted).toHaveLength(0)
    expect(queue).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    await closed()
  })

  it('loads the categories and saves what was typed when the connection is back', async () => {
    const user = userEvent.setup()
    renderShell('/accounts')
    goOffline()
    await openExpense(user)
    await typeExpense(user)
    goOnline()
    await chooseCategory(user)
    await save(user)
    await closed()
    expect(JSON.parse(posted[0])).toMatchObject({ description: 'Café', categoryId: 1 })
  })

  it('does not send from an unlocked copy once the browser said offline, and saves when back', async () => {
    vaultState = 'UNLOCKED_OFFLINE'
    const user = userEvent.setup()
    renderShell('/accounts')
    await openExpense(user)
    await typeExpense(user)
    await chooseCategory(user)
    // React Query would hold the queued write until the connection returns.
    goOffline()
    await save(user)

    const dialog = expenseDialog()
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      /recarregue o Finora.*senha offline.*o que está digitado aqui se perde/,
    )
    expect(within(dialog).queryByRole('button', { name: 'Salvando…' })).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Cancelar' })).toBeEnabled()
    expect(within(dialog).getByLabelText('Descrição')).toHaveValue('Café')
    expect(queue).not.toHaveBeenCalled()
    expect(posted).toHaveLength(0)

    goOnline()
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
    await save(user)
    await closed()
    expect(queue).toHaveBeenCalledTimes(1)
  })

  it('lets Cancelar close the refused dialog of an unlocked copy', async () => {
    vaultState = 'UNLOCKED_OFFLINE'
    const user = userEvent.setup()
    renderShell('/accounts')
    await openExpense(user)
    goOffline()
    await user.click(within(expenseDialog()).getByRole('button', { name: 'Cancelar' }))
    await closed()
    expect(queue).not.toHaveBeenCalled()
  })

  it('still queues from a copy unlocked after reloading without a connection', async () => {
    vaultState = 'UNLOCKED_OFFLINE'
    // How the copy is unlocked offline: the app was loaded with no connection.
    setOnLine(false)
    const user = userEvent.setup()
    renderShell('/accounts')
    await openExpense(user)
    await typeExpense(user)
    await chooseCategory(user)
    await save(user)
    await closed()
    expect(queue).toHaveBeenCalledTimes(1)
    expect(posted).toHaveLength(0)
  })

  it('lets a write fail with a message, not hang, while reconnecting', async () => {
    vaultState = 'LOCKED'
    const user = userEvent.setup()
    renderShell('/accounts')
    goOffline()
    goOnline()
    expect(document.querySelector('.connection-banner')).toHaveTextContent('Reconectando ao Finora…')
    await openExpense(user)
    await typeExpense(user)
    await chooseCategory(user)
    writesFail = true
    await save(user)
    expect(await within(expenseDialog()).findByRole('alert')).toBeInTheDocument()
    expect(within(expenseDialog()).getByRole('button', { name: 'Adicionar transação' })).toBeEnabled()
    expect(within(expenseDialog()).getByRole('button', { name: 'Cancelar' })).toBeEnabled()
  })

  it('refuses an edit the same way, since it is the same form', async () => {
    const user = userEvent.setup()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <ConnectionProvider>
          <MemoryRouter>
            <TransactionDialog
              open
              editing={{
                id: 3, type: 'EXPENSE', amount: 10, currency: 'BRL', description: 'Pão',
                date: '2026-01-05', category: { ...CATEGORY, type: 'EXPENSE' }, version: 1,
              } as never}
              onClose={() => {}}
            />
          </MemoryRouter>
        </ConnectionProvider>
      </QueryClientProvider>,
    )
    // The form's own reads are still in flight: their answers, arriving after
    // the browser went offline, must not let the save through.
    goOffline()
    await waitFor(() => expect(read).toContain('/settings'))
    await screen.findByRole('option', { name: 'Alimentação' })
    await user.click(screen.getByRole('button', { name: 'Salvar alterações' }))
    expect(screen.getByRole('alert')).toHaveTextContent(/não tem cópia offline/)
    expect(screen.queryByRole('button', { name: 'Salvando…' })).not.toBeInTheDocument()
    expect(posted).toHaveLength(0)
  })
})

describe('what the frame says offline', () => {
  const banner = () => document.querySelector('.connection-banner')

  it.each(WITHOUT_QUEUE)('promises no queue in the banner with a %s copy', (state, why) => {
    vaultState = state
    renderShell('/accounts')
    goOffline()
    expect(banner()).toHaveTextContent(why)
    expect(banner()).not.toHaveTextContent(/ficam na fila/)
  })

  it('keeps the queue sentence for a copy unlocked after reloading without a connection', () => {
    vaultState = 'UNLOCKED_OFFLINE'
    setOnLine(false)
    renderShell('/budgets')
    expect(banner()).toHaveTextContent('ficam na fila até a conexão voltar')
  })

  it.each(['/budgets', '/dashboard', '/accounts'])(
    'promises no queue on %s once the browser said offline to an unlocked copy',
    (route) => {
      vaultState = 'UNLOCKED_OFFLINE'
      renderShell(route)
      goOffline()
      expect(banner()).toHaveTextContent(/nada entra na fila agora/)
      const notice = document.querySelector('.offline-context')!
      expect(notice).toHaveTextContent(/Nada entra na fila agora: recarregue o Finora/)
      for (const promise of [/ficam na fila/, /continua entrando/]) {
        expect(banner()).not.toHaveTextContent(promise)
        expect(notice).not.toHaveTextContent(promise)
      }
    },
  )

  it.each([
    ['/dashboard', 'Modo offline (esta tela é somente leitura)'],
    ['/month-summary', 'Modo offline (esta tela é somente leitura)'],
    ['/accounts', 'Modo offline (esta tela não está disponível)'],
    ['/budgets', 'Modo offline'],
  ])('speaks of %s only and says where "Anotar gasto" goes', (route, label) => {
    vaultState = 'UNLOCKED_OFFLINE'
    renderShell(route)
    const notice = document.querySelector('.offline-context')!
    expect(notice.querySelector('strong')).toHaveTextContent(label, { normalizeWhitespace: true })
    expect(notice.querySelector('strong')!.textContent).toBe(label)
    if (route !== '/budgets') expect(notice).toHaveTextContent('“Anotar gasto” continua entrando na fila')
  })
})

describe('contrast of the grey hints in the frame', () => {
  const sources = dirname(fileURLToPath(import.meta.url))
  const css = (path: string) => readFileSync(join(sources, path), 'utf8')
  const shellCss = css('AppShell.css')
  const indexCss = css('../index.css')

  // Each hint: the rule that colours it, and every surface it is painted on.
  const HINTS = [
    ['Ctrl K', shellCss, '.shell-key', ['bg-page', 'bg-subtle']],
    ['group label', shellCss, '.goto-group-label', ['bg-surface']],
    ['words of a destination', shellCss, '.goto-words', ['bg-surface', 'bg-subtle']],
    ['field placeholder', indexCss, '.textarea::placeholder', ['bg-surface']],
  ] as const

  it.each(['light', 'dark'] as const)('reaches 4.5:1 in the %s theme', (theme) => {
    const block = new RegExp(`:root\\[data-theme='${theme}'\\]\\s*\\{([\\s\\S]*?)\\n\\}`).exec(indexCss)![1]
    const token = (name: string) => new RegExp(`--${name}:\\s*([^;]+);`).exec(block)![1].trim()
    const measured = HINTS.flatMap(([hint, source, selector, surfaces]) => {
      const rule = source.slice(source.indexOf(`${selector} {`))
      const ink = /[^-]color:\s*var\(--([a-z-]+)\)/.exec(rule.slice(0, rule.indexOf('}')))![1]
      return surfaces.map((surface) => ({
        hint,
        pair: `${ink} on ${surface}`,
        ratio: Number(contrast(token(ink), token(surface)).toFixed(2)),
      }))
    })
    expect(measured.filter((m) => m.ratio < 4.5)).toEqual([])
  })
})

describe('AppShell offline unlocked mode', () => {
  it('still renders the unavailable notice on routes that are online only', () => {
    vaultState = 'UNLOCKED_OFFLINE'
    renderShell('/accounts')
    expect(screen.getByText('Conteúdo indisponível offline')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Bloquear dados offline' })).toBeEnabled()
    expect(screen.queryByRole('heading', { name: 'Página' })).not.toBeInTheDocument()
  })

  it.each(['/dashboard', '/month-summary'])(
    'renders %s, blocks its controls and keeps the frame usable',
    async (route) => {
      vaultState = 'UNLOCKED_OFFLINE'
      renderShell(route)
      expect(screen.getByRole('heading', { name: 'Página' })).toBeInTheDocument()
      await waitFor(() => expect(screen.getByRole('button', { name: 'Controle da página' })).toBeDisabled())
      for (const name of [/Notificações/, 'Ir para…', 'Anotar gasto']) {
        expect(screen.getByRole('button', { name })).toBeEnabled()
      }
    },
  )
})
