/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
vi.mock('../offline/connection', () => ({
  useConnection: () => ({ state: 'ONLINE', retry: vi.fn() }),
  // The API client reports every answer it gets.
  reportApiReachability: vi.fn(),
}))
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

function stubApi() {
  posted.length = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST' && url.endsWith('/transactions')) posted.push(String(init.body))
      const body = url.includes('/categories') ? [CATEGORY]
        : url.includes('/settings') ? { baseCurrency: 'BRL' }
          : url.includes('/accounts') ? [] : {}
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }),
  )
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

function renderShell(path = '/dashboard') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="*" element={<Page />} />
          </Route>
        </Routes>
      </MemoryRouter>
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
