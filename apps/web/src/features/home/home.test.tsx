import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { todayIso } from '../../lib/month'
import { ConnectionProvider, createQueryClient, reportApiReachability } from '../../offline/connection'
import { addDays, dayMonth } from './model'

let vaultState = 'ABSENT'
vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => ({ state: vaultState }),
  useOptionalVault: () => ({ state: vaultState }),
}))

const { default: HomePage } = await import('./HomePage')

const TODAY = todayIso()
const LATE_DAY = addDays(TODAY, -20)
const RENT_DAY = addDays(TODAY, -5)
const AHEAD_DAY = addDays(TODAY, 10)

type Status = 'SCHEDULED' | 'MATERIALIZED' | 'SKIPPED' | 'REVERSED'

/** A small stand-in for the API: the answers change what the next read says. */
const server = {
  posts: [] as string[],
  plan: 'SCHEDULED' as Status,
  planLinked: false,
  planDate: LATE_DAY,
  rent: 'SCHEDULED' as Status,
  rentLinked: false,
  invoicePaid: false,
  forecastFails: false,
  dashboardFails: false,
  failWrites: null as null | 'refused' | 'lost',
  /** The write is applied and the answer is lost on the way back. */
  appliedThenLost: false,
  /** Nothing answers: the connection is gone. */
  down: false,
  gate: null as null | Promise<void>,
  provisional: true,
  missingRate: false,
  empty: false,
  /** The plan is a recurring card purchase of R$ 300 in 3 installments. */
  cardPlan: false,
  /** Payments on the invoice; a partial one leaves it waiting. */
  payments: [] as { id: number; amount: number; paidOn: string; status: string }[],
  /** The plan is due ahead (a likely entry), or has no account. */
  unassigned: false,
  /** A later due day makes the rent a likely entry that is not due yet. */
  rentDue: null as string | null,
  candidatesGate: null as null | Promise<void>,
  candidatesFail: false,
}

function reset() {
  Object.assign(server, {
    posts: [], plan: 'SCHEDULED', planLinked: false, planDate: LATE_DAY, rent: 'SCHEDULED', rentLinked: false,
    invoicePaid: false, forecastFails: false, dashboardFails: false, failWrites: null, appliedThenLost: false,
    down: false, gate: null, provisional: true, missingRate: false, empty: false,
    cardPlan: false, payments: [], unassigned: false, rentDue: null, candidatesGate: null, candidatesFail: false,
  })
}

function bill(over: Record<string, unknown>) {
  return {
    currency: 'BRL', source: 'RECURRING_ACCOUNT_OCCURRENCE', accountId: 1, accountName: 'Conta Corrente',
    unassigned: false, transactionId: null, invoiceId: null, creditCardId: null, likelyRecorded: false,
    ...over,
  }
}

function events() {
  if (server.empty) return []
  const list: Record<string, unknown>[] = []
  const planLater = server.planDate > TODAY
  if (server.plan === 'SCHEDULED') {
    list.push(bill({
      date: planLater ? server.planDate : TODAY, description: 'Plano de saúde', amount: -612.4, commitmentId: 7,
      scheduledDate: LATE_DAY, dueDate: server.planDate, dueStatus: planLater ? 'AHEAD' : 'LATE',
      balanceAfter: planLater ? 4000 : 4500,
      ...(server.cardPlan
        ? {
            source: 'PROJECTED_RECURRING_CARD_PURCHASE', description: 'Plano de saúde', amount: -100,
            creditCardId: 2,
          }
        : {}),
      ...(server.unassigned ? { accountId: null, accountName: null, unassigned: true, balanceAfter: null } : {}),
    }))
  }
  if (server.rent === 'SCHEDULED') {
    list.push(bill({
      date: TODAY, description: 'Aluguel', amount: -2100, commitmentId: 8, scheduledDate: RENT_DAY,
      dueDate: RENT_DAY, dueStatus: 'LATE', likelyRecorded: server.provisional, balanceAfter: 2400,
      ...(server.rentDue ? { date: server.rentDue, dueDate: server.rentDue, dueStatus: 'AHEAD' } : {}),
    }))
  }
  if (!server.invoicePaid) {
    list.push(bill({
      date: TODAY, description: 'Fatura Nubank', amount: -975.73, source: 'CARD_INVOICE', commitmentId: null,
      scheduledDate: null, invoiceId: 3, creditCardId: 2, dueDate: RENT_DAY, dueStatus: 'LATE', balanceAfter: 1424.27,
    }))
  }
  list.push(bill({
    date: AHEAD_DAY, description: 'Internet', amount: -100, commitmentId: 9, scheduledDate: AHEAD_DAY,
    dueDate: AHEAD_DAY, dueStatus: 'AHEAD', balanceAfter: 1324.27,
  }))
  return list.sort((a, b) => String(a.date).localeCompare(String(b.date)))
}

