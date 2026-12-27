/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { onlineManager, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BrowserRouter, Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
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
import { ConnectionProvider, createQueryClient, reportApiReachability } from '../offline/connection'
import { contrast } from '../test/color'
import { DESTINATION_GROUPS } from './appShellDestinations'

const ONLINE_USER = {
  id: 1,
  displayName: 'Dona Ana',
  username: 'dona.ana',
  hasRecoveryCode: true,
  createdAt: '2025-03-14T12:00:00Z',
}

let vaultState = 'ABSENT'
let logoutPending = false
const queue = vi.fn()
let vaultOwner: { id: number; displayName: string; username?: string; email?: string }
/** Undefined is the offline shell: no session answer, only the local copy. */
let sessionUser: typeof ONLINE_USER | undefined

function vaultStub() {
  return {
    state: vaultState,
    owner: vaultOwner,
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
    AUTH_ME_KEY: ['auth', 'me'],
    useCurrentUser: () => ({ data: sessionUser }),
    useLogout: () => ({ ...idle(), isPending: logoutPending }),
    useUpdateProfile: idle,
    useChangePassword: idle,
    useGenerateRecoveryCode: idle,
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
/** True where the test needs the real bell and its count. */
let realBell = false
vi.mock('../features/notifications/NotificationBell', async (importOriginal) => {
  const { default: Bell } = await importOriginal<typeof import('../features/notifications/NotificationBell')>()
  return {
    default: () => (realBell ? <Bell /> : <button type="button">Notificações: nenhuma não lida</button>),
  }
})

const { default: AppShell } = await import('./AppShell')

const CATEGORY = { id: 1, name: 'Alimentação', type: 'EXPENSE', active: true, isDefault: false }
const posted: string[] = []
/** Paths the frame and the page under it read, in the order they were asked. */
const read: string[] = []
/** Set while no request gets an answer. */
let unreachable = false
let unreadCount = 0

function stubApi() {
  posted.length = 0
  read.length = 0
  unreachable = false
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (unreachable) throw new TypeError('Failed to fetch')
      if (method === 'GET') read.push(new URL(url, 'http://test').pathname.replace(/^\/api/, ''))
      if (method !== 'GET' && (url.endsWith('/transactions') || url.includes('/transactions/'))) {
        posted.push(String(init?.body))
      }
      const body = url.includes('/categories') ? [CATEGORY]
        : url.endsWith('/notifications/unread-count') ? { count: unreadCount }
        : url.includes('/settings') ? { baseCurrency: 'BRL' }
          : url.endsWith('/accounts') ? [] : {}
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }),
  )
}

// Offline is "the API does not answer". The browser's flag only picks between
// the two wordings the provider has for that.
function setOnLine(online: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
}
function goOffline() {
  unreachable = true
  setOnLine(false)
  act(() => { reportApiReachability(false) })
}
/** The API stops answering while the computer still has a network. */
function loseApi() {
  unreachable = true
  act(() => { reportApiReachability(false) })
}
function goOnline() {
  unreachable = false
  setOnLine(true)
  act(() => { reportApiReachability(true) })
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
  const client = createQueryClient({ queries: { retry: false } })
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
  realBell = false
  unreadCount = 0
  queue.mockReset()
  queue.mockResolvedValue({ clientMutationId: 'm-1' })
  stubApi()
  vaultOwner = { id: 1, displayName: 'Dona Ana', username: 'dona.ana' }
  sessionUser = ONLINE_USER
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
      ['Início', '/dashboard'],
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

/** The pages of App.tsx that have an address of their own inside the frame. */
function pagesOfTheApp(): string[] {
  const app = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'App.tsx'), 'utf8')
  return [...app.matchAll(/<Route path="([^"]+)"/g)]
    .map((match) => match[1])
    // Outside the frame, the catch-all, and pages of one record reached from their list.
    .filter((route) => !['/login', '/register', '/forgot-password', '*'].includes(route) && !route.includes(':'))
}

const bar = () => screen.getByRole('navigation', { name: 'Navegação principal' })
const menuButton = (name: string) => within(bar()).getByRole('button', { name })
/** The open menu's list, which may be drawn outside the bar. */
const menuLinks = () =>
  [...document.querySelectorAll<HTMLAnchorElement>('[data-slot="navigation-menu-content"] a')]
/** A link of a single menu is named by the page and then its few words. */
const menuLink = (name: string) => screen.getByRole('link', { name: new RegExp(`^${name}`) })
const menusClosed = () => waitFor(() => expect(menuLinks()).toEqual([]))

