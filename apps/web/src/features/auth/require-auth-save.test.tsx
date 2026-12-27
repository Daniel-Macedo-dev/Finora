import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { todayIso } from '../../lib/month'
import { ConnectionProvider, createQueryClient, reportApiReachability } from '../../offline/connection'
import InvoiceDetailPage from '../credit-cards/InvoiceDetailPage'
import HomePage from '../home/HomePage'
import RequireAuth from './RequireAuth'

/**
 * A failed read of the session does not take a form off the screen while its
 * save is unanswered. Synthetic data.
 */

const invoice = {
  id: 9, cardId: 1, currency: 'BRL', referenceMonth: '2031-03', closingDate: '2031-03-10',
  dueDate: '2031-03-17', status: 'CLOSED', purchaseTotal: 300, adjustmentsNet: 0, invoiceTotal: 300,
  amountPaid: 0, outstandingAmount: 300, installmentCount: 0,
}
const card = {
  id: 1, name: 'Cartão Sintético', issuer: null, brand: 'VISA', lastFourDigits: '4242', currency: 'BRL',
  closingDay: 10, dueDay: 17, defaultPaymentAccountId: 1, defaultPaymentAccountName: 'Conta',
  archived: false,
  limit: { currency: 'BRL', creditLimit: 5000, usedLimit: 0, availableLimit: 5000, utilizationPercent: 0 },
  currentCycle: { invoiceId: 9, referenceMonth: '2031-03', closingDate: '2031-03-10', dueDate: '2031-03-17' },
  nextDueInvoice: null,
}
const account = { id: 1, name: 'Conta', currency: 'BRL', currentBalance: 1000, archived: false }
const signedIn = { id: 1, displayName: 'Ana', username: 'ana', hasRecoveryCode: true, createdAt: '2025-03-14T12:00:00Z' }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

type Me = 'signed-in' | 'network' | 'server-error' | 'signed-out'

/** A save the server has received and not yet answered. */
interface Write {
  path: string
  accept: () => void
  refuse: () => void
  /** The answer never reaches the app. */
  lose: () => void
  /** A server error: the save may or may not have been recorded. */
  break: () => void
}

const server = {
  me: 'signed-in' as Me,
  writes: [] as Write[],
  /** The payments the Extrato's invoice has. */
  payments: [] as { id: number; amount: number; paidOn: string; status: string }[],
  /** While set, the reads of that invoice wait here. */
  invoiceGate: null as null | Promise<void>,
}

/** The invoice of the Extrato's one waiting bill. */
const waitingInvoice = {
  currency: 'BRL', source: 'CARD_INVOICE', accountId: 1, accountName: 'Conta', unassigned: false,
  transactionId: null, commitmentId: null, scheduledDate: null, invoiceId: 3, creditCardId: 2,
  likelyRecorded: false, date: todayIso(), dueDate: todayIso(), dueStatus: 'DUE_TODAY',
  description: 'Fatura Sintética', amount: -300, balanceAfter: 700,
}

beforeEach(() => {
  Object.assign(server, { me: 'signed-in', writes: [], payments: [], invoiceGate: null })
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^\/api/, '').split('?')[0]
      if ((init?.method ?? 'GET') !== 'GET') {
        if (path === '/notifications/sync') return json({})
        return new Promise<Response>((resolve, reject) => {
          server.writes.push({
            path,
            accept: () => resolve(json({ id: 99, invoiceOutstandingAmount: 200 })),
            refuse: () => resolve(json({ detail: 'Saldo insuficiente.' }, 422)),
            lose: () => reject(new TypeError('Failed to fetch')),
            break: () => resolve(json({ detail: 'Erro interno.' }, 500)),
          })
        })
      }
      if (path === '/dashboard') {
        return json({
          baseCurrency: 'BRL',
          accountBalances: { byCurrency: [{ currency: 'BRL', amount: 1000 }], baseComplete: true, converted: null },
        })
      }
      if (path === '/forecast') {
        return json({ from: todayIso(), to: todayIso(), baseCurrency: 'BRL', events: [waitingInvoice], byCurrency: [] })
      }
      if (path === '/transactions') return json({ content: [], totalElements: 0, totalPages: 0 })
      if (path === '/commitments') return json([])
      if (path === '/credit-cards/2/invoices/3') {
        if (server.invoiceGate) await server.invoiceGate
        return json({ invoice: { outstandingAmount: server.payments.length ? 200 : 300 }, payments: server.payments })
      }
      if (path === '/auth/me') {
        if (server.me === 'network') throw new TypeError('Failed to fetch')
        if (server.me === 'server-error') return json({ detail: 'Falhou.' }, 500)
        return server.me === 'signed-out' ? json({}, 401) : json(signedIn)
      }
      if (path === '/accounts') return json([account])
      if (path === '/categories') return json([{ id: 4, name: 'Alimentação', type: 'EXPENSE', active: true }])
      if (path === '/credit-cards/1') return json(card)
      if (path === '/credit-cards/1/invoices/9') {
        return json({ invoice, installments: [], adjustments: [], payments: [] })
      }
      return json({})
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
  act(() => reportApiReachability(true))
})

