import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BrowserRouter, MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { todayIso } from '../../lib/month'
import { ConnectionProvider, createQueryClient, reportApiReachability } from '../../offline/connection'
import { AUTH_ME_KEY } from '../auth/api'
import RequireAuth from '../auth/RequireAuth'
import InvoiceDetailPage from './InvoiceDetailPage'

/** Chromium's Esc: the keydown and, unless refused, `cancel` and the native close. */
function pressEscape(dialog: HTMLElement, { refusable = true } = {}) {
  if (!fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })) return
  const cancel = new Event('cancel', { cancelable: refusable })
  fireEvent(dialog, cancel)
  if (!cancel.defaultPrevented) act(() => (dialog as HTMLDialogElement).close())
}

/**
 * A payment or an adjustment that Finora has not answered yet cannot be left
 * behind: the person sees the answer in the form that asked for it, and only
 * then decides to send again. Synthetic data.
 */

const LOST = 'Não deu para confirmar se foi salvo. Confira antes de tentar de novo.'
const REFUSED = 'O pagamento excede o saldo disponível.'

const invoiceOf = (outstanding: number) => ({
  id: 9, cardId: 1, currency: 'BRL', referenceMonth: '2031-03', closingDate: '2031-03-10',
  dueDate: '2031-03-17', status: 'CLOSED', purchaseTotal: 300, adjustmentsNet: 0, invoiceTotal: 300,
  amountPaid: 300 - outstanding, outstandingAmount: outstanding, installmentCount: 0,
})
const CARD = {
  id: 1, name: 'Cartão Sintético', issuer: null, brand: 'VISA', lastFourDigits: '4242', currency: 'BRL',
  closingDay: 10, dueDay: 17, defaultPaymentAccountId: 1, defaultPaymentAccountName: 'Conta',
  archived: false,
  limit: { currency: 'BRL', creditLimit: 5000, usedLimit: 0, availableLimit: 5000, utilizationPercent: 0 },
  currentCycle: { invoiceId: 9, referenceMonth: '2031-03', closingDate: '2031-03-10', dueDate: '2031-03-17' },
  nextDueInvoice: null,
}
const ACCOUNT = { id: 1, name: 'Conta', currency: 'BRL', currentBalance: 1000, archived: false }
const USER = { id: 1, displayName: 'Ana', username: 'ana', hasRecoveryCode: true, createdAt: '2025-03-14T12:00:00Z' }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

interface Write {
  path: string
  accept: () => Promise<void>
  refuse: () => Promise<void>
  drop: () => Promise<void>
}

const server = {
  down: false,
  outstanding: 300,
  accounts: null as null | Promise<Response>,
  writes: [] as Write[],
}

async function settle(run: () => void) {
  await act(async () => {
    run()
    await new Promise((done) => setTimeout(done, 0))
  })
}

beforeEach(() => {
  Object.assign(server, { down: false, outstanding: 300, accounts: null, writes: [] })
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^\/api/, '').split('?')[0]
      if (server.down) throw new TypeError('Failed to fetch')
      if ((init?.method ?? 'GET') !== 'GET') {
        const body = JSON.parse(String(init?.body)) as { amount: number }
        return new Promise<Response>((resolve, reject) => {
          server.writes.push({
            path,
            accept: () =>
              settle(() => {
                if (path.endsWith('/payments')) server.outstanding -= body.amount
                resolve(json({}))
              }),
            refuse: () => settle(() => resolve(json({ detail: REFUSED }, 422))),
            drop: () => settle(() => reject(new TypeError('Failed to fetch'))),
          })
        })
      }
      if (path === '/auth/me') return json(USER)
      if (path === '/accounts') return server.accounts ?? json([ACCOUNT])
      if (path === '/categories') return json([{ id: 1, name: 'Tarifas', type: 'EXPENSE', active: true }])
      if (path === '/credit-cards/1') return json(CARD)
      if (path === '/credit-cards/1/invoices/9') {
        return json({ invoice: invoiceOf(server.outstanding), installments: [], adjustments: [], payments: [] })
      }
      return json({})
    }),
  )
})