async function openMenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(menuButton(name))
  await waitFor(() => expect(menuLinks().length).toBeGreaterThan(0))
}

describe('the menus of the bar', () => {
  it('lists, with the four places, every page of App.tsx once', async () => {
    const user = userEvent.setup()
    renderShell()
    const listed = within(bar()).getAllByRole('link').map((link) => link.getAttribute('href'))
    for (const group of DESTINATION_GROUPS) {
      await openMenu(user, group.label)
      expect(menuLinks()).toHaveLength(group.items.length)
      group.items.forEach((item, index) => {
        // All that is written on the link is in its name.
        expect(menuLinks()[index]).toHaveAccessibleName(`${item.label} ${item.words}`)
      })
      listed.push(...menuLinks().map((link) => link.getAttribute('href')))
      await user.keyboard('{Escape}')
      await menusClosed()
    }
    expect(listed).toHaveLength(18)
    expect([...listed].sort()).toEqual(pagesOfTheApp().sort())
  })

  it('stands inside the one navigation landmark, after the four places', async () => {
    const user = userEvent.setup()
    renderShell()
    expect(within(bar()).getAllByRole('button').map((button) => button.textContent?.trim()))
      .toEqual(['Acompanhar', 'Registrar', 'Planejar', 'Ajustes', 'Mais telas'])
    await openMenu(user, 'Planejar')
    expect(screen.getAllByRole('navigation', { hidden: true })).toHaveLength(1)
  })

  it('holds the four groups with their titles in "Mais telas"', async () => {
    const user = userEvent.setup()
    renderShell()
    await openMenu(user, 'Mais telas')
    for (const group of DESTINATION_GROUPS) {
      const list = screen.getByRole('list', { name: `Telas de ${group.label}` })
      expect(within(list).getAllByRole('link').map((link) => link.getAttribute('href')))
        .toEqual(group.items.map((item) => item.to))
    }
    expect(menuLinks()).toHaveLength(14)
  })

  it.each(['{Enter}', ' ', '{ArrowDown}'])(
    'opens with %j, goes on with Tab and closes with Escape back on its button',
    async (key) => {
      const user = userEvent.setup()
      renderShell()
      const button = menuButton('Registrar')
      button.focus()
      await user.keyboard(key)
      await waitFor(() => expect(menuLinks()).toHaveLength(3))
      expect(button).toHaveAttribute('aria-expanded', 'true')
      await user.tab()
      expect(menuLink('Importar extrato')).toHaveFocus()
      await user.keyboard('{Escape}')
      await menusClosed()
      await waitFor(() => expect(button).toHaveFocus())
    },
  )

  it('does not open under the pointer, and keeps one menu open at a time', async () => {
    const user = userEvent.setup()
    renderShell()
    await user.hover(menuButton('Acompanhar'))
    await act(() => new Promise((done) => setTimeout(done, 200)))
    expect(menuLinks()).toEqual([])

    await openMenu(user, 'Acompanhar')
    await user.hover(menuButton('Planejar'))
    await act(() => new Promise((done) => setTimeout(done, 200)))
    expect(menuButton('Acompanhar')).toHaveAttribute('aria-expanded', 'true')
    expect(menuButton('Planejar')).toHaveAttribute('aria-expanded', 'false')

    await user.click(menuButton('Planejar'))
    await waitFor(() => expect(menuLink('Metas')).toBeInTheDocument())
    expect(menuButton('Acompanhar')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('link', { name: /^Relatório anual/ })).not.toBeInTheDocument()
  })

  it('leaves the other menu buttons clickable after the pointer passes over one', async () => {
    const user = userEvent.setup()
    renderShell()
    await openMenu(user, 'Acompanhar')
    const list = menuButton('Acompanhar').closest('ul')!

    await user.hover(menuButton('Registrar'))
    // Base UI blocks the list in a microtask.
    await act(async () => {})
    expect(list.style.pointerEvents).toBe('')

    await user.click(menuButton('Planejar'))
    await waitFor(() => expect(menuLink('Metas')).toBeInTheDocument())
  })

  it.each([
    [1216, 'full'],
    [1100, 'glass'],
    [952, 'joined'],
  ])('fits the line in %ipx as "%s": first the glass alone, then the menus in one', (room, step) => {
    // jsdom lays nothing out: the width each step of the line takes is given.
    const takes: Record<string, number> = { full: 1113, glass: 1041, joined: 725 }
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(room)
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      return Math.max(room, takes[this.getAttribute('data-fit') ?? ''] ?? 0)
    })
    renderShell()
    expect(document.querySelector('.shell-bar')).toHaveAttribute('data-fit', step)
  })

  it('measures the line with the entry button in, so a scroll on the home does not reshape it', () => {
    // The home hides the button while its own entry line is on screen. Here the
    // line holds it only when the measure puts it in.
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      const add = this.querySelector<HTMLElement>('.shell-add')
      const counted = add?.style.display === 'inline-flex'
      return counted && this.getAttribute('data-fit') !== 'joined' ? 1041 : 1000
    })
    renderShell()
    expect(document.querySelector('.shell-bar')).toHaveAttribute('data-fit', 'joined')
    expect(document.querySelector<HTMLElement>('.shell-add')!.style.display).toBe('')
  })

  it('marks the menu that holds the current page, and its link', async () => {
    const user = userEvent.setup()
    renderShell('/goals')
    expect(menuButton('Planejar')).toHaveAttribute('data-current', 'true')
    expect(menuButton('Ajustes')).not.toHaveAttribute('data-current')
    await openMenu(user, 'Planejar')
    expect(menuLink('Metas')).toHaveAttribute('aria-current', 'page')
    expect(menuLink('Previsão')).not.toHaveAttribute('aria-current')
  })

  it('closes when its link changes the page, the focus back on its button', async () => {
    const user = userEvent.setup()
    renderShell()
    await openMenu(user, 'Ajustes')
    await user.click(menuLink('Câmbio'))
    await menusClosed()
    expect(path()).toBe('/exchange-rates')
    await waitFor(() => expect(menuButton('Ajustes')).toHaveFocus())
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument()
  })

  it('closes when the page changes on its own', async () => {
    const user = userEvent.setup()
    function Moving() {
      const navigate = useNavigate()
      move = () => navigate('/goals')
      return <Page />
    }
    let move = () => {}
    renderShell('/dashboard', <Moving />)
    await openMenu(user, 'Ajustes')
    act(() => move())
    await menusClosed()
  })

  it('closes for Ctrl+K, which opens "Ir para…" and then returns to the menu button', async () => {
    const user = userEvent.setup()
    renderShell()
    await openMenu(user, 'Acompanhar')
    await user.tab()
    await user.keyboard('{Control>}k{/Control}')
    expect(goToDialog()).toBeInTheDocument()
    await menusClosed()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(menuButton('Acompanhar')).toHaveFocus())
  })

  it('stays open while the unread count changes', async () => {
    realBell = true
    unreadCount = 1
    document.cookie = 'XSRF-TOKEN=token'
    const user = userEvent.setup()
    const client = createQueryClient({ queries: { retry: false } })
    render(
      <QueryClientProvider client={client}>
        <ConnectionProvider>
          <MemoryRouter initialEntries={['/dashboard']}>
            <Routes>
              <Route element={<AppShell />}>
                <Route path="*" element={<Page />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </ConnectionProvider>
      </QueryClientProvider>,
    )
    await screen.findByRole('button', { name: 'Notificações: 1 não lidas' })
    await openMenu(user, 'Planejar')
    unreadCount = 5
    await act(() => client.invalidateQueries())
    await screen.findByRole('button', { name: 'Notificações: 5 não lidas' })
    expect(menuButton('Planejar')).toHaveAttribute('aria-expanded', 'true')
    expect(menuLink('Metas')).toBeInTheDocument()
  })
})

