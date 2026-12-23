import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import HomePage from '../features/home/HomePage'
import { addDays } from '../features/home/model'
import { todayIso } from '../lib/month'
import { ConnectionProvider, createQueryClient, reportApiReachability } from '../offline/connection'
import { setOfflineUnlocked } from '../offline/session'
import AppShell from './AppShell'

/**
 * The new header and home in the Windows app: nothing offers the offline queue,
 * a save with no answer says so, and reading the copy stays whole.
 */

let vaultState = 'ABSENT'
const queue = vi.fn()

function vaultStub() {
  return {
    state: vaultState, owner: null, counts: { total: 0 }, entries: [], mappings: [],
    updatedAt: null, lock: vi.fn(), queue,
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
    useCurrentUser: () => ({
      data: { id: 1, displayName: 'Dona', username: 'dona.sintetica', hasRecoveryCode: true },
    }),
    useLogout: idle,
    useGenerateRecoveryCode: idle,
  }
})
vi.mock('../pwa/PwaProvider', () => ({ usePwa: () => ({ updateAvailable: false }) }))
vi.mock('../offline/useVaultRemoval', () => ({
  useVaultRemoval: () => ({ risk: 'NO_LOCAL_COPY', settling: false, confirming: false }),
}))
vi.mock('../offline/VaultDeletionDialog', () => ({ default: () => null }))
vi.mock('../features/offline-sync/useReplayTriggers', () => ({ useReplayTriggers: () => undefined }))
vi.mock('../features/offline-sync/SyncIndicator', () => ({ default: () => null }))
vi.mock('../features/notifications/NotificationBell', () => ({ default: () => null }))

const BANNER = 'Sem resposta do Finora. Nada novo pode ser salvo agora.'
const NOT_SAVED = 'O Finora não respondeu: nada foi salvo.'
const TODAY = todayIso()
const DUE = addDays(TODAY, -5)
const CATEGORY = { id: 1, name: 'Alimentação', type: 'EXPENSE', active: true }
const browserAgent = navigator.userAgent

/** True while no request gets an answer. */
let unreachable = false
const posted: string[] = []

function api(path: string, month: string | null) {
  if (path === '/categories') return [CATEGORY]
  if (path === '/settings') return { baseCurrency: 'BRL' }
  if (path === '/accounts') {
    return [{ id: 1, name: 'Conta', currency: 'BRL', currentBalance: 100, archived: false }]
  }
  if (path === '/dashboard') {
    return { baseCurrency: 'BRL', accountBalances: { byCurrency: [{ currency: 'BRL', amount: 100 }], converted: null } }
  }
  if (path === '/forecast') {
    const bill = {
      date: TODAY, dueDate: DUE, dueStatus: 'LATE', currency: 'BRL', accountId: 1, accountName: 'Conta',
      unassigned: false, likelyRecorded: false, balanceAfter: 90, transactionId: null,
    }
    return {
      from: TODAY, to: addDays(TODAY, 30), baseCurrency: 'BRL', byCurrency: [],
      events: [
        {
          ...bill, description: 'Aluguel', amount: -10, source: 'RECURRING_ACCOUNT_OCCURRENCE',
          commitmentId: 7, scheduledDate: DUE, invoiceId: null, creditCardId: null,
        },
        {
          ...bill, description: 'Fatura Azul', amount: -20, source: 'CARD_INVOICE',
          commitmentId: null, scheduledDate: null, invoiceId: 3, creditCardId: 2,
        },
      ],
    }
  }
  if (path === '/transactions') {
    const content = DUE.startsWith(month ?? '')
      ? [{ id: 4, type: 'EXPENSE', amount: 5, currency: 'BRL', date: DUE, description: 'Pão', category: CATEGORY }]
      : []
    return { content, totalElements: content.length }
  }
  return path === '/commitments' ? [] : {}
}

