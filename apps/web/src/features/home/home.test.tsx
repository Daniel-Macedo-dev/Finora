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
}

function reset() {
  Object.assign(server, {
    posts: [], plan: 'SCHEDULED', planLinked: false, planDate: LATE_DAY, rent: 'SCHEDULED', rentLinked: false,
    invoicePaid: false, forecastFails: false, dashboardFails: false, failWrites: null, appliedThenLost: false,
    down: false, gate: null, provisional: true, missingRate: false, empty: false,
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
    }))
  }
  if (server.rent === 'SCHEDULED') {
    list.push(bill({
      date: TODAY, description: 'Aluguel', amount: -2100, commitmentId: 8, scheduledDate: RENT_DAY,
      dueDate: RENT_DAY, dueStatus: 'LATE', likelyRecorded: server.provisional, balanceAfter: 2400,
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

function forecast() {
  return {
    from: TODAY, to: addDays(TODAY, 30), baseCurrency: 'BRL', events: events(),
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
    return { status: server[key], linked: server[linked] }
  }
  if (path.endsWith('/payments')) { server.invoicePaid = true; return { id: 55 } }
  if (path.endsWith('/reverse')) { server.invoicePaid = false; return { id: 55 } }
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
    if (path === '/forecast') return server.forecastFails ? respond({ detail: 'x' }, 500) : respond(forecast())
    if (path === '/dashboard') return server.dashboardFails ? respond({ detail: 'x' }, 500) : respond(dashboard())
    if (path === '/commitments') {
      return respond([7, 8, 9].map((id) => ({
        id, targetKind: 'ACCOUNT_TRANSACTION', accountName: 'Conta Corrente', amount: id === 7 ? 612.4 : 2100,
        category: { type: 'EXPENSE' },
      })))
    }
    if (path.endsWith('/link-candidates')) {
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
      return respond({ payments: server.invoicePaid ? [{ id: 55, amount: 975.73, paidOn: TODAY, status: 'COMPLETED' }] : [] })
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
    expect(button('Plano de saúde', money('Sim, lançar R$ 612,40'))).toHaveAccessibleDescription(/Sim registra/)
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
    expect(row('Plano de saúde')).toHaveTextContent(/Lançado/)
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
    // The paragraph does not say the ruler's figure a second time.
    expect(screen.getByTestId('lead')).not.toHaveTextContent(money('R$ 1.424,27'))
    server.forecastFails = true
    await user.click(button('Plano de saúde', /Sim, lançar/))
    await waitFor(() => expect(screen.getByTestId('lead')).toHaveTextContent(/não atualizou/))
    expect(screen.getByTestId('lead')).not.toHaveTextContent(money('R$ 1.424,27'))
    expect(screen.getByTestId('day-line')).not.toHaveTextContent(money('R$ 1.424,27'))
    expect(row('Plano de saúde')).toHaveTextContent(/Lançado/)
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