function forecast(days: number) {
  return {
    from: TODAY, to: addDays(TODAY, days), baseCurrency: 'BRL', events: events(),
    byCurrency: server.empty ? [] : [{
      currency: 'BRL', openingBalance: 5112.4, closingBalance: 1324.27, lowestBalance: 1324.27,
      lowestBalanceDate: AHEAD_DAY, firstNegativeDate: null,
      provisionalFrom: server.provisional && server.rent === 'SCHEDULED' ? TODAY : null,
    }],
  }
}

function dashboard() {
  return {
    baseCurrency: 'BRL',
    accountBalances: {
      byCurrency: server.empty ? [] : [
        { currency: 'BRL', amount: 5112.4 },
        ...(server.missingRate ? [{ currency: 'GBP', amount: 565 }] : []),
      ],
      baseComplete: !server.missingRate,
      converted: server.missingRate
        ? { status: 'INCOMPLETE', amount: null, missing: [{ from: 'GBP', to: 'BRL' }], appliedRates: [] }
        : null,
    },
  }
}

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function write(path: string, body: Record<string, unknown>) {
  const [, id, action] = /commitments\/(\d+)\/occurrences\/[\d-]+\/(\w+)/.exec(path) ?? []
  if (id) {
    const key = id === '7' ? 'plan' : 'rent'
    const linked = id === '7' ? 'planLinked' : 'rentLinked'
    if (action === 'materialize') server[key] = 'MATERIALIZED'
    if (action === 'link') { server[key] = 'MATERIALIZED'; server[linked] = true }
    if (action === 'unlink') { server[key] = 'SCHEDULED'; server[linked] = false }
    if (action === 'skip') server[key] = 'SKIPPED'
    if (action === 'unskip') server[key] = 'SCHEDULED'
    if (action === 'reverse') server[key] = 'REVERSED'
    if (action === 'reschedule') server.planDate = String(body.newDate)
    return { status: server[key], linked: server[linked], effectiveDate: id === '7' ? server.planDate : RENT_DAY }
  }
  if (path.endsWith('/payments')) {
    const payment = { id: 55 + server.payments.length, amount: Number(body.amount), paidOn: String(body.paidOn), status: 'COMPLETED' }
    server.payments.push(payment)
    server.invoicePaid = payment.amount === 975.73
    return payment
  }
  const reversed = /payments\/(\d+)\/reverse$/.exec(path)
  if (reversed) {
    const payment = server.payments.find((line) => line.id === Number(reversed[1]))
    if (payment) payment.status = 'REVERSED'
    server.invoicePaid = false
    return payment
  }
  return { id: 99 }
}