async function fillPayment() {
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={createQueryClient({ queries: { retry: false } })}>
      <ConnectionProvider>
        <MemoryRouter initialEntries={['/credit-cards/1/invoices/9']}>
          <Routes>
            <Route
              path="/credit-cards/:cardId/invoices/:invoiceId"
              element={<RequireAuth><InvoiceDetailPage /></RequireAuth>}
            />
            <Route path="/login" element={<p>Entrar</p>} />
          </Routes>
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  await user.click(await screen.findByRole('button', { name: 'Pagar fatura' }))
  const dialog = within(screen.getByRole('dialog'))
  await dialog.findByRole('option', { name: /^Conta — saldo/ })
  await user.click(dialog.getByRole('button', { name: 'Valor parcial' }))
  await user.type(dialog.getByLabelText('Valor parcial (BRL)'), '100')
  return { user, dialog }
}

async function send({ user, dialog }: Awaited<ReturnType<typeof fillPayment>>) {
  await user.click(dialog.getByRole('button', { name: 'Confirmar pagamento' }))
  await dialog.findByRole('button', { name: 'Salvando…' })
}

/** The session is read again, and the answer is let land. */
async function readSessionAgain(me: Me) {
  server.me = me
  const before = vi.mocked(fetch).mock.calls.length
  await act(async () => {
    window.dispatchEvent(new Event('finora:retry-connection'))
    await new Promise((done) => setTimeout(done, 20))
  })
  expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(before)
}