describe('Ir para…', () => {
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

  it('rules its rows in the border colour, not the text colour', async () => {
    const user = userEvent.setup()
    renderShell()
    const rows = within(await openGoTo(user)).getAllByRole('listitem')
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) expect(row).toHaveClass('border-b', 'border-border')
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

describe('Anotar gasto while its save is unanswered', () => {
  /** On the real router and history: `/goals`, then `/dashboard` with the save out. */
  async function sendFromTheFrame() {
    const respond = vi.mocked(fetch).getMockImplementation()!
    let answer = () => {}
    let sends = 0
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if ((init?.method ?? 'GET') !== 'GET' && String(input).endsWith('/transactions')) {
        sends += 1
        await new Promise<void>((done) => { answer = done })
      }
      return respond(input, init)
    })
    document.cookie = 'XSRF-TOKEN=token'
    window.history.replaceState(null, '', '/goals')
    const user = userEvent.setup()
    render(
      <QueryClientProvider client={createQueryClient({ queries: { retry: false } })}>
        <ConnectionProvider>
          <BrowserRouter>
            <Routes>
              <Route element={<AppShell />}>
                <Route path="/goals" element={<><Page /><Link to="/dashboard">Ao painel</Link></>} />
                <Route path="*" element={<Page />} />
              </Route>
            </Routes>
          </BrowserRouter>
        </ConnectionProvider>
      </QueryClientProvider>,
    )
    await user.click(screen.getByRole('link', { name: 'Ao painel' }))
    await user.click(screen.getByRole('button', { name: 'Anotar gasto' }))
    const form = within(screen.getByRole('dialog', { name: 'Nova transação' }))
    await form.findByRole('option', { name: 'Alimentação' })
    await user.type(form.getByLabelText('Valor (BRL)'), '40')
    await user.type(form.getByLabelText('Descrição'), 'Mercado')
    await user.selectOptions(form.getByLabelText('Categoria'), '1')
    await user.click(form.getByRole('button', { name: 'Adicionar transação' }))
    await waitFor(() => expect(sends).toBe(1))
    return { user, form, sends: () => sends, answer: () => act(async () => answer()) }
  }

  const back = async () => {
    await act(async () => {
      window.history.back()
      await new Promise((done) => setTimeout(done, 100))
    })
  }

  it.each([
    ['the back button', async () => { await back() }],
    ['its link to Cartões', async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('link', { name: 'Registre na área de Cartões' }))
    }],
  ])('stays through %s', async (_what, leave) => {
    const { user, form, sends, answer } = await sendFromTheFrame()

    await leave(user)

    await waitFor(() => expect(window.location.pathname).toBe('/dashboard'))
    expect(screen.getByRole('dialog', { name: 'Nova transação' })).toBeInTheDocument()
    expect(form.getByLabelText('Descrição')).toHaveValue('Mercado')
    expect(form.getByRole('button', { name: 'Salvando…' })).toBeDisabled()
    expect(sends()).toBe(1)

    await answer()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await back()
    await waitFor(() => expect(path()).toBe('/goals'))
  })
})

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
  ['UNLOCKED_ONLINE', /foi aberta com ele respondendo/],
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
      'As categorias não carregaram porque o Finora não respondeu.',
    )
    expect(within(dialog).getAllByText(why)).toHaveLength(1)
    expect(within(dialog).queryByText(/Escolha uma categoria/)).not.toBeInTheDocument()
    expect(posted).toHaveLength(0)
    expect(queue).not.toHaveBeenCalled()
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    await user.click(screen.getByRole('button', { name: 'Descartar' }))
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

  it('queues from an unlocked copy when the API stops answering with the form open', async () => {
    vaultState = 'UNLOCKED_OFFLINE'
    const user = userEvent.setup()
    renderShell('/accounts')
    await openExpense(user)
    await typeExpense(user)
    await chooseCategory(user)
    goOffline()
    await save(user)

    await closed()
    expect(queue).toHaveBeenCalledTimes(1)
    expect(queue.mock.calls[0][0]).toMatchObject({ resourceType: 'TRANSACTION', operation: 'CREATE' })
    expect(posted).toHaveLength(0)
  })

  it('lets Cancelar close the dialog of an unlocked copy offline without queueing', async () => {
    vaultState = 'UNLOCKED_OFFLINE'
    const user = userEvent.setup()
    renderShell('/accounts')
    await openExpense(user)
    goOffline()
    await user.click(within(expenseDialog()).getByRole('button', { name: 'Cancelar' }))
    await closed()
    expect(queue).not.toHaveBeenCalled()
  })

  it('lets a write fail with a message, not hang, while reconnecting', async () => {
    vaultState = 'LOCKED'
    const user = userEvent.setup()
    renderShell('/accounts')
    await openExpense(user)
    await typeExpense(user)
    await chooseCategory(user)
    loseApi()
    expect(document.querySelector('.connection-banner')).toHaveTextContent('Reconectando ao Finora…')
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
    await waitFor(() => expect(read).toContain('/settings'))
    await screen.findByRole('option', { name: 'Alimentação' })
    goOffline()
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

  it('keeps the queue sentence for a copy unlocked after reloading without a connection', async () => {
    vaultState = 'UNLOCKED_OFFLINE'
    unreachable = true
    setOnLine(false)
    renderShell('/budgets')
    await waitFor(() => expect(banner()).toHaveTextContent('ficam na fila até ele voltar'))
  })

  it.each([
    ['/budgets', /As alterações desta tela ficam na fila/],
    ['/accounts', /continua entrando na fila/],
  ])(
    'still promises the queue on %s when the API is lost with an unlocked copy open',
    (route, promise) => {
      vaultState = 'UNLOCKED_OFFLINE'
      renderShell(route)
      goOffline()
      expect(banner()).toHaveTextContent('ficam na fila até ele voltar')
      expect(document.querySelector('.offline-context')).toHaveTextContent(promise)
    },
  )

  it('says it once on the statement, with the way to try again', () => {
    vaultState = 'UNLOCKED_OFFLINE'
    renderShell('/dashboard')
    goOffline()
    expect(banner()).toBeNull()
    const notice = document.querySelector('.offline-context') as HTMLElement
    expect(notice).toHaveTextContent('continua entrando na fila')
    expect(within(notice).getByRole('button', { name: 'Tentar novamente' })).toBeEnabled()
  })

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
  const indexCss = css('../index.css')
  const kitCss = css('../kit.css')

  // Each hint is a kit part's text in a kit colour, on these surfaces.
  const HINTS = [
    ['Ctrl K', 'muted-foreground', ['bg-page', 'bg-subtle']],
    ['group label', 'muted-foreground', ['bg-surface']],
    ['words of a destination', 'muted-foreground', ['bg-surface', 'bg-subtle']],
    ['field placeholder', 'muted-foreground', ['bg-surface']],
  ] as const

  it.each(['light', 'dark'] as const)('reaches 4.5:1 in the %s theme', (theme) => {
    const block = new RegExp(`:root\\[data-theme='${theme}'\\]\\s*\\{([\\s\\S]*?)\\n\\}`).exec(indexCss)![1]
    const token = (name: string) => new RegExp(`--${name}:\\s*([^;]+);`).exec(block)![1].trim()
    const measured = HINTS.flatMap(([hint, colour, surfaces]) => {
      const ink = new RegExp(`--color-${colour}:\\s*var\\(--([a-z-]+)\\)`).exec(kitCss)![1]
      return surfaces.map((surface) => ({
        hint,
        pair: `${ink} on ${surface}`,
        ratio: Number(contrast(token(ink), token(surface)).toFixed(2)),
      }))
    })
    expect(measured.filter((m) => m.ratio < 4.5)).toEqual([])
  })

  it('writes every one of them in that colour', async () => {
    const user = userEvent.setup()
    renderShell()
    expect(goToButton().querySelector('kbd')).toHaveClass('text-muted-foreground')
    const dialog = await openGoTo(user)
    expect(within(dialog).getByText('Planejar')).toHaveClass('text-muted-foreground')
    expect(within(dialog).getByText('quanto já juntei')).toHaveClass('text-muted-foreground')
    expect(within(dialog).getByRole('textbox')).toHaveClass('placeholder:text-muted-foreground')
  })
})