beforeEach(() => {
  reset()
  vaultState = 'ABSENT'
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://test')
    const path = url.pathname.replace(/^\/api/, '')
    const method = init?.method ?? 'GET'
    if (server.down) throw new TypeError('Failed to fetch')
    if (method !== 'GET') {
      if (path === '/notifications/sync') { server.posts.push(path); return respond({}) }
      if (path.includes('csrf')) return respond({})
      server.posts.push(path)
      if (server.gate) await server.gate
      if (server.failWrites === 'refused') return respond({ detail: 'Não foi possível lançar agora.' }, 409)
      if (server.failWrites === 'lost') throw new TypeError('Failed to fetch')
      const answer = write(path, init?.body ? JSON.parse(String(init.body)) : {})
      if (server.appliedThenLost) {
        server.down = true
        throw new TypeError('Failed to fetch')
      }
      return respond(answer)
    }
    if (path === '/forecast') return server.forecastFails ? respond({ detail: 'x' }, 500) : respond(forecast(Number(url.searchParams.get('days') ?? 30)))
    if (path === '/dashboard') return server.dashboardFails ? respond({ detail: 'x' }, 500) : respond(dashboard())
    if (path === '/commitments') {
      return respond([7, 8, 9].map((id) => ({
        id, targetKind: 'ACCOUNT_TRANSACTION', accountName: 'Conta Corrente', amount: id === 7 ? 612.4 : 2100,
        category: { type: 'EXPENSE' }, currency: 'BRL', installmentCount: 1,
        ...(id === 7 && server.cardPlan
          ? {
              targetKind: 'CREDIT_CARD_PURCHASE', accountName: null, creditCardId: 2, creditCardName: 'Azul',
              amount: 300, installmentCount: 3,
            }
          : {}),
      })))
    }
    if (path.endsWith('/link-candidates')) {
      if (server.candidatesGate) await server.candidatesGate
      if (server.candidatesFail) return respond({ detail: 'x' }, 500)
      return respond([{ source: 'TRANSACTION', id: 31, description: 'Aluguel pago', date: RENT_DAY, amount: 2100, currency: 'BRL', likely: true }])
    }
    if (path.endsWith('/occurrences')) {
      const plan = path.includes('/commitments/7/')
      return respond({ occurrences: [{
        scheduledDate: url.searchParams.get('from'), effectiveDate: plan ? server.planDate : RENT_DAY,
        status: plan ? server.plan : server.rent, linked: plan ? server.planLinked : server.rentLinked,
      }] })
    }
    if (path.includes('/invoices/')) {
      return respond({ payments: server.payments })
    }
    if (path === '/transactions') return respond({ content: [], totalElements: 0 })
    if (path === '/accounts') {
      return respond(server.empty ? [] : [{ id: 1, name: 'Conta Corrente', currency: 'BRL', currentBalance: 5112.4, archived: false }])
    }
    if (path === '/categories') return respond([{ id: 4, name: 'Alimentação', type: 'EXPENSE', active: true }])
    return respond({})
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

let client: QueryClient

function renderHome() {
  client = createQueryClient({ queries: { retry: false } })
  return render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <MemoryRouter>
          <HomePage />
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
}

const sentence = () => screen.getByRole('heading', { level: 1 })
const row = (name: string) => screen.getByRole('article', { name })
const button = (name: string, label: string | RegExp) => within(row(name)).getByRole('button', { name: label })
const loaded = () => screen.findByRole('article', { name: 'Plano de saúde' })
const writes = () => server.posts.filter((path) => path !== '/notifications/sync')
const money = (value: string) => new RegExp(value.replace(/\./g, '\\.').replace('R$ ', 'R\\$\\s'))

describe('the statement', () => {
  it('says how much there is and until when, then the bills that wait', async () => {
    renderHome()
    await loaded()
    await waitFor(() => expect(sentence()).toHaveTextContent(money('R$ 5.112,40')))
    expect(sentence()).toHaveTextContent(`até ${dayMonth(addDays(TODAY, 30))}`)
    expect(screen.getAllByRole('article').map((item) => item.getAttribute('aria-labelledby'))).toHaveLength(3)
    expect(button('Plano de saúde', money('Sim, lançar R$ 612,40'))).toHaveAccessibleDescription(/registra em Conta Corrente/)
    expect(button('Plano de saúde', 'Ainda não')).toBeEnabled()
    expect(button('Plano de saúde', 'Não vou pagar')).toBeEnabled()
  })

  it('gives every balance stretch of the open ruler its value', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(await screen.findByTestId('day-line'))
    const list = screen.getByRole('list', { name: /por trecho/ })
    const stretches = within(list).getAllByRole('listitem')
    expect(stretches.length).toBeGreaterThan(1)
    for (const stretch of stretches) expect(stretch).toHaveTextContent(/R\$/)
  })

  it('says a balance is provisional while a bill may be recorded, and stops when it is answered', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await waitFor(() => expect(screen.getByTestId('lead')).toHaveTextContent(/provisório/))
    expect(screen.getByTestId('day-line')).toHaveTextContent(/provisório/)
    await user.click(await within(row('Aluguel')).findByRole('button', { name: /Sim, é o de/ }))
    await waitFor(() => expect(screen.getByTestId('lead')).not.toHaveTextContent(/provisório/))
    expect(screen.getByTestId('day-line')).not.toHaveTextContent(/provisório/)
  })

  it('names the missing quotation and the way to give it', async () => {
    server.missingRate = true
    renderHome()
    await loaded()
    expect(await screen.findByText(/falta a cotação da libra/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Informar cotação' })).toHaveAttribute('href', '/exchange-rates')
  })

  it('says the forecast failed and keeps the balance and the writing line', async () => {
    server.forecastFails = true
    renderHome()
    await waitFor(() => expect(sentence()).toHaveTextContent(money('R$ 5.112,40')))
    await waitFor(() => expect(screen.getByTestId('lead')).toHaveTextContent(/previsão não carregou/))
    expect(screen.getByRole('button', { name: 'Anotar' })).toBeInTheDocument()
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
  })

  it('says the balance failed and keeps the bills', async () => {
    server.dashboardFails = true
    renderHome()
    await loaded()
    await waitFor(() => expect(sentence()).toHaveTextContent(/saldo não carregou/))
  })

  it('gives an empty account a first step and no zeros', async () => {
    server.empty = true
    renderHome()
    expect(await screen.findByRole('link', { name: 'Cadastrar a primeira conta' })).toHaveAttribute('href', '/accounts')
    expect(screen.getByTestId('day-line')).toHaveTextContent('sem saldo ainda')
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Gastei' })).toBeDisabled())
    expect(screen.getByRole('button', { name: 'Anotar' })).toBeDisabled()
    expect(document.body).not.toHaveTextContent(/R\$\s0,00/)
  })
})

describe('answers and their undo', () => {
  it('posts a late bill, then undoes it, keeping focus on a control that exists', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Plano de saúde', /Sim, lançar/))
    const undo = await within(row('Plano de saúde')).findByRole('button', { name: 'Desfazer' })
    expect(row('Plano de saúde')).toHaveTextContent(/Lançada em/)
    expect(undo).toHaveFocus()
    expect(server.posts).toContain('/notifications/sync')
    await user.click(undo)
    await waitFor(() => expect(row('Plano de saúde')).toHaveTextContent(/estornado/))
    expect(writes()).toEqual([
      `/commitments/7/occurrences/${LATE_DAY}/materialize`,
      `/commitments/7/occurrences/${LATE_DAY}/reverse`,
    ])
    expect(document.activeElement).not.toBe(document.body)
  })

  it('records nothing on "Ainda não", keeps the bill counting, and takes a date', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Plano de saúde', 'Ainda não'))
    expect(row('Plano de saúde')).toHaveTextContent(/continua na previsão como dinheiro que sai hoje/)
    expect(writes()).toEqual([])
    fireEvent.change(within(row('Plano de saúde')).getByLabelText('Vou pagar em'), { target: { value: AHEAD_DAY } })
    await user.click(button('Plano de saúde', 'Mudar a data'))
    await waitFor(() => expect(row('Plano de saúde')).toHaveTextContent(`Adiada para ${dayMonth(AHEAD_DAY)}`))
    await user.click(button('Plano de saúde', 'Desfazer'))
    await waitFor(() => expect(button('Plano de saúde', /Sim, lançar/)).toBeEnabled())
    expect(server.planDate).toBe(LATE_DAY)
  })

  it.each([
    ['Não vou pagar', 'skip', 'unskip', /Fora da previsão/],
  ])('%s and its undo', async (label, action, undo, said) => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Plano de saúde', label))
    await waitFor(() => expect(row('Plano de saúde')).toHaveTextContent(said))
    await user.click(button('Plano de saúde', 'Desfazer'))
    await waitFor(() => expect(button('Plano de saúde', /Sim, lançar/)).toHaveFocus())
    expect(writes().map((path) => path.split('/').pop())).toEqual([action, undo])
  })

  it('ties the entry that already records a bill, and unties it without deleting', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(await within(row('Aluguel')).findByRole('button', { name: /Sim, é o de/ }))
    await waitFor(() => expect(row('Aluguel')).toHaveTextContent(/Ligada ao lançamento/))
    await user.click(button('Aluguel', 'Desfazer'))
    await waitFor(() => expect(within(row('Aluguel')).getByRole('button', { name: /Sim, é o de/ })).toBeInTheDocument())
    expect(writes().map((path) => path.split('/').pop())).toEqual(['link', 'unlink'])
  })

  it('pays an invoice and reverses the payment, two answers in a row', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Plano de saúde', 'Não vou pagar'))
    await user.click(button('Fatura Nubank', /Registrar pagamento de/))
    expect(row('Fatura Nubank')).toHaveTextContent('O Finora só anota. O pagamento você faz no seu banco.')
    await within(row('Fatura Nubank')).findByRole('option', { name: 'Conta Corrente' })
    await user.click(button('Fatura Nubank', 'Registrar pagamento'))
    await waitFor(() => expect(row('Fatura Nubank')).toHaveTextContent(/Pagamento registrado/))
    expect(row('Plano de saúde')).toHaveTextContent(/Fora da previsão/)
    await user.click(button('Fatura Nubank', 'Desfazer'))
    await waitFor(() => expect(button('Fatura Nubank', /Registrar pagamento de/)).toBeInTheDocument())
    expect(writes().slice(1)).toEqual([
      '/credit-cards/2/invoices/3/payments', '/credit-cards/2/invoices/3/payments/55/reverse',
    ])
  })

  it.each([
    ['Sim, lançar', /Sim, lançar/],
    ['Não vou pagar', /Não vou pagar/],
  ])('keeps the row pending with the error when "%s" is refused', async (_, label) => {
    server.failWrites = 'refused'
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Plano de saúde', label))
    expect(await within(row('Plano de saúde')).findByRole('alert')).toHaveTextContent('Não foi possível lançar agora.')
    expect(button('Plano de saúde', label)).toBeEnabled()
  })

  it('keeps "Desfazer" with its error when the undo is refused', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Plano de saúde', /Sim, lançar/))
    await within(row('Plano de saúde')).findByRole('button', { name: 'Desfazer' })
    server.failWrites = 'refused'
    await user.click(button('Plano de saúde', 'Desfazer'))
    expect(await within(row('Plano de saúde')).findByRole('alert')).toBeInTheDocument()
    expect(button('Plano de saúde', 'Desfazer')).toBeEnabled()
  })
})