describe('a save still unanswered when the session cannot be read', () => {
  it.each(['network', 'server-error'] as const)(
    'keeps the form and what was typed (%s), until the save is answered',
    async (failure) => {
      const form = await fillPayment()
      await send(form)

      await readSessionAgain(failure)

      expect(screen.getByRole('dialog')).toBeInTheDocument()
      expect(form.dialog.getByLabelText('Valor parcial (BRL)')).toHaveValue('100')
      expect(screen.queryByRole('button', { name: 'Tentar novamente' })).not.toBeInTheDocument()

      await act(async () => server.writes[0].refuse())

      expect(await screen.findByRole('button', { name: 'Tentar novamente' })).toBeInTheDocument()
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    },
  )

  it('still goes to login at once when the session ended', async () => {
    const form = await fillPayment()
    await send(form)

    await readSessionAgain('signed-out')

    expect(await screen.findByText('Entrar')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('with nothing sent, the failed read shows the retry screen as before', async () => {
    await fillPayment()

    await readSessionAgain('server-error')

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Tentar novamente' })).toBeInTheDocument()
  })
})

const BILL = 'Fatura Sintética'
const LINE_UNCONFIRMED = 'Não deu para confirmar se o gasto foi salvo. Confira em "Anotado hoje" antes de anotar de novo.'
const ROW_UNCONFIRMED = 'Não deu para confirmar se foi salvo. Confira antes de tentar de novo.'

async function openExtrato() {
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={createQueryClient({ queries: { retry: false } })}>
      <ConnectionProvider>
        <MemoryRouter initialEntries={['/dashboard']}>
          <Routes>
            <Route element={<RequireAuth><Link to="/elsewhere">Outra tela</Link><Outlet /></RequireAuth>}>
              <Route path="/dashboard" element={<HomePage />} />
              <Route path="/elsewhere" element={<p>Outra página</p>} />
            </Route>
            <Route path="/login" element={<p>Entrar</p>} />
          </Routes>
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  await screen.findByRole('option', { name: 'Alimentação' })
  await screen.findByRole('article', { name: BILL })
  return user
}

type User = Awaited<ReturnType<typeof openExtrato>>

const amount = () => screen.getByRole('textbox', { name: 'Gastei' })
const what = () => screen.getByRole('textbox', { name: 'Com o quê' })
const category = () => screen.getByRole('combobox', { name: 'Categoria' })
const bill = () => within(screen.getByRole('article', { name: BILL }))
const errorScreen = () => screen.queryByRole('heading', { name: 'Não foi possível carregar os dados' })
const sent = (count: number) => waitFor(() => expect(server.writes).toHaveLength(count))
const answer = (how: 'accept' | 'refuse' | 'lose' | 'break', index = 0) =>
  act(async () => server.writes[index][how]())

async function writeDown(user: User) {
  await user.type(amount(), '12,50')
  await user.type(what(), 'Pão')
  await user.selectOptions(category(), '4')
  await user.click(screen.getByRole('button', { name: 'Anotar' }))
}

async function pay(user: User) {
  await user.click(bill().getByRole('button', { name: /Fatura Sintética/ }))
  await user.click(bill().getByRole('button', { name: /^Registrar pagamento de/ }))
  await user.clear(bill().getByLabelText('Valor pago'))
  await user.type(bill().getByLabelText('Valor pago'), '100')
  await user.click(bill().getByRole('button', { name: /^Registrar R\$\s100,00/ }))
}

function expectLineKept() {
  expect(amount()).toHaveValue('12,50')
  expect(what()).toHaveValue('Pão')
  expect(category()).toHaveValue('4')
}

describe('a save made straight on the Extrato when the session cannot be read', () => {
  it.each(['network', 'server-error'] as const)(
    'keeps the line (%s) and says on it that the expense was saved, sent once',
    async (failure) => {
      const user = await openExtrato()
      await writeDown(user)
      await sent(1)

      await readSessionAgain(failure)

      expect(errorScreen()).not.toBeInTheDocument()
      expectLineKept()

      await answer('accept')

      expect(await screen.findByText('Gasto anotado.')).toBeInTheDocument()
      expect(errorScreen()).not.toBeInTheDocument()
      expect(amount()).toHaveValue('')
      expect(what()).toHaveValue('')
      expect(server.writes.map((write) => write.path)).toEqual(['/transactions'])
    },
  )

  it('keeps what was typed and says why the expense was refused', async () => {
    const user = await openExtrato()
    await writeDown(user)
    await sent(1)
    await readSessionAgain('server-error')

    await answer('refuse')

    expect(await screen.findByRole('alert')).toHaveTextContent('Saldo insuficiente.')
    expect(errorScreen()).not.toBeInTheDocument()
    expectLineKept()
  })

  it('keeps the row and says on it that the payment was recorded', async () => {
    const user = await openExtrato()
    await pay(user)
    await sent(1)

    await readSessionAgain('server-error')

    expect(errorScreen()).not.toBeInTheDocument()
    expect(bill().getByLabelText('Valor pago')).toHaveValue('100')

    await answer('accept')

    expect(await bill().findByText(/^Pagamento registrado em/)).toBeInTheDocument()
    expect(errorScreen()).not.toBeInTheDocument()
    expect(server.writes).toHaveLength(1)
  })

  it('keeps the row, what was typed and why the payment was refused', async () => {
    const user = await openExtrato()
    await pay(user)
    await sent(1)
    await readSessionAgain('server-error')

    await answer('refuse')

    expect(await bill().findByRole('alert')).toHaveTextContent('Saldo insuficiente.')
    expect(errorScreen()).not.toBeInTheDocument()
    expect(bill().getByLabelText('Valor pago')).toHaveValue('100')
  })

  it('says on the line that a lost expense is unconfirmed, and only then lets the screen go', async () => {
    const user = await openExtrato()
    await writeDown(user)
    await sent(1)
    await readSessionAgain('server-error')

    await answer('lose')

    expect(await screen.findByRole('alert')).toHaveTextContent(LINE_UNCONFIRMED)
    expect(errorScreen()).not.toBeInTheDocument()
    expectLineKept()

    await user.click(screen.getByRole('link', { name: 'Outra tela' }))
    expect(errorScreen()).toBeInTheDocument()
  })

  it('says on the row that a lost payment is unconfirmed, and keeps it there', async () => {
    const user = await openExtrato()
    await pay(user)
    await sent(1)
    await readSessionAgain('server-error')

    await answer('lose')

    expect(await bill().findByRole('alert')).toHaveTextContent(ROW_UNCONFIRMED)
    expect(errorScreen()).not.toBeInTheDocument()
    expect(bill().getByLabelText('Valor pago')).toHaveValue('100')
  })

  it('says unconfirmed on the line while Finora does not answer the expense', async () => {
    const user = await openExtrato()
    await writeDown(user)
    await sent(1)

    await readSessionAgain('network')

    expect(await screen.findByRole('alert')).toHaveTextContent(LINE_UNCONFIRMED)
    expect(errorScreen()).not.toBeInTheDocument()
    expectLineKept()
  })

  it('says unconfirmed on the row while Finora does not answer the payment', async () => {
    const user = await openExtrato()
    await pay(user)
    await sent(1)

    await readSessionAgain('network')

    expect(await bill().findByRole('alert')).toHaveTextContent(ROW_UNCONFIRMED)
    expect(errorScreen()).not.toBeInTheDocument()
  })

  it('keeps the screen until each of two saves has its answer on it', async () => {
    const user = await openExtrato()
    await writeDown(user)
    await pay(user)
    await sent(2)
    await readSessionAgain('server-error')

    await answer('accept', 0)

    expect(await screen.findByText('Gasto anotado.')).toBeInTheDocument()
    expect(errorScreen()).not.toBeInTheDocument()

    await answer('refuse', 1)

    expect(await bill().findByRole('alert')).toHaveTextContent('Saldo insuficiente.')
    expect(screen.getByText('Gasto anotado.')).toBeInTheDocument()
    expect(errorScreen()).not.toBeInTheDocument()

    await user.click(screen.getByRole('link', { name: 'Outra tela' }))
    expect(errorScreen()).toBeInTheDocument()
  })

  it.each([['line', writeDown], ['row', pay]] as const)(
    'does not keep the screen for a %s that left it before its answer',
    async (_, save) => {
      const user = await openExtrato()
      await save(user)
      await sent(1)

      await user.click(screen.getByRole('link', { name: 'Outra tela' }))
      await readSessionAgain('server-error')

      expect(errorScreen()).toBeInTheDocument()
    },
  )

  it.each([['line', writeDown], ['row', pay]] as const)(
    'lets the screen go once a %s waiting for its answer is left behind',
    async (_, save) => {
      const user = await openExtrato()
      await save(user)
      await sent(1)
      await readSessionAgain('server-error')
      expect(errorScreen()).not.toBeInTheDocument()

      await user.click(screen.getByRole('link', { name: 'Outra tela' }))

      expect(errorScreen()).toBeInTheDocument()
    },
  )

  it('with nothing waiting, shows the retry screen as before', async () => {
    await openExtrato()

    await readSessionAgain('server-error')

    expect(errorScreen()).toBeInTheDocument()
  })

  it('does not keep the screen for an answer given while the session could be read', async () => {
    const user = await openExtrato()
    await writeDown(user)
    await sent(1)
    await answer('accept')
    await screen.findByText('Gasto anotado.')

    await readSessionAgain('server-error')

    expect(errorScreen()).toBeInTheDocument()
  })

  it('does not keep the screen for an old answer once the session was read again', async () => {
    const user = await openExtrato()
    await writeDown(user)
    await sent(1)
    await readSessionAgain('server-error')
    await answer('accept')
    await screen.findByText('Gasto anotado.')

    await readSessionAgain('signed-in')
    await readSessionAgain('server-error')

    expect(errorScreen()).toBeInTheDocument()
  })

  it('still goes to login at once when the session ended', async () => {
    const user = await openExtrato()
    await writeDown(user)
    await sent(1)

    await readSessionAgain('signed-out')

    expect(await screen.findByText('Entrar')).toBeInTheDocument()
  })
})

/** The line and the row: how each saves, and what each says of a lost answer. */
const PLACES = [
  ['line', writeDown, () => screen.queryByText(LINE_UNCONFIRMED)],
  ['row', pay, () => bill().queryByText(ROW_UNCONFIRMED)],
] as const

const FAILURES = [
  ['lose', 'network'],
  ['lose', 'server-error'],
  ['break', 'server-error'],
] as const

describe('a save that may have been recorded, when the session check fails after it', () => {
  it.each(FAILURES)('keeps the line, what was typed and the note (%s, then %s)', async (how, failure) => {
    const user = await openExtrato()
    await writeDown(user)
    await sent(1)
    await answer(how)
    expect(await screen.findByRole('alert')).toHaveTextContent(LINE_UNCONFIRMED)

    await readSessionAgain(failure)

    expect(errorScreen()).not.toBeInTheDocument()
    expectLineKept()
    expect(screen.getByRole('alert')).toHaveTextContent(LINE_UNCONFIRMED)
  })

  it.each(FAILURES)('keeps the row, what was typed and one note (%s, then %s)', async (how, failure) => {
    const user = await openExtrato()
    await pay(user)
    await sent(1)
    await answer(how)
    await bill().findByRole('alert')

    await readSessionAgain(failure)

    expect(errorScreen()).not.toBeInTheDocument()
    expect(bill().getByLabelText('Valor pago')).toHaveValue('100')
    expect(bill().getAllByText(how === 'break' ? 'Erro interno.' : ROW_UNCONFIRMED)).toHaveLength(1)
  })

  it.each(PLACES)('keeps the %s after the session is read well and then fails again', async (_, save, note) => {
    const user = await openExtrato()
    await save(user)
    await sent(1)
    await readSessionAgain('server-error')
    await answer('lose')

    await readSessionAgain('signed-in')
    await readSessionAgain('server-error')

    expect(errorScreen()).not.toBeInTheDocument()
    expect(note()).toBeInTheDocument()
  })

  it('keeps "Pagamento registrado" when the recheck finds the payment with the session unread', async () => {
    const user = await openExtrato()
    await pay(user)
    await sent(1)
    // The recheck of the lost payment is answered only after the session fails.
    let release = () => {}
    server.invoiceGate = new Promise<void>((resolve) => { release = resolve })
    await answer('lose')
    await bill().findByRole('alert')
    await readSessionAgain('server-error')

    server.payments = [{ id: 55, amount: 100, paidOn: todayIso(), status: 'COMPLETED' }]
    await act(async () => release())

    expect(await bill().findByText(/^Pagamento registrado em/)).toBeInTheDocument()
    expect(errorScreen()).not.toBeInTheDocument()
    expect(bill().queryByText(ROW_UNCONFIRMED)).not.toBeInTheDocument()
    expect(server.writes).toHaveLength(1)
  })

  it.each(PLACES)('lets the screen go once the %s with the note is left behind', async (_, save) => {
    const user = await openExtrato()
    await save(user)
    await sent(1)
    await answer('lose')
    await readSessionAgain('server-error')
    expect(errorScreen()).not.toBeInTheDocument()

    await user.click(screen.getByRole('link', { name: 'Outra tela' }))

    expect(errorScreen()).toBeInTheDocument()
  })

  it.each(PLACES)('does not keep the screen for a %s the server clearly refused', async (_, save) => {
    const user = await openExtrato()
    await save(user)
    await sent(1)
    await answer('refuse')
    expect(await screen.findByRole('alert')).toHaveTextContent('Saldo insuficiente.')

    await readSessionAgain('server-error')

    expect(errorScreen()).toBeInTheDocument()
  })

  it.each([['accept', 'Gasto anotado.'], ['refuse', 'Saldo insuficiente.']] as const)(
    'keeps no old hold on the line once a new save there is answered (%s)',
    async (how, said) => {
      const user = await openExtrato()
      await writeDown(user)
      await sent(1)
      await answer('lose')
      await readSessionAgain('signed-in')

      await user.click(screen.getByRole('button', { name: 'Anotar' }))
      await sent(2)
      await answer(how, 1)
      expect(await screen.findByText(said)).toBeInTheDocument()
      await readSessionAgain('server-error')

      expect(errorScreen()).toBeInTheDocument()
    },
  )

  it('keeps no old hold on the row once a new payment there is recorded', async () => {
    const user = await openExtrato()
    await pay(user)
    await sent(1)
    await answer('lose')
    await readSessionAgain('signed-in')

    const again = bill().getByRole('button', { name: /^Registrar R\$\s100,00/ })
    await waitFor(() => expect(again).toBeEnabled())
    await user.click(again)
    await sent(2)
    await answer('accept', 1)
    expect(await bill().findByText(/^Pagamento registrado em/)).toBeInTheDocument()
    await readSessionAgain('server-error')

    expect(errorScreen()).toBeInTheDocument()
  })

  it('still goes to login when the session ended with the note on the line', async () => {
    const user = await openExtrato()
    await writeDown(user)
    await sent(1)
    await answer('lose')

    await readSessionAgain('signed-out')

    expect(await screen.findByText('Entrar')).toBeInTheDocument()
  })

  it('does not call a payment unconfirmed while its invoice is read and nothing is sent', async () => {
    const user = await openExtrato()
    server.invoiceGate = new Promise<void>(() => {})
    await pay(user)
    await bill().findByText('Salvando…')

    await readSessionAgain('network')

    expect(errorScreen()).not.toBeInTheDocument()
    expect(bill().queryByText(ROW_UNCONFIRMED)).not.toBeInTheDocument()
    expect(server.writes).toHaveLength(0)
  })
})