describe('AppShell account identity', () => {
  /** The identity block, at the foot of "Ir para…". */
  async function openIdentity(user = userEvent.setup()): Promise<HTMLElement> {
    const dialog = await openGoTo(user)
    return within(dialog).getByRole('link', { name: /^Perfil de / })
  }

  it('shows the username under the name, described to assistive technology, and no e-mail wording', async () => {
    renderShell()
    const identity = await openIdentity()

    expect(within(identity).getByText('dona.ana')).toBeVisible()
    expect(identity).toHaveAccessibleDescription('dona.ana')
    expect(document.body).not.toHaveTextContent(/e-mail/i)
  })

  it('shows a migrated e-mail-looking username verbatim, whole in the tooltip', async () => {
    sessionUser = { ...ONLINE_USER, username: 'ana+antiga@example.test' }
    renderShell()
    const identity = await openIdentity()

    expect(within(identity).getByText('ana+antiga@example.test')).toBeVisible()
    expect(identity).toHaveAttribute('title', 'Dona Ana (ana+antiga@example.test): abrir perfil')
  })

  it.each([
    ['o e-mail gravado num dono antigo', { email: 'antiga@example.test' }, 'antiga@example.test'],
    ['o username de um dono novo', { username: 'dona.nova' }, 'dona.nova'],
    ['o username quando há os dois', { username: 'dona.nova', email: 'x@example.test' }, 'dona.nova'],
  ])('offline, shows %s as the username', async (_case, names, expected) => {
    vaultState = 'UNLOCKED_OFFLINE'
    sessionUser = undefined
    vaultOwner = { id: 1, displayName: 'Dona Antiga', ...names }
    renderShell()
    const identity = await openIdentity()

    expect(within(identity).getByText('Dona')).toBeInTheDocument()
    expect(within(identity).getByText(expected)).toBeInTheDocument()
  })

  it('closes "Ir para…" when the profile link is chosen on the profile page', async () => {
    const user = userEvent.setup()
    renderShell('/profile')

    await user.click(await openIdentity(user))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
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