describe('state changes', () => {
  it('S1: a late answer cannot be sent twice and the balance waits for the API', async () => {
    let release!: () => void
    server.gate = new Promise((resolve) => { release = resolve })
    const user = userEvent.setup()
    renderHome()
    await loaded()
    const yes = button('Plano de saúde', /Sim, lançar/)
    await user.click(yes)
    fireEvent.click(yes)
    expect(yes).toBeDisabled()
    expect(sentence()).toHaveTextContent(money('R$ 5.112,40'))
    expect(writes()).toHaveLength(1)
    await act(async () => release())
    await within(row('Plano de saúde')).findByRole('button', { name: 'Desfazer' })
    expect(writes()).toHaveLength(1)
  })

  it('S2: a failed forecast read after an answer hides the old balances', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await waitFor(() => expect(screen.getByTestId('day-line')).toHaveTextContent(money('R$ 1.424,27')))
    server.forecastFails = true
    await user.click(button('Plano de saúde', /Sim, lançar/))
    await waitFor(() => expect(screen.getByTestId('lead')).toHaveTextContent(/não atualizou/))
    expect(screen.getByTestId('lead')).not.toHaveTextContent(money('R$ 1.424,27'))
    expect(screen.getByTestId('day-line')).not.toHaveTextContent(money('R$ 1.424,27'))
    expect(row('Plano de saúde')).toHaveTextContent(/Lançada em/)
  })

  it('S3: the chosen day keeps being spoken of after a bill moves', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await screen.findByRole('slider', { name: 'Dia do extrato' })
    fireEvent.change(screen.getByRole('slider', { name: 'Dia do extrato' }), { target: { value: '40' } })
    await waitFor(() => expect(sentence()).toHaveTextContent(`Em ${dayMonth(AHEAD_DAY)}`))
    expect(sentence()).toHaveTextContent(money('R$ 1.324,27'))
    await user.click(button('Plano de saúde', 'Ainda não'))
    fireEvent.change(within(row('Plano de saúde')).getByLabelText('Vou pagar em'), { target: { value: addDays(TODAY, 20) } })
    await user.click(button('Plano de saúde', 'Mudar a data'))
    await waitFor(() => expect(row('Plano de saúde')).toHaveTextContent(/Adiada para/))
    expect(sentence()).toHaveTextContent(`Em ${dayMonth(AHEAD_DAY)}`)
    expect(screen.getByRole('slider', { name: 'Dia do extrato' })).toHaveAttribute('aria-valuetext', expect.stringContaining(dayMonth(AHEAD_DAY)))
  })

  it('S4: a bill settled elsewhere no longer waits on the way back', async () => {
    const first = renderHome()
    await loaded()
    const kept = client
    first.unmount()
    server.plan = 'MATERIALIZED'
    await act(async () => { await kept.invalidateQueries({ queryKey: ['forecast'] }) })
    render(
      <QueryClientProvider client={kept}>
        <ConnectionProvider><MemoryRouter><HomePage /></MemoryRouter></ConnectionProvider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(screen.queryByRole('article', { name: 'Plano de saúde' })).not.toBeInTheDocument())
  })

  it.each(['answer', 'undo'])('S5: an %s lost on the way never hangs and shows what the server has', async (which) => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    if (which === 'undo') {
      await user.click(button('Plano de saúde', 'Não vou pagar'))
      await within(row('Plano de saúde')).findByRole('button', { name: 'Desfazer' })
    }
    server.appliedThenLost = true
    await user.click(button('Plano de saúde', which === 'answer' ? 'Não vou pagar' : 'Desfazer'))
    expect(await within(row('Plano de saúde')).findByRole('alert')).toBeInTheDocument()
    expect(row('Plano de saúde')).not.toHaveTextContent('Salvando…')
    server.appliedThenLost = false
    server.down = false
    act(() => { reportApiReachability(true) })
    if (which === 'answer') {
      await waitFor(() => expect(row('Plano de saúde')).toHaveTextContent(/Fora da previsão/))
    } else {
      await waitFor(() => expect(button('Plano de saúde', 'Não vou pagar')).toBeEnabled())
    }
    expect(within(row('Plano de saúde')).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('says answering needs a connection', async () => {
    renderHome()
    await loaded()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    act(() => { reportApiReachability(false) })
    expect(button('Plano de saúde', /Sim, lançar/)).toBeDisabled()
    expect(row('Plano de saúde')).toHaveTextContent('Responder precisa de conexão.')
    expect(button('Fatura Nubank', /Registrar pagamento de/)).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Anotar' })).toBeDisabled()
  })
})