beforeEach(() => {
  Object.defineProperty(navigator, 'userAgent', {
    value: 'Mozilla/5.0 Chrome/140.0 Electron/38.0.0 Safari/537.36',
    configurable: true,
  })
  vaultState = 'ABSENT'
  unreachable = false
  posted.length = 0
  queue.mockReset()
  setOfflineUnlocked(false)
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (unreachable) throw new TypeError('Failed to fetch')
      const url = new URL(String(input), 'http://test')
      const path = url.pathname.replace(/^\/api/, '')
      if (init?.method === 'POST' && path === '/transactions') posted.push(String(init.body))
      return new Response(JSON.stringify(api(path, url.searchParams.get('month'))), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
})

afterEach(() => {
  Object.defineProperty(navigator, 'userAgent', { value: browserAgent, configurable: true })
  setOfflineUnlocked(false)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  onlineManager.setOnline(true)
})

function renderShell(path: string, page: ReactNode = <p>Página</p>) {
  const client = createQueryClient({ queries: { retry: false } })
  render(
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

/** The computer has no network and the API does not answer. */
function goOffline() {
  unreachable = true
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  act(() => reportApiReachability(false))
}
/** Only the API stops answering: the usual case on this computer. */
function loseApi() {
  unreachable = true
  act(() => reportApiReachability(false))
}
function goOnline() {
  unreachable = false
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  act(() => reportApiReachability(true))
}

/** The copy was unlocked without a connection: the client refuses every write. */
function openCopyOffline() {
  vaultState = 'UNLOCKED_OFFLINE'
  setOfflineUnlocked(true)
}

const dialog = () => within(screen.getByRole('dialog', { name: 'Nova transação' }))
const banner = () => document.querySelector('.connection-banner span')
const offlineNotice = () => document.querySelector('.offline-context')!

async function openExpense(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Anotar gasto' }))
  await user.type(dialog().getByLabelText('Valor (BRL)'), '12,50')
  await user.type(dialog().getByLabelText('Descrição'), 'Café')
}
async function chooseCategory(user: ReturnType<typeof userEvent.setup>) {
  await dialog().findByRole('option', { name: 'Alimentação' })
  await user.selectOptions(dialog().getByLabelText('Categoria'), 'Alimentação')
}
const save = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(dialog().getByRole('button', { name: 'Adicionar transação' }))

async function expectRefused() {
  await waitFor(() => expect(dialog().getByRole('alert').textContent).toBe(NOT_SAVED))
  expect(dialog().getByLabelText('Valor (BRL)')).toHaveValue('12,50')
  expect(dialog().getByLabelText('Descrição')).toHaveValue('Café')
  expect(posted).toHaveLength(0)
  expect(queue).not.toHaveBeenCalled()
}

async function expectSaved(user: ReturnType<typeof userEvent.setup>) {
  await save(user)
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(posted).toHaveLength(1)
  expect(JSON.parse(posted[0])).toMatchObject({ amount: 12.5, description: 'Café', categoryId: 1 })
  expect(queue).not.toHaveBeenCalled()
}

describe('the header in the Windows app', () => {
  it.each(['ABSENT', 'LOCKED', 'CORRUPTED', 'UNLOCKED_ONLINE', 'UNLOCKED_OFFLINE'])(
    'says the same sentence in the banner with a %s copy, on the home too',
    (state) => {
      vaultState = state
      renderShell('/dashboard')
      goOffline()

      expect(banner()?.textContent).toBe(BANNER)
      expect(document.body).not.toHaveTextContent(/fila|senha offline/)
    },
  )

  it.each([
    ['the API is lost', loseApi],
    ['the network is lost too', goOffline],
  ])('"Anotar gasto" saves nothing and keeps the form when %s', async (_case, drop) => {
    const user = userEvent.setup()
    renderShell('/accounts')
    await openExpense(user)
    await chooseCategory(user)
    drop()
    await save(user)

    await expectRefused()
    goOnline()
    await expectSaved(user)
  })

  it('says the same when the dialog opens with no answer and no categories', async () => {
    const user = userEvent.setup()
    renderShell('/accounts')
    loseApi()
    await openExpense(user)
    await save(user)

    await expectRefused()
    goOnline()
    await chooseCategory(user)
    await expectSaved(user)
  })

  it('from a copy unlocked offline, asks the connection again and saves once it answers', async () => {
    openCopyOffline()
    const asked = vi.fn()
    window.addEventListener('finora:retry-connection', asked)
    const user = userEvent.setup()
    renderShell('/accounts')
    await openExpense(user)
    await chooseCategory(user)
    await save(user)

    await expectRefused()
    // What brings the session check, and with it the copy, back online.
    expect(asked).toHaveBeenCalled()
    window.removeEventListener('finora:retry-connection', asked)
    vaultState = 'UNLOCKED_ONLINE'
    setOfflineUnlocked(false)
    goOnline()
    await expectSaved(user)
  })

  it.each([
    ['/budgets', 'Modo offline (somente leitura)'],
    ['/dashboard', 'Modo offline (somente leitura)'],
    ['/goals', 'Modo offline (somente leitura)'],
    ['/offline-sync', 'Modo offline'],
    ['/accounts', 'Modo offline (esta tela não está disponível)'],
  ])('labels %s offline without speaking of a queue', (route, label) => {
    openCopyOffline()
    renderShell(route)

    expect(offlineNotice().querySelector('strong')!.textContent).toBe(label)
    expect(offlineNotice()).not.toHaveTextContent(/fila/)
  })
})

describe('the home in the Windows app, with the copy unlocked offline', () => {
  it('says that answering and writing need a connection', async () => {
    openCopyOffline()
    renderShell('/dashboard', <HomePage />)

    expect(await screen.findByText('Responder e anotar aqui só funcionam quando o Finora está respondendo.')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/entra na fila/)
  })

  it('refuses the writing line and the bill actions and keeps the reading buttons', async () => {
    openCopyOffline()
    const user = userEvent.setup()
    renderShell('/dashboard', <HomePage />)

    await user.click(await screen.findByRole('button', { name: /Aluguel/ }))
    const rent = within(screen.getByRole('article', { name: 'Aluguel' }))
    expect(screen.getByRole('button', { name: 'Anotar' })).toBeDisabled()
    expect(rent.getByRole('button', { name: /^Paguei: lançar/ })).toBeDisabled()
    expect(rent.getByRole('button', { name: 'Não vou pagar' })).toBeDisabled()
    await user.click(await rent.findByRole('button', { name: /^Ver lançamentos/ }))
    expect(rent.getByText('Pão')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Fatura Azul/ }))
    const invoice = within(screen.getByRole('article', { name: 'Fatura Azul' }))
    expect(invoice.getByRole('button', { name: /^Registrar pagamento/ })).toBeDisabled()

    const older = screen.getByRole('button', { name: 'Lançamentos antigos' })
    expect(older).toBeEnabled()
    await user.click(older)
    expect(screen.getByRole('link', { name: 'Ver todos em Transações' })).toBeInTheDocument()
    expect(posted).toHaveLength(0)
    expect(queue).not.toHaveBeenCalled()
  })
})

describe('the web app is unchanged', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'userAgent', { value: browserAgent, configurable: true })
  })

  it('keeps the queue in the banner, the label and the home sentence', async () => {
    openCopyOffline()
    renderShell('/budgets', <HomePage />)
    goOffline()

    expect(banner()).toHaveTextContent('ficam na fila até ele voltar')
    expect(offlineNotice().querySelector('strong')!.textContent).toBe('Modo offline')
    expect(offlineNotice()).toHaveTextContent('As alterações desta tela ficam na fila até o Finora voltar.')
    expect(await screen.findByText(/Para anotar, use “Anotar gasto” no topo: entra na fila\./)).toBeInTheDocument()
  })
})