// A lost save is remembered until one of the same route is answered; no test
// here depends on it, and each file has its own client module.
afterEach(() => {
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

function renderPage({ gate = false } = {}) {
  const client = createQueryClient({ queries: { retry: false } })
  const page = <InvoiceDetailPage />
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <MemoryRouter initialEntries={['/credit-cards/1/invoices/9']}>
          <Routes>
            <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={gate ? <RequireAuth>{page}</RequireAuth> : page} />
            <Route path="/login" element={<p>Entrar</p>} />
          </Routes>
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  return client
}

type User = ReturnType<typeof userEvent.setup>

const PAYMENT = 'Pagar fatura de março de 2031'
const dialogNamed = (name: string) => screen.getByRole('dialog', { name })
const inDialog = (name: string) => within(dialogNamed(name))
const sentTo = (suffix: string) => server.writes.filter((write) => write.path.endsWith(suffix))

async function openPayment(user: User) {
  await user.click(await screen.findByRole('button', { name: 'Pagar fatura' }))
  await inDialog(PAYMENT).findByRole('option', { name: /^Conta — saldo/ })
}

async function sendPartialPayment(user: User, amount = '100') {
  await openPayment(user)
  await user.click(inDialog(PAYMENT).getByRole('button', { name: 'Valor parcial' }))
  await user.type(inDialog(PAYMENT).getByLabelText('Valor parcial (BRL)'), amount)
  await user.click(inDialog(PAYMENT).getByRole('button', { name: 'Confirmar pagamento' }))
  await waitFor(() => expect(sentTo('/payments')).toHaveLength(1))
  await inDialog(PAYMENT).findByRole('button', { name: 'Salvando…' })
}

async function sendAdjustment(user: User) {
  await user.click(await screen.findByRole('button', { name: 'Novo ajuste' }))
  const dialog = inDialog('Novo ajuste')
  await dialog.findByRole('option', { name: 'Tarifas' })
  await user.selectOptions(dialog.getByLabelText('Categoria'), '1')
  await user.type(dialog.getByLabelText('Valor (BRL)'), '12,50')
  await user.type(dialog.getByLabelText('Descrição'), 'Anuidade')
  await user.click(dialog.getByRole('button', { name: 'Registrar ajuste' }))
  await waitFor(() => expect(sentTo('/adjustments')).toHaveLength(1))
  await dialog.findByRole('button', { name: 'Salvando…' })
}

/** Esc twice, Fechar, Cancelar. */
async function tryToLeave(user: User, name: string) {
  pressEscape(dialogNamed(name))
  pressEscape(dialogNamed(name), { refusable: false })
  await user.click(inDialog(name).getByRole('button', { name: 'Fechar' }))
  await user.click(inDialog(name).getByRole('button', { name: 'Cancelar' }))
}

describe('a payment still being answered', () => {
  it('keeps its dialog through Esc, Fechar and Cancelar, and is sent once', async () => {
    const user = userEvent.setup()
    renderPage()
    await sendPartialPayment(user)

    await tryToLeave(user, PAYMENT)
    await user.click(inDialog(PAYMENT).getByRole('button', { name: 'Salvando…' }))

    expect(dialogNamed(PAYMENT)).toBeInTheDocument()
    expect(sentTo('/payments')).toHaveLength(1)
  })

  it('closes when accepted, shows the new balance and reopens from it', async () => {
    const user = userEvent.setup()
    renderPage()
    await sendPartialPayment(user)
    await tryToLeave(user, PAYMENT)

    await sentTo('/payments')[0].accept()

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await openPayment(user)
    expect(inDialog(PAYMENT).getByRole('button', { name: /^Total em aberto/ })).toHaveTextContent('R$ 200,00')
  })

  it('shows a refusal in the same dialog, values intact, and can be closed again', async () => {
    const user = userEvent.setup()
    renderPage()
    await sendPartialPayment(user)
    await tryToLeave(user, PAYMENT)

    await sentTo('/payments')[0].refuse()

    expect(await inDialog(PAYMENT).findByRole('alert')).toHaveTextContent(REFUSED)
    expect(inDialog(PAYMENT).getByLabelText('Valor parcial (BRL)')).toHaveValue('100')
    expect(inDialog(PAYMENT).getByLabelText('Data do pagamento')).toHaveValue(todayIso())
    await user.click(inDialog(PAYMENT).getByRole('button', { name: 'Cancelar' }))
    await user.click(screen.getByRole('button', { name: 'Descartar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('says it could not confirm when the connection drops, and can be closed', async () => {
    const user = userEvent.setup()
    renderPage()
    await sendPartialPayment(user)
    server.down = true

    await sentTo('/payments')[0].drop()

    expect(await inDialog(PAYMENT).findByRole('alert')).toHaveTextContent(LOST)
    expect(inDialog(PAYMENT).getByLabelText('Valor parcial (BRL)')).toHaveValue('100')
    pressEscape(dialogNamed(PAYMENT))
    // The payment may have been recorded: the question cannot say otherwise.
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent('não foram salvos')
    await user.click(screen.getByRole('button', { name: 'Descartar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('can be closed, with the same warning, once Finora stops answering', async () => {
    const user = userEvent.setup()
    renderPage()
    await sendPartialPayment(user)
    server.down = true

    act(() => reportApiReachability(false))

    expect(inDialog(PAYMENT).getByRole('alert')).toHaveTextContent(LOST)
    await user.click(inDialog(PAYMENT).getByRole('button', { name: 'Fechar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(sentTo('/payments')).toHaveLength(1)
  })

  it.each([
    ['accepted', (write: Write) => write.accept()],
    ['refused', (write: Write) => write.refuse()],
  ])('left behind that way and later %s does not touch the reopened form', async (_how, answer) => {
    const user = userEvent.setup()
    renderPage()
    await sendPartialPayment(user)
    server.down = true
    act(() => reportApiReachability(false))
    await user.click(inDialog(PAYMENT).getByRole('button', { name: 'Cancelar' }))
    server.down = false
    act(() => reportApiReachability(true))

    await openPayment(user)
    const clean = () => {
      expect(inDialog(PAYMENT).getByRole('button', { name: 'Confirmar pagamento' })).toBeEnabled()
      expect(inDialog(PAYMENT).getByRole('button', { name: 'Fechar' })).toBeEnabled()
      expect(inDialog(PAYMENT).queryByRole('alert')).not.toBeInTheDocument()
    }
    clean()

    await answer(sentTo('/payments')[0])

    clean()
  })

  it('does not outlive a lost session', async () => {
    const user = userEvent.setup()
    const client = renderPage({ gate: true })
    await sendPartialPayment(user)

    await settle(() => client.setQueryData(AUTH_ME_KEY, null))

    expect(await screen.findByText('Entrar')).toBeInTheDocument()
    expect(document.querySelector('dialog')).toBeNull()
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    document.body.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(false)
    await sentTo('/payments')[0].accept()
    expect(screen.getByText('Entrar')).toBeInTheDocument()
  })
})

describe('a payment still being answered, and the back button', () => {
  it('stays through back, is sent once, and back works after the answer', async () => {
    window.history.replaceState(null, '', '/inicio')
    window.history.pushState(null, '', '/credit-cards/1/invoices/9')
    const user = userEvent.setup()
    render(
      <QueryClientProvider client={createQueryClient({ queries: { retry: false } })}>
        <ConnectionProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
              <Route path="/inicio" element={<p>Início</p>} />
            </Routes>
          </BrowserRouter>
        </ConnectionProvider>
      </QueryClientProvider>,
    )
    await sendPartialPayment(user)
    const back = () => act(async () => {
      window.history.back()
      await new Promise((done) => setTimeout(done, 100))
    })

    await back()

    await waitFor(() => expect(window.location.pathname).toBe('/credit-cards/1/invoices/9'))
    expect(inDialog(PAYMENT).getByLabelText('Valor parcial (BRL)')).toHaveValue('100')
    expect(sentTo('/payments')).toHaveLength(1)

    await sentTo('/payments')[0].accept()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await back()
    expect(await screen.findByText('Início')).toBeInTheDocument()
  })
})

describe('an adjustment still being answered', () => {
  it('keeps its dialog through Esc, Fechar and Cancelar, and is sent once', async () => {
    const user = userEvent.setup()
    renderPage()
    await sendAdjustment(user)

    await tryToLeave(user, 'Novo ajuste')

    expect(dialogNamed('Novo ajuste')).toBeInTheDocument()
    expect(sentTo('/adjustments')).toHaveLength(1)
  })

  it('shows a refusal in the same dialog, values intact, and can be closed again', async () => {
    const user = userEvent.setup()
    renderPage()
    await sendAdjustment(user)
    await tryToLeave(user, 'Novo ajuste')

    await sentTo('/adjustments')[0].refuse()

    expect(await inDialog('Novo ajuste').findByRole('alert')).toHaveTextContent(REFUSED)
    expect(inDialog('Novo ajuste').getByLabelText('Descrição')).toHaveValue('Anuidade')
    expect(inDialog('Novo ajuste').getByLabelText('Valor (BRL)')).toHaveValue('12,50')
    await user.click(inDialog('Novo ajuste').getByRole('button', { name: 'Fechar' }))
    await user.click(screen.getByRole('button', { name: 'Descartar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('a payment dialog that is only loading', () => {
  it('closes at once', async () => {
    server.accounts = new Promise<Response>(() => undefined)
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Pagar fatura' }))

    pressEscape(dialogNamed(PAYMENT))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