describe('what is recorded is what the button says', () => {
  it('names the whole purchase, the installments and the card for a card purchase', async () => {
    server.cardPlan = true
    const user = userEvent.setup()
    renderHome()
    await loaded()
    const yes = await within(row('Plano de saúde')).findByRole('button', { name: money('Sim, lançar a compra de R$ 300,00') })
    expect(yes).toHaveAccessibleDescription(/3 parcelas no cartão Azul/)
    await user.click(yes)
    await waitFor(() => expect(row('Plano de saúde')).toHaveTextContent(money('compra de R$ 300,00 em 3 parcelas no cartão Azul')))
    expect(row('Plano de saúde')).not.toHaveTextContent('Conta Corrente')
  })

  it('offers no new date for a card purchase, which would move the purchase', async () => {
    server.cardPlan = true
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await within(row('Plano de saúde')).findByRole('button', { name: /lançar a compra/ })
    await user.click(button('Plano de saúde', 'Ainda não'))
    expect(within(row('Plano de saúde')).queryByLabelText('Vou pagar em')).not.toBeInTheDocument()
    expect(button('Plano de saúde', 'Voltar à pergunta')).toHaveFocus()
  })

  async function payPart(user: ReturnType<typeof userEvent.setup>) {
    await user.click(button('Fatura Nubank', /Registrar pagamento de/))
    await within(row('Fatura Nubank')).findByRole('option', { name: 'Conta Corrente' })
    const amount = within(row('Fatura Nubank')).getByLabelText('Valor pago')
    await user.clear(amount)
    await user.type(amount, '100')
    await user.click(button('Fatura Nubank', 'Registrar pagamento'))
  }
  const comeBack = () => {
    server.appliedThenLost = false
    server.failWrites = null
    server.down = false
    act(() => { reportApiReachability(true) })
  }

  it('finds a second equal payment whose answer was lost, and never sends it twice', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await payPart(user)
    await waitFor(() => expect(row('Fatura Nubank')).toHaveTextContent(/Pagamento registrado/))
    server.appliedThenLost = true
    await payPart(user)
    expect(await within(row('Fatura Nubank')).findByRole('alert')).toBeInTheDocument()
    // Nothing goes again before the server has said what became of the first.
    expect(within(row('Fatura Nubank')).queryByRole('button', { name: 'Desfazer' })).not.toBeInTheDocument()
    const again = within(row('Fatura Nubank')).queryByRole('button', { name: 'Registrar pagamento' })
    if (again) expect(again).toBeDisabled()
    comeBack()
    await waitFor(() => expect(within(row('Fatura Nubank')).queryByRole('alert')).not.toBeInTheDocument())
    await user.click(button('Fatura Nubank', 'Desfazer'))
    await waitFor(() => expect(writes().at(-1)).toBe('/credit-cards/2/invoices/3/payments/56/reverse'))
    expect(writes().filter((path) => path.endsWith('/payments'))).toHaveLength(2)
  })

  it('does not take an earlier equal payment for one that never arrived', async () => {
    server.payments = [{ id: 55, amount: 100, paidOn: TODAY, status: 'COMPLETED' }]
    const user = userEvent.setup()
    renderHome()
    await loaded()
    server.failWrites = 'lost'
    await payPart(user)
    expect(await within(row('Fatura Nubank')).findByRole('alert')).toBeInTheDocument()
    comeBack()
    await waitFor(() => expect(button('Fatura Nubank', 'Registrar pagamento')).toBeEnabled())
    expect(row('Fatura Nubank')).not.toHaveTextContent('Pagamento registrado')
    expect(within(row('Fatura Nubank')).queryByRole('button', { name: 'Desfazer' })).not.toBeInTheDocument()
  })

  it('says on "Ainda não" the day the forecast has for a bill that is not due yet', async () => {
    server.rentDue = AHEAD_DAY
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(await within(row('Aluguel')).findByRole('button', { name: 'Não, é outra' }))
    await user.click(button('Aluguel', 'Ainda não'))
    expect(row('Aluguel')).toHaveTextContent(`dinheiro que sai em ${dayMonth(AHEAD_DAY)}`)
  })

  it('says a bill with no account never changes a balance', async () => {
    server.unassigned = true
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Plano de saúde', 'Ainda não'))
    expect(row('Plano de saúde')).toHaveTextContent(/Sem conta definida, ela não muda nenhum saldo/)
    expect(row('Plano de saúde')).not.toHaveTextContent(/que sai hoje/)
  })
})

describe('a bill that may already be recorded', () => {
  it('cannot be recorded before the matching entries have answered', async () => {
    let release!: () => void
    server.candidatesGate = new Promise((resolve) => { release = resolve })
    renderHome()
    await loaded()
    expect(button('Aluguel', /Sim, lançar/)).toBeDisabled()
    await act(async () => release())
    expect(await within(row('Aluguel')).findByRole('button', { name: /Sim, é o de/ })).toBeEnabled()
  })

  it('says when that read fails, records nothing and reads again', async () => {
    server.candidatesFail = true
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await within(row('Aluguel')).findByText(/Não deu para conferir/)
    expect(button('Aluguel', /Sim, lançar/)).toBeDisabled()
    expect(button('Aluguel', 'Ainda não')).toBeEnabled()
    server.candidatesFail = false
    await user.click(button('Aluguel', 'Conferir de novo'))
    expect(await within(row('Aluguel')).findByRole('button', { name: /Sim, é o de/ })).toBeEnabled()
  })
})

describe('reading the statement', () => {
  it('names what is in the accounts, what is left and the lowest balance with its amount', async () => {
    server.provisional = false
    renderHome()
    await loaded()
    await waitFor(() => expect(sentence()).toHaveTextContent(money('R$ 5.112,40 nas contas')))
    const lead = screen.getByTestId('lead')
    expect(lead).toHaveTextContent(money('Pagando as contas em aberto, ficam R$ 1.424,27'))
    expect(lead).toHaveTextContent(money(`Menor saldo previsto: R$ 1.324,27 em ${dayMonth(AHEAD_DAY)}`))
    expect(screen.getByTestId('day-line')).toHaveTextContent(money('sobram R$ 1.424,27'))
  })

  it('says that a bill with no account is not in what is left', async () => {
    server.unassigned = true
    renderHome()
    await loaded()
    await waitFor(() => expect(screen.getByTestId('lead')).toHaveTextContent(/sem contar as que não têm conta/))
    // Nothing about today is said on the heading without its value.
    expect(screen.getByRole('heading', { name: /^Hoje,/ })).not.toHaveTextContent(/provisório/)
  })

  it('turns a recorded bill neutral, with the day it was recorded on', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Plano de saúde', /Sim, lançar/))
    await within(row('Plano de saúde')).findByRole('button', { name: 'Desfazer' })
    expect(row('Plano de saúde')).toHaveTextContent(`Lançada em ${dayMonth(LATE_DAY)}`)
    expect(row('Plano de saúde')).not.toHaveTextContent(/Atrasada/)
    expect(row('Plano de saúde')).toHaveAttribute('data-mark', 'done')
  })

  it('brings the top back when "Hoje" is pressed, and each row keeps its own balance', async () => {
    const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    const user = userEvent.setup()
    renderHome()
    await loaded()
    fireEvent.change(screen.getByRole('slider', { name: 'Dia do extrato' }), { target: { value: '40' } })
    await waitFor(() => expect(sentence()).toHaveTextContent(`Em ${dayMonth(AHEAD_DAY)}`))
    expect(document.body).not.toHaveTextContent('o do topo')
    expect(document.body).toHaveTextContent(money('fica R$ 1.324,27'))
    await user.click(screen.getByRole('button', { name: 'Voltar para hoje' }))
    expect(scroll).toHaveBeenCalledWith({ top: 0 })
  })

  it('shows one date offline and online for the same balance', async () => {
    vaultState = 'UNLOCKED_OFFLINE'
    renderHome()
    await loaded()
    await waitFor(() => expect(sentence()).toHaveTextContent(`até ${dayMonth(addDays(TODAY, 30))}`))
    expect(sentence()).not.toHaveTextContent(`até ${dayMonth(addDays(TODAY, 90))}`)
  })
})

describe('the ruler', () => {
  it('walks the days by keyboard and names them in words', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    const slider = screen.getByRole('slider', { name: 'Dia do extrato' })
    expect(slider).toHaveAttribute('aria-valuetext', expect.stringMatching(/hoje/))
    await user.click(screen.getByRole('button', { name: 'Dia seguinte' }))
    expect(slider).toHaveAttribute('aria-valuetext', expect.stringContaining(dayMonth(addDays(TODAY, 1))))
    await user.click(screen.getByRole('button', { name: 'Voltar para hoje' }))
    expect(slider).toHaveAttribute('aria-valuetext', expect.stringMatching(/hoje/))
    await user.click(screen.getByRole('button', { name: 'Dia anterior' }))
    expect(sentence()).toHaveTextContent(/não há saldo guardado/)
  })
})
