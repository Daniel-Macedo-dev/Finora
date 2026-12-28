import { readFileSync } from 'node:fs'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../lib/api'
import { keepFreshAfterChange } from '../../lib/freshAfterChange'
import { currentMonth, todayIso } from '../../lib/month'
import { AUTH_ME_KEY } from '../auth/api'
import { ConnectionProvider, createQueryClient, reportApiReachability } from '../../offline/connection'
import { hydrateAllowedQueries } from '../../offline/queryPersistence'
import { FORECAST_SOURCE_LABELS, type ForecastEvent } from '../forecast/types'
import { addDays, dayMonth, isWaiting } from './model'

let vaultState = 'ABSENT'
vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => ({ state: vaultState }),
  useOptionalVault: () => ({ state: vaultState }),
}))

const { default: HomePage } = await import('./HomePage')
const { default: NotificationBell } = await import('../notifications/NotificationBell')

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
  failWrites: null as null | 'refused' | 'lost' | 'broken',
  /** A second entry that could be the rent. */
  twoLikely: false,
  /** The write is applied and the answer is lost on the way back. */
  appliedThenLost: false,
  /** Nothing answers: the connection is gone. */
  down: false,
  gate: null as null | Promise<void>,
  provisional: true,
  missingRate: false,
  /** Dollars in an account too, converted with a quotation 20 days old. */
  usdRate: false,
  empty: false,
  /** With `empty`: there is one account, at zero. */
  zeroAccount: false,
  /** With `empty`: the balance the dashboard already has for a first account. */
  firstBalance: 0,
  accountsFail: false as boolean | 'network',
  accountsGate: null as null | Promise<void>,
  /** The plan is a recurring card purchase of R$ 300 in 3 installments. */
  cardPlan: false,
  /** The invoice due day of that purchase, when it is not the purchase's own day. */
  cardDue: null as string | null,
  /** The second installment of that purchase, 25 days ahead. */
  nextInstallment: false,
  /** Payments on the invoice; a partial one leaves it waiting. */
  payments: [] as { id: number; amount: number; paidOn: string; status: string }[],
  /** The plan is due ahead (a likely entry), or has no account. */
  unassigned: false,
  /** A later due day makes the rent a likely entry that is not due yet. */
  rentDue: null as string | null,
  candidatesGate: null as null | Promise<void>,
  candidatesFail: false,
  /** The days with a recorded entry. */
  entries: [] as string[],
  /** While a list, each read of a figure waits here, holding what it saw. */
  held: null as null | (() => void)[],
  unreadFails: false,
  /** The late count and total of the summary, when the API has them. */
  late: {} as { lateCount?: number; lateTotal?: number },
  /** The only thing that waits is money that should already have come in. */
  lateIncome: false,
  /** The signed-in account has no recovery code. */
  noRecoveryCode: false,
  /** Who `/auth/me` answers with, when a test is about the account. */
  account: null as null | { id: number; displayName: string; username: string; hasRecoveryCode: boolean },
  /** When set, the dashboard's balance groups and the account list. */
  balances: null as null | { currency: string; amount: number }[],
  accounts: null as null | { currency: string; archived: boolean }[],
  /** A likely bill and a later one in dollars. */
  usdBill: false,
  entriesFail: false,
  entriesGate: null as null | Promise<void>,
  commitmentsFail: false,
  /** A read that never answers. */
  stuck: null as null | string,
  /** A card payment recorded for a later day. */
  payment: null as null | object,
  /** No recorded entry looks like the rent. */
  noLikely: false,
  invoiceGate: null as null | Promise<void>,
  /** The write never arrives and the server is gone after it. */
  lostThenDown: false,
  /** More events, for the ones with no account. */
  loose: [] as Record<string, unknown>[],
  /** What the API's summary of the main currency adds: its unassigned totals. */
  summary: {} as { unassignedOutflows?: number; unassignedInflows?: number; firstNegativeDate?: string },
}

/** Recording a bill changes every figure; the values are the stand-in's own. */
const figures = () => {
  const recorded = [server.plan, server.rent].filter((status) => status === 'MATERIALIZED').length
  return {
    balance: [5112.4, 4500, 2400][recorded],
    lowest: [1324.27, 1200, 1100][recorded],
    left: [1424.27, 812.1, 300.05][recorded],
    unread: 3 - recorded,
  }
}

function reset() {
  Object.assign(server, {
    posts: [], plan: 'SCHEDULED', planLinked: false, planDate: LATE_DAY, rent: 'SCHEDULED', rentLinked: false,
    invoicePaid: false, forecastFails: false, dashboardFails: false, failWrites: null, appliedThenLost: false,
    down: false, gate: null, provisional: true, missingRate: false, usdRate: false, empty: false, zeroAccount: false,
    firstBalance: 0, accountsFail: false, accountsGate: null,
    cardPlan: false, cardDue: null, nextInstallment: false, payments: [], unassigned: false, rentDue: null, candidatesGate: null, candidatesFail: false, entries: [],
    held: null, unreadFails: false, late: {}, lateIncome: false, noRecoveryCode: false, twoLikely: false,
    account: null, balances: null, accounts: null, usdBill: false, entriesFail: false, entriesGate: null,
    commitmentsFail: false, stuck: null, noLikely: false, invoiceGate: null, lostThenDown: false, payment: null,
    loose: [], summary: {},
  })
}

function bill(over: Record<string, unknown>) {
  return {
    currency: 'BRL', source: 'RECURRING_ACCOUNT_OCCURRENCE', accountId: 1, accountName: 'Conta Corrente',
    unassigned: false, transactionId: null, invoiceId: null, creditCardId: null, likelyRecorded: false,
    ...over,
  }
}

/** What the invoice still owes, as the API would say it. */
const owed = () => Math.round((975.73 - server.payments
  .filter((line) => line.status === 'COMPLETED')
  .reduce((sum, line) => sum + line.amount, 0)) * 100) / 100

function events() {
  if (server.empty) return []
  if (server.lateIncome) {
    return [bill({
      date: TODAY, description: 'Reembolso', amount: 50, commitmentId: 10, scheduledDate: RENT_DAY,
      dueDate: RENT_DAY, dueStatus: 'LATE', balanceAfter: 5162.4,
    })]
  }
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
            creditCardId: 2, dueDate: server.cardDue ?? server.planDate,
          }
        : {}),
      ...(server.unassigned ? { accountId: null, accountName: null, unassigned: true, balanceAfter: null } : {}),
    }))
  }
  if (server.nextInstallment) {
    list.push(bill({
      date: addDays(TODAY, 25), description: 'Plano de saúde', amount: -100, commitmentId: 7, scheduledDate: LATE_DAY,
      dueDate: addDays(TODAY, 25), dueStatus: 'AHEAD', balanceAfter: 1224.27,
      source: 'PROJECTED_RECURRING_CARD_PURCHASE', creditCardId: 2,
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
      date: TODAY, description: 'Fatura Nubank', amount: -owed(), source: 'CARD_INVOICE', commitmentId: null,
      scheduledDate: null, invoiceId: 3, creditCardId: 2, dueDate: RENT_DAY, dueStatus: 'LATE', balanceAfter: figures().left,
    }))
  }
  list.push(bill({
    date: AHEAD_DAY, description: 'Internet', amount: -100, commitmentId: 9, scheduledDate: AHEAD_DAY,
    dueDate: AHEAD_DAY, dueStatus: 'AHEAD', balanceAfter: figures().lowest,
  }))
  if (server.usdBill) {
    const dollars = { currency: 'USD', accountId: 2, accountName: 'Conta em dólar' }
    list.push(bill({
      ...dollars, date: TODAY, description: 'Assinatura', amount: -50, commitmentId: 11, scheduledDate: RENT_DAY,
      dueDate: RENT_DAY, dueStatus: 'LATE', likelyRecorded: true, balanceAfter: 50,
    }), bill({
      ...dollars, date: AHEAD_DAY, description: 'Hospedagem', amount: -10, commitmentId: 12, scheduledDate: AHEAD_DAY,
      dueDate: AHEAD_DAY, dueStatus: 'AHEAD', balanceAfter: 40,
    }))
  }
  if (server.payment) list.push({ ...server.payment })
  list.push(...server.loose)
  return list.sort((a, b) => String(a.date).localeCompare(String(b.date)))
}

function forecast(days: number) {
  return {
    from: TODAY, to: addDays(TODAY, days), baseCurrency: 'BRL', events: events(),
    byCurrency: server.empty ? [] : [{
      currency: 'BRL', openingBalance: figures().balance, closingBalance: 1324.27, lowestBalance: figures().lowest,
      lowestBalanceDate: AHEAD_DAY, firstNegativeDate: null, ...server.late,
      provisionalFrom: server.provisional && server.rent === 'SCHEDULED' ? TODAY : null,
      unassignedOutflows: 0, unassignedInflows: 0, ...server.summary,
    }, ...(server.usdBill ? [{
      currency: 'USD', openingBalance: 100, closingBalance: 40, lowestBalance: 40, lowestBalanceDate: AHEAD_DAY,
      firstNegativeDate: null, provisionalFrom: TODAY,
      // The second currency has its own left-out money, always.
      unassignedOutflows: 33, unassignedInflows: 44,
    }] : [])],
  }
}

function dashboard() {
  return {
    baseCurrency: 'BRL',
    accountBalances: {
      byCurrency: server.balances ?? (server.empty ? (server.firstBalance ? [{ currency: 'BRL', amount: server.firstBalance }] : []) : [
        { currency: 'BRL', amount: figures().balance },
        ...(server.missingRate ? [{ currency: 'GBP', amount: 565 }] : []),
        ...(server.usdRate ? [{ currency: 'USD', amount: 100 }] : []),
      ]),
      baseComplete: !server.missingRate && !server.usdRate,
      converted: server.missingRate
        ? { status: 'INCOMPLETE', amount: null, missing: [{ from: 'GBP', to: 'BRL' }], appliedRates: [] }
        : server.usdRate
          ? {
              currency: 'BRL', status: 'COMPLETE', amount: 5632.4, missing: [],
              appliedRates: [{
                from: 'USD', to: 'BRL', direction: 'DIRECT', rate: '5.2', rateDate: addDays(TODAY, -20), ageDays: 20,
                stale: true, actionableBlocked: false, source: 'MANUAL',
              }],
            }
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
    return { ...payment, invoiceOutstandingAmount: owed() }
  }
  const reversed = /payments\/(\d+)\/reverse$/.exec(path)
  if (reversed) {
    const payment = server.payments.find((line) => line.id === Number(reversed[1]))
    if (payment) payment.status = 'REVERSED'
    server.invoicePaid = false
    return { ...payment, invoiceOutstandingAmount: owed() }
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
      if (server.lostThenDown) {
        server.down = true
        throw new TypeError('Failed to fetch')
      }
      if (server.failWrites === 'refused') return respond({ detail: 'Não foi possível lançar agora.' }, 409)
      if (server.failWrites === 'lost') throw new TypeError('Failed to fetch')
      if (server.failWrites === 'broken') return respond({ detail: 'Erro interno.' }, 500)
      const answer = write(path, init?.body ? JSON.parse(String(init.body)) : {})
      if (server.appliedThenLost) {
        server.down = true
        throw new TypeError('Failed to fetch')
      }
      return respond(answer)
    }
    if (path === server.stuck) await new Promise<never>(() => {})
    if (path === '/forecast' || path === '/dashboard' || path === '/notifications/unread-count') {
      const fails = path === '/forecast' ? server.forecastFails : path === '/dashboard' ? server.dashboardFails : server.unreadFails
      const answer = fails
        ? respond({ detail: 'x' }, 500)
        : respond(path === '/forecast' ? forecast(Number(url.searchParams.get('days') ?? 30))
          : path === '/dashboard' ? dashboard() : { count: figures().unread })
      if (server.held) await new Promise<void>((resolve) => server.held!.push(resolve))
      return answer
    }
    if (path === '/commitments') {
      if (server.commitmentsFail) return respond({ detail: 'x' }, 500)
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
      // The list is what there was when it was asked for, however late it answers.
      const listsTwo = server.twoLikely
      if (server.candidatesGate) await server.candidatesGate
      if (server.candidatesFail) return respond({ detail: 'x' }, 500)
      // As the API does: an answered occurrence has no entry left to offer.
      if (server.rent !== 'SCHEDULED' || server.noLikely) return respond([])
      const first = { source: 'TRANSACTION', id: 31, description: 'Aluguel pago', date: RENT_DAY, amount: 2100, currency: 'BRL', likely: true }
      return respond(listsTwo ? [first, { ...first, id: 32, description: 'Aluguel em dobro' }] : [first])
    }
    if (path.endsWith('/occurrences')) {
      const plan = path.includes('/commitments/7/')
      return respond({ occurrences: [{
        scheduledDate: url.searchParams.get('from'), effectiveDate: plan ? server.planDate : RENT_DAY,
        status: plan ? server.plan : server.rent, linked: plan ? server.planLinked : server.rentLinked,
      }] })
    }
    if (path.includes('/invoices/')) {
      if (server.invoiceGate) await server.invoiceGate
      return respond({ invoice: { outstandingAmount: owed() }, payments: server.payments })
    }
    if (path === '/transactions') {
      if (server.entriesGate) await server.entriesGate
      if (server.entriesFail) return respond({ detail: 'x' }, 500)
      const all = server.entries
        .map((date, index) => ({
          id: 100 + index, type: 'EXPENSE', amount: 10, currency: 'BRL', date,
          description: `Lançamento ${date}`, category: { id: 4, name: 'Alimentação' }, account: null,
        }))
        .filter((entry) => entry.date.startsWith(url.searchParams.get('month') ?? ''))
        .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
      const size = Number(url.searchParams.get('size'))
      const from = Number(url.searchParams.get('page')) * size
      return respond({
        content: all.slice(from, from + size), totalElements: all.length, totalPages: Math.ceil(all.length / size),
      })
    }
    if (path === '/accounts') {
      if (server.accountsGate) await server.accountsGate
      if (server.accountsFail === 'network') throw new TypeError('Failed to fetch')
      if (server.accountsFail) return respond({ detail: 'x' }, 500)
      if (server.accounts) {
        return respond(server.accounts.map((account, index) => ({ id: index + 1, name: `Conta ${index + 1}`, ...account })))
      }
      const balance = server.zeroAccount ? 0 : 5112.4
      return respond(server.empty && !server.zeroAccount
        ? []
        : [{ id: 1, name: 'Conta Corrente', currency: 'BRL', currentBalance: balance, archived: false }])
    }
    if (path === '/auth/me' && server.account) return respond(server.account)
    if (path === '/auth/me' && server.noRecoveryCode) {
      return respond({ id: 1, displayName: 'Ana', username: 'ana', hasRecoveryCode: false })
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

function renderHome(seed?: (cache: QueryClient) => void) {
  client = createQueryClient({ queries: { retry: false } })
  seed?.(client)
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
const line = (name: string) => screen.getByRole('article', { name }).querySelector<HTMLButtonElement>('[data-bill]')!
/** The row of a bill, opened as a person would before answering it. */
const row = (name: string) => {
  const toggle = line(name)
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle)
  return screen.getByRole('article', { name })
}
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
    expect(screen.getAllByRole('article')).toHaveLength(3)
    expect(button('Plano de saúde', money('Paguei: lançar R$ 612,40'))).toHaveAccessibleDescription(/registra em Conta Corrente/)
    expect(button('Plano de saúde', 'Ainda não')).toBeEnabled()
    expect(button('Plano de saúde', 'Não vou pagar')).toBeEnabled()
  })

  it('keeps no answered bill or typed text once the session is another account', async () => {
    const ana = { id: 1, displayName: 'Ana', username: 'ana', hasRecoveryCode: true }
    server.account = ana
    const user = userEvent.setup()
    renderHome()
    await loaded()
    fireEvent.click(button('Plano de saúde', 'Ainda não'))
    await user.type(screen.getByRole('textbox', { name: 'Com o quê' }), 'Presente')

    // The tab's cookie is now Bia's, who has one account and no bills.
    server.account = { ...ana, id: 2, displayName: 'Bia', username: 'bia' }
    server.empty = true
    server.zeroAccount = true
    await act(() => client.refetchQueries({ queryKey: AUTH_ME_KEY }))

    await waitFor(() => expect(sentence()).toHaveTextContent(money('Você tem R$ 0,00.')))
    expect(screen.queryByRole('article', { name: 'Plano de saúde' })).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Com o quê' })).toHaveValue('')
  })

  it('keeps each bill to one closed line, opens one at a time and keeps what was typed', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    for (const name of ['Plano de saúde', 'Aluguel', 'Fatura Nubank']) {
      expect(line(name)).toHaveAttribute('aria-expanded', 'false')
    }
    expect(screen.queryByRole('button', { name: /Paguei/ })).not.toBeInTheDocument()
    // Date, state, bill and amount are all in the name of the line.
    expect(line('Plano de saúde')).toHaveAccessibleName(/atrasada.*Plano de saúde.*R\$\s612,40/)
    expect(line('Aluguel')).toHaveAccessibleName(/atrasada.*já lançado\?.*Aluguel/)

    line('Fatura Nubank').focus()
    await user.keyboard('{Enter}')
    await user.click(screen.getByRole('button', { name: /Registrar pagamento de/ }))
    await user.clear(screen.getByLabelText('Valor pago'))
    await user.type(screen.getByLabelText('Valor pago'), '100')
    await user.click(line('Plano de saúde'))
    expect(line('Fatura Nubank')).toHaveAttribute('aria-expanded', 'false')
    expect(line('Plano de saúde')).toHaveFocus()
    expect(screen.getByLabelText('Valor pago')).not.toBeVisible()
    await user.click(line('Fatura Nubank'))
    expect(screen.getByLabelText('Valor pago')).toHaveValue('100')
  })

  it('says a balance is provisional while a bill may be recorded, and stops when it is answered', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await waitFor(() => expect(screen.getByTestId('lead')).toHaveTextContent(/provisório/))
    expect(screen.getByText('saldos provisórios')).toBeInTheDocument()
    await user.click(await within(row('Aluguel')).findByRole('button', { name: /É esse: ligar/ }))
    await waitFor(() => expect(screen.getByTestId('lead')).not.toHaveTextContent(/provisório/))
    expect(screen.queryByText('saldos provisórios')).not.toBeInTheDocument()
  })

  it('names the bill first when "provisório" is touched, and takes the person to it', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(await screen.findByRole('button', { name: 'provisório' }))
    expect(screen.getByTestId('lead')).toHaveTextContent(money('A conta Aluguel, de R$ 2.100,00, talvez já esteja lançada.'))
    await user.click(screen.getByRole('button', { name: 'Ver a conta' }))
    expect(line('Aluguel')).toHaveAttribute('aria-expanded', 'true')
    expect(line('Aluguel')).toHaveFocus()
  })

  it('lists what is ahead by day, with the balance after each event and the lowest named', async () => {
    renderHome()
    await loaded()
    const ahead = await screen.findByRole('region', { name: 'O que vem pela frente' })
    await waitFor(() => expect(ahead).toHaveTextContent(money('fica R$ 1.324,27')))
    expect(ahead).toHaveTextContent('menor saldo')
  })

  it('shows a card payment dated ahead as an ordinary line that asks nothing', async () => {
    const payment = bill({
      date: AHEAD_DAY, description: 'Pagamento da fatura Azul · julho', amount: -900, source: 'CARD_INVOICE_PAYMENT',
      commitmentId: null, scheduledDate: null, invoiceId: 4, creditCardId: 2, dueDate: AHEAD_DAY, dueStatus: 'AHEAD',
      balanceAfter: 424.27,
    }) as unknown as ForecastEvent
    server.payment = payment
    renderHome()
    await loaded()
    const ahead = await screen.findByRole('region', { name: 'O que vem pela frente' })
    expect(isWaiting(payment)).toBe(false)
    expect(await within(ahead).findByText('Pagamento da fatura Azul · julho')).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: payment.description })).not.toBeInTheDocument()
    expect(within(ahead).queryByRole('link', { name: payment.description })).not.toBeInTheDocument()
    expect(FORECAST_SOURCE_LABELS[payment.source]).toBe('Pagamento de fatura')
  })

  it('keeps the next installment ahead while the first one waits', async () => {
    server.cardPlan = true
    server.nextInstallment = true
    renderHome()
    await loaded()
    const ahead = await screen.findByRole('region', { name: 'O que vem pela frente' })
    // Only the second one: the first is the row that waits.
    expect(within(ahead).getByText('Plano de saúde')).toBeInTheDocument()
    expect(ahead).toHaveTextContent(`${dayMonth(addDays(TODAY, 25))}: Plano de saúde`)
  })

  it('marks the lowest balance and the income with words and the app colours, with no dotted underline', async () => {
    server.entries = []
    renderHome()
    await loaded()
    const ahead = await screen.findByRole('region', { name: 'O que vem pela frente' })
    const low = await within(ahead).findByText('menor saldo')
    expect(low.closest('li')).toHaveAttribute('data-lowest')
    expect(within(low.closest('li')!).getByText('fica')).not.toHaveClass('visually-hidden')
    const css = readFileSync('src/features/home/home.css', 'utf8')
    expect(css).toMatch(/li\[data-lowest\][^{]*\{[^}]*var\(--accent\)/)
    expect(css).toMatch(/li\[data-income\][^{]*\{[^}]*var\(--positive\)/)
    expect(css).not.toMatch(/\.home-ends[^{]*\{[^}]*dotted/)
  })

  it('names the missing quotation and the way to give it', async () => {
    server.missingRate = true
    renderHome()
    await loaded()
    expect(await screen.findByText(/falta a cotação da libra/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Informar cotação' })).toHaveAttribute('href', '/exchange-rates')
  })

  it('shows the rate, its date and its age under the total of everything', async () => {
    server.usdRate = true
    renderHome()
    await loaded()
    expect(await screen.findByText(/Somando tudo/)).toBeInTheDocument()
    const day = addDays(TODAY, -20).split('-').reverse().join('/')
    expect(screen.getByText(
      `USD para BRL: convertido à taxa 5,20 de ${day}. Cotação defasada, com 20 dias.`,
    )).toBeInTheDocument()
  })

  it('keeps the heading of what is ahead when the forecast fails, with the retry inside it', async () => {
    server.forecastFails = true
    const user = userEvent.setup()
    renderHome()
    const panel = await screen.findByRole('region', { name: 'O que vem pela frente' })
    expect(panel).toHaveTextContent('Os saldos previstos não carregaram.')
    expect(screen.getAllByRole('button', { name: 'Tentar novamente' })).toHaveLength(1)
    server.forecastFails = false
    await user.click(within(panel).getByRole('button', { name: 'Tentar novamente' }))
    await waitFor(() => expect(screen.getByRole('region', { name: 'O que vem pela frente' })).toHaveTextContent('menor saldo'))
  })

  it('keeps the dated figures of a 5 minute old offline copy', async () => {
    vaultState = 'UNLOCKED_OFFLINE'
    server.down = true
    client = createQueryClient({ queries: { retry: false, staleTime: 30_000 } })
    const updatedAt = Date.now() - 5 * 60_000
    hydrateAllowedQueries(client, [
      { queryKey: ['dashboard', currentMonth()], data: dashboard(), dataUpdatedAt: updatedAt },
      { queryKey: ['forecast', 90, null], data: forecast(90), dataUpdatedAt: updatedAt },
    ])
    render(
      <QueryClientProvider client={client}>
        <ConnectionProvider><MemoryRouter><HomePage /></MemoryRouter></ConnectionProvider>
      </QueryClientProvider>,
    )
    const figuresStand = () => {
      expect(sentence()).toHaveTextContent(money('R$ 5.112,40'))
      expect(sentence()).toHaveTextContent(`até ${dayMonth(addDays(TODAY, 30))}`)
      expect(screen.getByTestId('lead')).toHaveTextContent(money('ficam R$ 1.424,27'))
      expect(document.body).not.toHaveTextContent(/não carreg|não atualizou|atualizando/i)
    }
    // The read in the background has been tried and has failed.
    await waitFor(() => {
      expect(client.getQueryState(['dashboard', currentMonth()])!.errorUpdatedAt).toBeGreaterThan(0)
      expect(client.getQueryState(['forecast', 90, null])!.errorUpdatedAt).toBeGreaterThan(0)
    })
    figuresStand()
    // Nor while another one is on its way: nothing was written to make them old.
    server.down = false
    server.held = []
    act(() => void client.refetchQueries())
    await waitFor(() => expect(server.held).toHaveLength(2))
    figuresStand()
  })

  it('says which way still queues when the offline copy cannot send from this page', async () => {
    vaultState = 'UNLOCKED_OFFLINE'
    renderHome()
    await loaded()
    expect(screen.getByText(/Para anotar, use “Anotar gasto” no topo: entra na fila\./)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Anotar' })).toBeDisabled()
    expect(screen.queryByText('Responder e anotar aqui só funcionam quando o Finora está respondendo.')).not.toBeInTheDocument()
  })

  it('says the forecast failed and keeps the balance and the writing line', async () => {
    server.forecastFails = true
    renderHome()
    await waitFor(() => expect(sentence()).toHaveTextContent(money('R$ 5.112,40')))
    await waitFor(() => expect(screen.getByTestId('lead')).toHaveTextContent(/previsão não carregou/))
    expect(await screen.findByRole('button', { name: 'Anotar' })).toBeInTheDocument()
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
  })

  it('says the balance failed and keeps the bills', async () => {
    server.dashboardFails = true
    renderHome()
    await loaded()
    await waitFor(() => expect(sentence()).toHaveTextContent(/saldo não carregou/))
  })

  it('does not take an account at zero with no entries for a first run', async () => {
    // The API lists no currency group for a zero balance.
    server.empty = true
    server.zeroAccount = true
    renderHome()
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(screen.getByRole('button', { name: 'Anotar' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Cadastrar a primeira conta' })).not.toBeInTheDocument()
  })

  it('tells an account with no recovery code, after the balance', async () => {
    server.noRecoveryCode = true
    renderHome()
    const link = await screen.findByRole('link', { name: 'Gerar código no perfil' })
    expect(link).toHaveAttribute('href', '/profile')
    expect(sentence().compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps the first balance when the cached account list is still empty', async () => {
    server.empty = true
    server.firstBalance = 100
    server.accountsFail = true
    renderHome((cache) => cache.setQueryData(['accounts'], []))
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(sentence()).toHaveTextContent(money('R$ 100,00'))
    expect(screen.queryByRole('link', { name: 'Cadastrar a primeira conta' })).not.toBeInTheDocument()
    // Nor does the entry line: the list it would say that from did not load.
    expect(screen.queryByText(/Para anotar um gasto/)).not.toBeInTheDocument()
    expect(screen.getByText(/As contas não carregaram\./)).toBeInTheDocument()
    server.accountsFail = false
    server.empty = false
    fireEvent.click(within(screen.getByText(/As contas não carregaram\./)).getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByRole('button', { name: 'Anotar' })).toBeInTheDocument()
  })

  it('offers no entry form while the account list is still being read', async () => {
    server.empty = true
    let release = () => {}
    server.accountsGate = new Promise<void>((resolve) => { release = resolve })
    renderHome()
    await waitFor(() => expect(client.isFetching()).toBe(1))
    expect(sentence()).toHaveTextContent('Carregando o seu saldo…')
    expect(screen.queryByRole('button', { name: 'Anotar' })).not.toBeInTheDocument()
    await act(async () => release())
    expect(await screen.findByRole('link', { name: 'Cadastrar a primeira conta' })).toBeInTheDocument()
  })

  it('says the account list failed, offers no form and reads it again on retry', async () => {
    server.empty = true
    server.accountsFail = true
    renderHome()
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(sentence()).toHaveTextContent('O seu saldo não carregou.')
    expect(screen.queryByRole('button', { name: 'Anotar' })).not.toBeInTheDocument()
    server.accountsFail = false
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByRole('link', { name: 'Cadastrar a primeira conta' })).toBeInTheDocument()
  })

  it('gives an empty account a first step and no zeros', async () => {
    server.empty = true
    renderHome()
    expect(await screen.findByRole('link', { name: 'Cadastrar a primeira conta' })).toHaveAttribute('href', '/accounts')
    // No dead form: only the shape of what will be here.
    expect(screen.queryByRole('textbox', { name: 'Gastei' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Anotar' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'O que vai aparecer aqui' })).getAllByRole('listitem')).toHaveLength(3)
    expect(document.body).not.toHaveTextContent(/R\$\s0,00/)
  })
})

describe('answers and their undo', () => {
  it('posts a late bill, then undoes it, keeping focus on a control that exists', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Plano de saúde', /Paguei: lançar/))
    const undo = await within(row('Plano de saúde')).findByRole('button', { name: 'Desfazer' })
    expect(row('Plano de saúde')).toHaveTextContent(/Lançada com data de/)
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
    await waitFor(() => expect(button('Plano de saúde', /Paguei: lançar/)).toBeEnabled())
    expect(server.planDate).toBe(LATE_DAY)
  })

  it('writes an expense with the account and category in sight', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await screen.findByRole('option', { name: 'Alimentação' })
    await user.type(screen.getByRole('textbox', { name: 'Gastei' }), '12,50')
    await user.type(screen.getByRole('textbox', { name: 'Com o quê' }), 'Café')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Categoria' }), 'Alimentação')
    await user.click(screen.getByRole('button', { name: 'Anotar' }))
    await screen.findByText('Gasto anotado.')
    const sent = vi.mocked(fetch).mock.calls.find(
      ([input, init]) => init?.method === 'POST' && String(input).endsWith('/transactions'),
    )
    expect(JSON.parse(String(sent![1]!.body))).toMatchObject({
      type: 'EXPENSE', amount: 12.5, description: 'Café', date: TODAY, accountId: 1, categoryId: 4,
    })
  })

  it('fills "Anotar" once a value is typed and labels what was written today', async () => {
    server.entries = [TODAY]
    const user = userEvent.setup()
    renderHome()
    await loaded()
    expect(await screen.findByRole('heading', { name: 'Anotado hoje' })).toBeInTheDocument()
    const save = screen.getByRole('button', { name: 'Anotar' })
    expect(save).toHaveClass('btn-secondary')
    await user.type(screen.getByRole('textbox', { name: 'Gastei' }), '12')
    expect(save).toHaveClass('btn-primary')
  })

  it('goes back from "Ainda não" to the question without recording anything', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Plano de saúde', 'Ainda não'))
    await user.click(button('Plano de saúde', 'Voltar à pergunta'))
    expect(button('Plano de saúde', /Paguei: lançar/)).toHaveFocus()
    expect(writes()).toEqual([])
  })

  it.each([
    ['Não vou pagar', 'skip', 'unskip', /Saiu da previsão/],
  ])('%s and its undo', async (label, action, undo, said) => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Plano de saúde', label))
    await waitFor(() => expect(row('Plano de saúde')).toHaveTextContent(said))
    await user.click(button('Plano de saúde', 'Desfazer'))
    await waitFor(() => expect(button('Plano de saúde', /Paguei: lançar/)).toHaveFocus())
    expect(writes().map((path) => path.split('/').pop())).toEqual([action, undo])
  })

  it('ties the entry that already records a bill, and unties it without deleting', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(await within(row('Aluguel')).findByRole('button', { name: /É esse: ligar/ }))
    await waitFor(() => expect(row('Aluguel')).toHaveTextContent(/Ligada ao lançamento/))
    await user.click(button('Aluguel', 'Desfazer'))
    await waitFor(() => expect(within(row('Aluguel')).getByRole('button', { name: /É esse: ligar/ })).toBeInTheDocument())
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
    await user.click(button('Fatura Nubank', /^Registrar R\$/))
    await waitFor(() => expect(row('Fatura Nubank')).toHaveTextContent(/Pagamento registrado/))
    expect(row('Plano de saúde')).toHaveTextContent(/Saiu da previsão/)
    await user.click(button('Fatura Nubank', 'Desfazer'))
    await waitFor(() => expect(button('Fatura Nubank', /Registrar pagamento de/)).toBeInTheDocument())
    expect(writes().slice(1)).toEqual([
      '/credit-cards/2/invoices/3/payments', '/credit-cards/2/invoices/3/payments/55/reverse',
    ])
  })

  it.each([
    ['Paguei: lançar', /Paguei: lançar/],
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
    await user.click(button('Plano de saúde', /Paguei: lançar/))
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
    const yes = button('Plano de saúde', /Paguei: lançar/)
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
    await waitFor(() => expect(screen.getByTestId('lead')).toHaveTextContent(money('R$ 1.424,27')))
    server.forecastFails = true
    await user.click(button('Plano de saúde', /Paguei: lançar/))
    await waitFor(() => expect(screen.getByTestId('lead')).toHaveTextContent(/não atualizou/))
    expect(document.body).not.toHaveTextContent(money('R$ 1.424,27'))
    expect(document.body).not.toHaveTextContent(/fica R\$/)
    expect(row('Plano de saúde')).toHaveTextContent(/Lançada com data de/)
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
      await waitFor(() => expect(row('Plano de saúde')).toHaveTextContent(/Saiu da previsão/))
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
    expect(button('Plano de saúde', /Paguei: lançar/)).toBeDisabled()
    expect(button('Fatura Nubank', /Registrar pagamento de/)).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Anotar' })).toBeDisabled()
    // Said once for the whole page, not on every row.
    expect(screen.getAllByText(/só funcionam? quando o Finora está respondendo/)).toHaveLength(1)
    // "Ainda não" records nothing, so it needs no server.
    fireEvent.click(button('Plano de saúde', 'Ainda não'))
    expect(row('Plano de saúde')).toHaveTextContent('Nada foi registrado.')
  })

  it('checks a lost payment again from a reconnecting app', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    server.appliedThenLost = true
    await user.click(button('Fatura Nubank', /Registrar pagamento de/))
    await within(row('Fatura Nubank')).findByRole('option', { name: 'Conta Corrente' })
    await user.click(button('Fatura Nubank', /^Registrar R\$/))
    const again = await within(row('Fatura Nubank')).findByRole('button', { name: 'Conferir de novo' })
    // The server is back, and nothing has told the app yet.
    server.appliedThenLost = false
    server.down = false
    await user.click(again)
    await waitFor(() => expect(row('Fatura Nubank')).toHaveTextContent(/Pagamento registrado/))
    expect(writes()).toHaveLength(1)
  })
})

describe('figures after an answer', () => {
  const bell = () => screen.getByRole('button', { name: /^Notificações/ })
  const ahead = () => screen.getByRole('region', { name: 'O que vem pela frente' })

  async function renderWithBell() {
    client = createQueryClient({ queries: { retry: false } })
    render(
      <QueryClientProvider client={client}>
        <ConnectionProvider><MemoryRouter><NotificationBell /><HomePage /></MemoryRouter></ConnectionProvider>
      </QueryClientProvider>,
    )
    await loaded()
    await waitFor(() => expect(bell()).toHaveAccessibleName('Notificações: 3 não lidas'))
    await waitFor(() => expect(sentence()).toHaveTextContent(money('R$ 5.112,40')))
  }
  const expectFigures = async (balance: string, left: string, lowest: string, unread: number) => {
    await waitFor(() => expect(sentence()).toHaveTextContent(money(balance)))
    await waitFor(() => expect(ahead()).toHaveTextContent(money(`fica ${lowest}`)))
    expect(screen.getByTestId('lead')).toHaveTextContent(money(`ficam ${left}`))
    const count = unread === 1 ? '1 não lida' : `${unread} não lidas`
    await waitFor(() => expect(bell()).toHaveAccessibleName(`Notificações: ${count}`))
  }

  it('ends on the newest figures after two answers whose reads arrive late and out of order', async () => {
    const user = userEvent.setup()
    await renderWithBell()
    server.held = []
    await user.click(button('Plano de saúde', /Paguei: lançar/))
    await within(row('Plano de saúde')).findByRole('button', { name: 'Desfazer' })
    // Saved, not read back: nothing old is shown as current.
    expect(sentence()).toHaveTextContent(/atualizando/)
    expect(screen.getByTestId('lead')).toHaveTextContent(/Atualizando/)
    expect(document.body).not.toHaveTextContent(money('R$ 5.112,40'))
    expect(ahead()).not.toHaveTextContent(money('R$ 1.324,27'))
    expect(bell()).not.toHaveAccessibleName(/3 não lidas/)
    const early = server.held.splice(0)
    // Nothing is posted from the forecast still being read; a link posts nothing new.
    await user.click(await within(row('Aluguel')).findByRole('button', { name: /É esse: ligar/ }))
    // The link's own reads of the figures are on their way.
    await waitFor(() => expect(server.held!.length).toBeGreaterThanOrEqual(2))
    const late = server.held.splice(0)
    server.held = null
    // The newer reads answer first, the older ones after them.
    await act(async () => late.forEach((release) => release()))
    await act(async () => early.forEach((release) => release()))
    await within(row('Aluguel')).findByRole('button', { name: 'Desfazer' })
    await expectFigures('R$ 2.400,00', 'R$ 300,05', 'R$ 1.100,00', 1)

    await user.click(button('Plano de saúde', 'Desfazer'))
    await waitFor(() => expect(row('Plano de saúde')).toHaveTextContent(/estornado/))
    await expectFigures('R$ 4.500,00', 'R$ 812,10', 'R$ 1.200,00', 2)
  })

  it.each([
    ['the balance', 'dashboardFails'],
    ['the forecast', 'forecastFails'],
    ['the bell', 'unreadFails'],
  ] as const)('never shows the old figure as current when the read of %s fails', async (_, failing) => {
    const user = userEvent.setup()
    await renderWithBell()
    server[failing] = true
    await user.click(button('Plano de saúde', /Paguei: lançar/))
    await within(row('Plano de saúde')).findByRole('button', { name: 'Desfazer' })
    if (failing === 'dashboardFails') {
      await waitFor(() => expect(sentence()).toHaveTextContent(/saldo não carregou/))
      expect(sentence()).not.toHaveTextContent(money('R$ 5.112,40'))
    } else if (failing === 'forecastFails') {
      await waitFor(() => expect(screen.getByTestId('lead')).toHaveTextContent(/não atualizou/))
      expect(document.body).not.toHaveTextContent(money('R$ 1.324,27'))
    } else {
      await waitFor(() => expect(bell()).toHaveAccessibleName('Notificações: a contagem não carregou'))
      expect(bell()).not.toHaveTextContent('3')
    }
  })
})

describe('the bills that are late', () => {
  const bills = () => screen.getByRole('region', { name: 'Esperando a sua resposta' })

  it('says how many and how much in one line, both as the API has them', async () => {
    // Not the sum of the rows: the web shows what it is given.
    server.late = { lateCount: 3, lateTotal: -3999.99 }
    renderHome()
    await loaded()
    await waitFor(() => expect(bills()).toHaveTextContent(money('3 atrasadas listadas · R$ 3.999,99')))
  })

  it('shows no figure when the API does not give them', async () => {
    renderHome()
    await loaded()
    expect(within(bills()).getByText('Contas atrasadas')).toBeInTheDocument()
    expect(within(bills()).queryByText(/·/)).not.toBeInTheDocument()
  })

  it('puts no late-bills line over a late income', async () => {
    server.lateIncome = true
    server.late = { lateCount: 0, lateTotal: 0 }
    renderHome()
    await screen.findByRole('article', { name: 'Reembolso' })
    expect(bills()).not.toHaveTextContent(/Contas atrasadas|listada/)
  })

  it('opens the bill at the question from "já lançado?" under its name', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    const ask = await screen.findByRole('button', { name: 'já lançado?' })
    expect(ask).toHaveAccessibleDescription('Aluguel')
    await within(screen.getByRole('article', { name: 'Aluguel' })).findByText(/Lançamento igual em/)
    await user.click(ask)
    expect(line('Aluguel')).toHaveAttribute('aria-expanded', 'true')
    await waitFor(() => expect(within(row('Aluguel')).getByText(/Lançamento igual em/)).toHaveFocus())
  })
})

describe('what is recorded is what the button says', () => {
  it('names the whole purchase, the installments and the card for a card purchase', async () => {
    server.cardPlan = true
    const user = userEvent.setup()
    renderHome()
    await loaded()
    const yes = await within(row('Plano de saúde')).findByRole('button', { name: money('Lançar a compra de R$ 300,00') })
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
    await within(row('Plano de saúde')).findByRole('button', { name: /Lançar a compra/ })
    await user.click(button('Plano de saúde', 'Ainda não'))
    expect(within(row('Plano de saúde')).queryByLabelText('Vou pagar em')).not.toBeInTheDocument()
    expect(button('Plano de saúde', 'Voltar à pergunta')).toHaveFocus()
  })

  it('does not read a lost card purchase as moved to its purchase date', async () => {
    server.cardPlan = true
    // The invoice falls due after the day of the purchase.
    server.cardDue = addDays(LATE_DAY, 15)
    const user = userEvent.setup()
    renderHome()
    await loaded()
    const yes = await within(row('Plano de saúde')).findByRole('button', { name: /Lançar a compra/ })
    server.down = true
    await user.click(yes)
    expect(await within(row('Plano de saúde')).findByRole('alert')).toBeInTheDocument()
    await user.click(button('Plano de saúde', 'Ainda não'))
    server.down = false
    act(() => { reportApiReachability(true) })
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes('/occurrences?from='))).toBe(true))
    await act(() => new Promise<void>((done) => setTimeout(done, 50)))

    // Whatever undo the row offers is pressed: it must not move the purchase.
    const undo = within(row('Plano de saúde')).queryByRole('button', { name: 'Desfazer' })
    if (undo) await user.click(undo)
    expect(writes().filter((path) => path.endsWith('/reschedule'))).toEqual([])
    expect(row('Plano de saúde')).not.toHaveTextContent('Adiada para')
    expect(row('Plano de saúde')).toHaveTextContent('Nada foi registrado.')
  })

  async function payPart(user: ReturnType<typeof userEvent.setup>) {
    await user.click(button('Fatura Nubank', /Registrar pagamento de/))
    await within(row('Fatura Nubank')).findByRole('option', { name: 'Conta Corrente' })
    const amount = within(row('Fatura Nubank')).getByLabelText('Valor pago')
    await user.clear(amount)
    await user.type(amount, '100')
    await user.click(button('Fatura Nubank', /^Registrar R\$/))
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
    const again = within(row('Fatura Nubank')).queryByRole('button', { name: /^Registrar R\$/ })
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
    await waitFor(() => expect(button('Fatura Nubank', /^Registrar R\$/)).toBeEnabled())
    expect(row('Fatura Nubank')).not.toHaveTextContent('Pagamento registrado')
    expect(within(row('Fatura Nubank')).queryByRole('button', { name: 'Desfazer' })).not.toBeInTheDocument()
  })

  it('says on "Ainda não" the day the forecast has for a bill that is not due yet', async () => {
    server.rentDue = AHEAD_DAY
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(await within(row('Aluguel')).findByRole('button', { name: 'É outro' }))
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

describe('a bill whose account is archived', () => {
  const sentence = 'A conta Conta Corrente está arquivada. Para lançar, escolha outra em Recorrentes.'
  const said = (name: string) =>
    within(row(name)).getByText((_, node) => node?.tagName === 'P' && node.textContent === sentence)

  it('says where to pick another account instead of offering to post', async () => {
    server.unassigned = true
    renderHome()
    await loaded()
    await waitFor(() => expect(said('Plano de saúde')).toBeInTheDocument())
    const plan = within(row('Plano de saúde'))
    expect(plan.getByRole('link', { name: 'Recorrentes' })).toHaveAttribute('href', '/commitments')
    expect(plan.queryByRole('button', { name: /lançar/ })).not.toBeInTheDocument()
    expect(plan.getByRole('button', { name: 'Ainda não' })).toBeEnabled()
    expect(plan.getByRole('button', { name: 'Não vou pagar' })).toBeEnabled()
  })

  it('keeps the focus on a control through "Ainda não", the way back, the skip and its undo', async () => {
    server.unassigned = true
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Plano de saúde', 'Ainda não'))
    expect(button('Plano de saúde', 'Voltar à pergunta')).toHaveFocus()
    await user.click(button('Plano de saúde', 'Voltar à pergunta'))
    expect(button('Plano de saúde', 'Ainda não')).toHaveFocus()
    await user.click(button('Plano de saúde', 'Não vou pagar'))
    await waitFor(() => expect(button('Plano de saúde', 'Desfazer')).toHaveFocus())
    expect(writes()).toEqual([`/commitments/7/occurrences/${LATE_DAY}/skip`])
    await user.click(button('Plano de saúde', 'Desfazer'))
    await waitFor(() => expect(button('Plano de saúde', 'Ainda não')).toHaveFocus())
  })

  /** The health plan now has an entry on the books that looks like it. */
  function withMatchingEntry() {
    server.unassigned = true
    const fetchMock = vi.mocked(fetch)
    const answer = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes('/commitments/7/') && url.endsWith('/link-candidates')) {
        return respond(server.plan === 'SCHEDULED'
          ? [{ source: 'TRANSACTION', id: 41, description: 'Plano pago', date: LATE_DAY, amount: 612.4, currency: 'BRL', likely: true }]
          : [])
      }
      const response = await answer(input, init)
      if (!url.includes('/forecast?')) return response
      const body = await response.json()
      return respond({
        ...body,
        events: body.events.map((event: { commitmentId: number }) =>
          event.commitmentId === 7 ? { ...event, likelyRecorded: true } : event),
      })
    })
  }

  it('still links an entry that already records it', async () => {
    withMatchingEntry()
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(await within(row('Plano de saúde')).findByRole('button', { name: /É esse: ligar/ }))
    await waitFor(() => expect(button('Plano de saúde', 'Desfazer')).toHaveFocus())
    expect(writes()).toEqual([`/commitments/7/occurrences/${LATE_DAY}/link`])
  })

  it('after "É outro" says where to pick an account, with the focus on "Ainda não"', async () => {
    withMatchingEntry()
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(await within(row('Plano de saúde')).findByRole('button', { name: 'É outro' }))
    expect(said('Plano de saúde')).toBeInTheDocument()
    expect(within(row('Plano de saúde')).queryByRole('button', { name: /lançar/ })).not.toBeInTheDocument()
    expect(button('Plano de saúde', 'Ainda não')).toHaveFocus()
  })

  it('reads as before for a planning-only bill', async () => {
    server.unassigned = true
    const fetchMock = vi.mocked(fetch)
    const answer = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) =>
      String(input).endsWith('/commitments')
        ? respond([{ id: 7, targetKind: 'PROJECTION_ONLY', accountName: null, amount: 612.4, currency: 'BRL' }])
        : answer(input, init))
    renderHome()
    await loaded()
    await waitFor(() => expect(row('Plano de saúde')).toHaveTextContent('Conta só de planejamento.'))
    expect(row('Plano de saúde')).not.toHaveTextContent(/arquivada/)
  })

  const notHeldBack = async () => {
    expect(button('Plano de saúde', 'Ainda não')).toBeEnabled()
    expect(button('Plano de saúde', 'Não vou pagar')).toBeEnabled()
    await waitFor(() => expect(button('Aluguel', /Paguei: lançar/)).toBeEnabled())
  }

  it('offers no posting while the recurring bills are loading, and keeps the focus', async () => {
    server.unassigned = true
    server.provisional = false
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const fetchMock = vi.mocked(fetch)
    const answer = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/commitments')) await gate
      return answer(input, init)
    })
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await notHeldBack()
    expect(button('Plano de saúde', /lançar/)).toBeDisabled()
    await user.click(button('Plano de saúde', 'Ainda não'))
    await user.click(button('Plano de saúde', 'Voltar à pergunta'))
    expect(document.body).not.toHaveFocus()

    await act(async () => release())

    await waitFor(() => expect(said('Plano de saúde')).toBeInTheDocument())
    expect(within(row('Plano de saúde')).queryByRole('button', { name: /lançar/ })).not.toBeInTheDocument()
    await waitFor(() => expect(button('Plano de saúde', 'Ainda não')).toHaveFocus())
  })

  it('offers no posting after the recurring bills failed, and reads them again', async () => {
    server.unassigned = true
    server.provisional = false
    server.commitmentsFail = true
    const user = userEvent.setup()
    renderHome()
    await loaded()
    const again = await screen.findByRole('button', { name: 'Tentar novamente' })
    await notHeldBack()
    expect(button('Plano de saúde', /lançar/)).toBeDisabled()

    server.commitmentsFail = false
    await user.click(again)

    await waitFor(() => expect(said('Plano de saúde')).toBeInTheDocument())
    expect(within(row('Plano de saúde')).queryByRole('button', { name: /lançar/ })).not.toBeInTheDocument()
    await waitFor(() => expect(again).not.toBeInTheDocument())
    expect(document.body).not.toHaveFocus()
  })
})

describe('a bill that may already be recorded', () => {
  it('cannot be recorded before the matching entries have answered', async () => {
    let release!: () => void
    server.candidatesGate = new Promise((resolve) => { release = resolve })
    renderHome()
    await loaded()
    expect(button('Aluguel', /Paguei: lançar/)).toBeDisabled()
    await act(async () => release())
    expect(await within(row('Aluguel')).findByRole('button', { name: /É esse: ligar/ })).toBeEnabled()
  })

  async function linkAndUndo(user: ReturnType<typeof userEvent.setup>, beforeUndo: () => void) {
    renderHome()
    await loaded()
    await user.click(await within(row('Aluguel')).findByRole('button', { name: /É esse: ligar/ }))
    await within(row('Aluguel')).findByRole('button', { name: 'Desfazer' })
    beforeUndo()
    await user.click(button('Aluguel', 'Desfazer'))
    await waitFor(() => expect(writes().at(-1)).toMatch(/unlink$/))
    await within(row('Aluguel')).findByRole('button', { name: /lançar/ })
  }

  it('after undoing a link, cannot record while the entries are read again', async () => {
    let release!: () => void
    const user = userEvent.setup()
    await linkAndUndo(user, () => {
      server.candidatesGate = new Promise((resolve) => { release = resolve })
    })
    expect(button('Aluguel', /Paguei: lançar/)).toBeDisabled()
    await act(async () => release())
    expect(await within(row('Aluguel')).findByRole('button', { name: /É esse: ligar/ })).toBeEnabled()
  })

  it('after undoing a link, cannot record when that second read fails', async () => {
    const user = userEvent.setup()
    await linkAndUndo(user, () => { server.candidatesFail = true })
    await within(row('Aluguel')).findByText(/Não deu para conferir/)
    expect(button('Aluguel', /Paguei: lançar/)).toBeDisabled()
  })

  it('keeps the focus on something that exists as the row changes under it', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(await within(row('Aluguel')).findByRole('button', { name: 'É outro' }))
    expect(button('Aluguel', /Paguei: lançar/)).toHaveFocus()
    await user.click(button('Fatura Nubank', /Registrar pagamento de/))
    expect(within(row('Fatura Nubank')).getByLabelText('Saiu da conta')).toHaveFocus()
    await user.click(button('Fatura Nubank', 'Fechar'))
    expect(button('Fatura Nubank', /Registrar pagamento de/)).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'provisório' }))
    screen.getByRole('button', { name: 'Ver a conta' }).focus()
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: 'provisório' })).toHaveFocus()
  })

  it('says when that read fails, records nothing and reads again', async () => {
    server.candidatesFail = true
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await within(row('Aluguel')).findByText(/Não deu para conferir/)
    expect(button('Aluguel', /Paguei: lançar/)).toBeDisabled()
    expect(button('Aluguel', 'Ainda não')).toBeEnabled()
    server.candidatesFail = false
    await user.click(button('Aluguel', 'Conferir de novo'))
    expect(await within(row('Aluguel')).findByRole('button', { name: /É esse: ligar/ })).toBeEnabled()
  })
})

describe('what an answered row reads again', () => {
  const candidateReads = () => vi.mocked(fetch).mock.calls
    .filter(([input]) => String(input).endsWith('/link-candidates')).length

  async function payTheInvoice(user: ReturnType<typeof userEvent.setup>) {
    await user.click(button('Fatura Nubank', /Registrar pagamento de/))
    await within(row('Fatura Nubank')).findByRole('option', { name: 'Conta Corrente' })
    await user.click(button('Fatura Nubank', /^Registrar R\$/))
    await within(row('Fatura Nubank')).findByText(/Pagamento registrado/)
  }

  it('asks for the matching entries again after a payment, even with no newer forecast', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await within(row('Aluguel')).findByRole('button', { name: /É esse: ligar/ })
    expect(candidateReads()).toBe(1)
    // No newer forecast arrives to ask for them under a new key.
    server.forecastFails = true
    await payTheInvoice(user)
    await waitFor(() => expect(candidateReads()).toBe(2))
  })

  it('has the cards and the bills read again after a payment', async () => {
    const user = userEvent.setup()
    const elsewhere = [['credit-cards'], ['credit-cards', 2], ['commitments', 'upcoming', 2]]
    renderHome((cache) => elsewhere.forEach((key) => cache.setQueryData(key, [])))
    await loaded()
    await payTheInvoice(user)
    await waitFor(() => expect(elsewhere.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([true, true, true]))
  })
})

describe('past entries', () => {
  it('shows inside a bill only the entries around its due day, and the rest at the end', async () => {
    const near = addDays(LATE_DAY, -2)
    const far = addDays(LATE_DAY, 12)
    server.entries = [near, far]
    const user = userEvent.setup()
    renderHome()
    await loaded()
    const link = await within(row('Plano de saúde')).findByRole('button', {
      name: `Ver lançamentos de ${dayMonth(addDays(LATE_DAY, -5))} a ${dayMonth(addDays(LATE_DAY, 10))}`,
    })
    await user.click(link)
    expect(row('Plano de saúde')).toHaveTextContent(`Lançamento ${near}`)
    expect(row('Plano de saúde')).not.toHaveTextContent(`Lançamento ${far}`)

    await user.click(screen.getByRole('button', { name: 'Lançamentos antigos' }))
    expect(screen.getByText(`Lançamento ${far}`)).toBeVisible()
    expect(screen.getByRole('link', { name: 'Ver todos em Transações' })).toHaveAttribute('href', '/transactions')
  })

  it('offers no link inside a bill with nothing recorded around it', async () => {
    renderHome()
    await loaded()
    expect(within(row('Plano de saúde')).queryByRole('button', { name: /Ver lançamentos/ })).not.toBeInTheDocument()
  })
})

describe('reading the statement', () => {
  it('names what is in the accounts, what is left and the lowest balance with its amount', async () => {
    server.provisional = false
    renderHome()
    await loaded()
    await waitFor(() => expect(sentence()).toHaveTextContent(money('Você tem R$ 5.112,40')))
    const lead = screen.getByTestId('lead')
    expect(lead).toHaveTextContent(money('Pagando as contas em aberto, ficam R$ 1.424,27'))
    expect(lead).toHaveTextContent(money(`Menor saldo: R$ 1.324,27 em ${dayMonth(AHEAD_DAY)}`))
  })

  it('keeps the balance alone in its figure, sized to fit, with "em reais" beside it', async () => {
    server.missingRate = true
    renderHome()
    await loaded()
    await waitFor(() => expect(sentence()).toHaveTextContent(money('R$ 5.112,40 em reais.')))
    const figure = sentence().querySelector('strong')!
    expect(figure.textContent).not.toMatch(/reais/)
    expect(figure.style.getPropertyValue('--chars')).toBe(String(figure.textContent!.length))
  })

  it('says that a bill with no account is not in what is left', async () => {
    server.unassigned = true
    renderHome()
    await loaded()
    await waitFor(() => expect(screen.getByTestId('lead')).toHaveTextContent(/sem contar as que não têm conta/))
  })

  it('turns a recorded bill neutral, with the day it was recorded on', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Plano de saúde', /Paguei: lançar/))
    await within(row('Plano de saúde')).findByRole('button', { name: 'Desfazer' })
    expect(row('Plano de saúde')).toHaveTextContent(`Lançada com data de ${dayMonth(LATE_DAY)}`)
    expect(row('Plano de saúde')).not.toHaveTextContent(/atrasada/)
    expect(line('Plano de saúde')).toHaveAccessibleName(/lançada.*Plano de saúde/)
  })

  it('shows the account and the category the entry will use, both changeable', async () => {
    renderHome()
    await loaded()
    const account = await screen.findByRole('combobox', { name: 'de' })
    await waitFor(() => expect(account).toHaveDisplayValue('Conta Corrente'))
    expect(screen.getByRole('combobox', { name: 'Categoria' })).toHaveDisplayValue('Categoria')
  })

  it('shows one date offline and online for the same balance', async () => {
    vaultState = 'UNLOCKED_OFFLINE'
    renderHome()
    await loaded()
    await waitFor(() => expect(sentence()).toHaveTextContent(`até ${dayMonth(addDays(TODAY, 30))}`))
    expect(sentence()).not.toHaveTextContent(`até ${dayMonth(addDays(TODAY, 90))}`)
  })
})

describe('a refusal is not a lost answer', () => {
  const plan = () => within(row('Plano de saúde'))
  const noAnswers = () => {
    expect(plan().queryByRole('button', { name: /lançar|Não vou|Ainda não|Mudar a data/ })).not.toBeInTheDocument()
    expect(plan().queryByRole('button', { name: 'Desfazer' })).not.toBeInTheDocument()
  }

  it.each([
    ['Paguei: lançar', /Paguei: lançar/],
    ['Não vou pagar', /Não vou pagar/],
  ])('"%s" refused for a bill already posted offers no undo, posting or skip', async (_, label) => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    // The automatic run posted it and the screen has not heard yet.
    server.plan = 'MATERIALIZED'
    server.failWrites = 'refused'
    await user.click(button('Plano de saúde', label))
    expect(await plan().findByRole('alert')).toHaveTextContent('Não foi possível lançar agora.')
    await waitFor(() => expect(row('Plano de saúde')).toHaveTextContent('não está mais esperando resposta'))
    // A new connection report asks nothing about a refusal.
    act(() => { reportApiReachability(false) })
    act(() => { reportApiReachability(true) })
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
    noAnswers()
    expect(plan().getByRole('alert')).toHaveTextContent('Não foi possível lançar agora.')
    expect(document.activeElement).not.toBe(document.body)
  })

  it('a refused payment of an invoice already paid offers no payment or undo', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Fatura Nubank', /Registrar pagamento de/))
    await within(row('Fatura Nubank')).findByRole('option', { name: 'Conta Corrente' })
    server.invoicePaid = true
    server.failWrites = 'refused'
    await user.click(button('Fatura Nubank', /^Registrar R\$/))
    const invoice = () => within(row('Fatura Nubank'))
    expect(await invoice().findByRole('alert')).toHaveTextContent('Não foi possível lançar agora.')
    await waitFor(() => expect(row('Fatura Nubank')).toHaveTextContent('não está mais esperando resposta'))
    expect(invoice().queryByRole('button', { name: /Registrar|Desfazer/ })).not.toBeInTheDocument()
  })
})

describe('every likely entry is asked about', () => {
  it('asks about the second one, and records only after each was rejected', async () => {
    server.twoLikely = true
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(await within(row('Aluguel')).findByRole('button', { name: 'É outro' }))
    expect(row('Aluguel')).toHaveTextContent('Aluguel em dobro')
    expect(within(row('Aluguel')).queryByRole('button', { name: /Paguei/ })).not.toBeInTheDocument()
    expect(button('Aluguel', /É esse: ligar/)).toHaveFocus()
    await user.click(button('Aluguel', 'É outro'))
    expect(button('Aluguel', /Paguei: lançar/)).toHaveFocus()
    expect(writes()).toEqual([])
  })

  describe('one saved after the entries were read', () => {
    const candidateReads = () => vi.mocked(fetch).mock.calls
      .filter(([input]) => String(input).endsWith('/link-candidates')).length
    const forecastArrives = () => act(() => client.invalidateQueries({ queryKey: ['forecast'] }))

    async function open() {
      renderHome()
      keepFreshAfterChange(client)
      await loaded()
    }

    /** Rejects the first entry: the new one is asked about, and nothing is posted. */
    async function secondIsAsked(user: ReturnType<typeof userEvent.setup>) {
      await user.click(await within(row('Aluguel')).findByRole('button', { name: 'É outro' }))
      expect(row('Aluguel')).toHaveTextContent('Aluguel em dobro')
      expect(within(row('Aluguel')).queryByRole('button', { name: /Paguei/ })).not.toBeInTheDocument()
    }

    it('is asked about after the quick line wrote it', async () => {
      const user = userEvent.setup()
      await open()
      await within(row('Aluguel')).findByRole('button', { name: 'É outro' })
      expect(candidateReads()).toBe(1)
      await screen.findByRole('option', { name: 'Alimentação' })
      await user.type(screen.getByRole('textbox', { name: 'Gastei' }), '2100')
      await user.type(screen.getByRole('textbox', { name: 'Com o quê' }), 'Aluguel de hoje')
      await user.selectOptions(screen.getByRole('combobox', { name: 'Categoria' }), 'Alimentação')
      server.twoLikely = true
      await user.click(screen.getByRole('button', { name: 'Anotar' }))
      await screen.findByText('Gasto anotado.')
      await waitFor(() => expect(client.isFetching()).toBe(0))
      await secondIsAsked(user)
      expect(writes()).toEqual(['/transactions'])
      // One read per forecast, and no more.
      expect(candidateReads()).toBe(2)
    })

    it('is asked about after a save elsewhere, which only the forecast tells', async () => {
      const user = userEvent.setup()
      await open()
      await within(row('Aluguel')).findByRole('button', { name: 'É outro' })
      server.twoLikely = true
      await forecastArrives()
      await waitFor(() => expect(client.isFetching()).toBe(0))
      await secondIsAsked(user)
      expect(writes()).toEqual([])
    })

    it('is not taken from a read that was already on its way', async () => {
      let early!: () => void
      let later!: () => void
      server.candidatesGate = new Promise((resolve) => { early = resolve })
      const user = userEvent.setup()
      await open()
      await waitFor(() => expect(candidateReads()).toBe(1))
      server.twoLikely = true
      server.candidatesGate = new Promise((resolve) => { later = resolve })
      await forecastArrives()
      // The list from before the save answers first: it is not the answer.
      await act(async () => early())
      expect(button('Aluguel', /Paguei: lançar/)).toBeDisabled()
      await act(async () => later())
      await secondIsAsked(user)
      expect(writes()).toEqual([])
    })

    it('keeps posting held when the new read fails, until it is read again', async () => {
      const user = userEvent.setup()
      await open()
      await user.click(await within(row('Aluguel')).findByRole('button', { name: 'É outro' }))
      expect(button('Aluguel', /Paguei: lançar/)).toBeEnabled()
      server.twoLikely = true
      server.candidatesFail = true
      await forecastArrives()
      await within(row('Aluguel')).findByText(/Não deu para conferir/)
      expect(button('Aluguel', /Paguei: lançar/)).toBeDisabled()
      server.candidatesFail = false
      await user.click(button('Aluguel', 'Conferir de novo'))
      await waitFor(() => expect(row('Aluguel')).toHaveTextContent('Aluguel em dobro'))
      expect(within(row('Aluguel')).queryByRole('button', { name: /Paguei/ })).not.toBeInTheDocument()
      expect(writes()).toEqual([])
    })
  })
})

describe('nothing is recorded from a forecast that is not current', () => {
  const WAIT = 'só depois de atualizar a previsão'

  async function writeExpense(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByRole('option', { name: 'Alimentação' })
    await user.type(screen.getByRole('textbox', { name: 'Gastei' }), '612,40')
    await user.type(screen.getByRole('textbox', { name: 'Com o quê' }), 'Plano de saúde')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Categoria' }), 'Alimentação')
    await user.click(screen.getByRole('button', { name: 'Anotar' }))
    await screen.findByText('Gasto anotado.')
  }

  it('holds "Paguei: lançar" when the reread after a written expense fails', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    server.forecastFails = true
    await writeExpense(user)
    const yes = button('Plano de saúde', /Paguei: lançar/)
    await waitFor(() => expect(yes).toBeDisabled())
    expect(yes).toHaveAccessibleDescription(new RegExp(WAIT))
    await user.click(yes)
    expect(writes()).toEqual(['/transactions'])
  })

  it('holds it while the forecast is read again, then gives it back', async () => {
    renderHome()
    await loaded()
    button('Plano de saúde', /Paguei: lançar/)
    server.held = []
    act(() => { void client.invalidateQueries({ queryKey: ['forecast'] }) })
    await waitFor(() => expect(button('Plano de saúde', /Paguei: lançar/)).toBeDisabled())
    expect(row('Plano de saúde')).toHaveTextContent(WAIT)
    const release = server.held
    server.held = null
    await act(async () => release.forEach((done) => done()))
    await waitFor(() => expect(button('Plano de saúde', /Paguei: lançar/)).toBeEnabled())
  })

  it('holds the invoice payment too, and says why', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Fatura Nubank', /Registrar pagamento de/))
    server.forecastFails = true
    await act(() => client.invalidateQueries({ queryKey: ['forecast'] }))
    const pay = button('Fatura Nubank', /^Registrar R\$/)
    await waitFor(() => expect(pay).toBeDisabled())
    expect(pay).toHaveAccessibleDescription(new RegExp(WAIT))
  })

  it('keeps focus on the row when a refusal leaves the button waiting, then gives it the button', async () => {
    server.failWrites = 'refused'
    const user = userEvent.setup()
    renderHome()
    await loaded()
    button('Plano de saúde', /Paguei: lançar/)
    let release!: () => void
    server.gate = new Promise((resolve) => { release = resolve })
    await user.click(button('Plano de saúde', /Paguei: lançar/))
    server.held = []
    await act(async () => release())
    await waitFor(() => expect(line('Plano de saúde')).toHaveFocus())
    const reads = server.held
    server.held = null
    await act(async () => reads.forEach((done) => done()))
    await waitFor(() => expect(button('Plano de saúde', /Paguei: lançar/)).toHaveFocus())
  })
})

describe('the writing line', () => {
  async function fill(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByRole('option', { name: 'Alimentação' })
    await screen.findByRole('option', { name: 'Conta Corrente' })
    await user.type(screen.getByRole('textbox', { name: 'Gastei' }), '12,50')
    await user.type(screen.getByRole('textbox', { name: 'Com o quê' }), 'Café')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Categoria' }), 'Alimentação')
  }
  const sent = () => vi.mocked(fetch).mock.calls.find(
    ([input, init]) => init?.method === 'POST' && String(input).endsWith('/transactions'),
  )!
  const entryReads = () => vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes('/transactions?')).length
  const UNKNOWN = 'Não deu para confirmar se o gasto foi salvo. Confira em "Anotado hoje" antes de anotar de novo.'

  it.each(['lost', 'broken'] as const)('says it cannot tell after a %s answer and reads today again', async (how) => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await fill(user)
    const before = entryReads()
    server.failWrites = how
    await user.click(screen.getByRole('button', { name: 'Anotar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(UNKNOWN)
    expect(screen.getByRole('textbox', { name: 'Gastei' })).toHaveValue('12,50')
    expect(screen.getByRole('textbox', { name: 'Com o quê' })).toHaveValue('Café')
    await waitFor(() => expect(entryReads()).toBeGreaterThan(before))
  })

  it('keeps the server message when the expense is refused', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await fill(user)
    server.failWrites = 'refused'
    await user.click(screen.getByRole('button', { name: 'Anotar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível lançar agora.')
    expect(screen.queryByText(UNKNOWN)).not.toBeInTheDocument()
  })

  it('sends no currency with "Sem conta", so the server uses the base one', async () => {
    // Neither read says which currency is the base.
    server.dashboardFails = true
    server.forecastFails = true
    const user = userEvent.setup()
    renderHome()
    await fill(user)
    await user.selectOptions(screen.getByRole('combobox', { name: 'de' }), 'Sem conta')
    await user.click(screen.getByRole('button', { name: 'Anotar' }))
    await screen.findByText('Gasto anotado.')
    const body = JSON.parse(String(sent()[1]!.body))
    expect(body).not.toHaveProperty('currency')
    expect(body.accountId).toBeNull()
  })

  it('erases nothing typed during the save, keeps focus and sends once', async () => {
    let release!: () => void
    server.gate = new Promise((resolve) => { release = resolve })
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await fill(user)
    const save = screen.getByRole('button', { name: 'Anotar' })
    await user.click(save)
    // Busy, but still the control that holds the focus.
    await waitFor(() => expect(save).toHaveAttribute('aria-disabled', 'true'))
    expect(save).not.toHaveAttribute('disabled')
    await user.click(save)
    const what = screen.getByRole('textbox', { name: 'Com o quê' })
    await user.clear(what)
    await user.type(what, 'Pão')
    await act(async () => release())
    await screen.findByText('Gasto anotado.')
    expect(what).toHaveValue('Pão')
    expect(what).toHaveFocus()
    expect(screen.getByRole('textbox', { name: 'Gastei' })).toHaveValue('')
    expect(writes()).toEqual(['/transactions'])
  })

  it('keeps the line through the rereads after a lost answer, then shows the recorded expense once', async () => {
    const user = userEvent.setup()
    // As in main.tsx: kept fresh before the home first renders.
    renderHome((cache) => keepFreshAfterChange(cache))
    await loaded()
    await fill(user)
    await waitFor(() => expect(client.isFetching()).toBe(0))
    const reads = (path: string) => vi.mocked(fetch).mock.calls
      .filter(([input, init]) => !init?.method && String(input).includes(path)).length
    const figureReads = () => [reads('/dashboard'), reads('/forecast'), reads('/transactions?')]
    const before = figureReads()
    // Every attempt, also one made while nothing answers.
    const posts = () => vi.mocked(fetch).mock.calls
      .filter(([input, init]) => init?.method === 'POST' && String(input).endsWith('/transactions'))
    const amount = screen.getByRole('textbox', { name: 'Gastei' })
    const save = screen.getByRole('button', { name: 'Anotar' })

    // The API records the expense and stops answering before its answer arrives.
    server.appliedThenLost = true
    await user.click(save)
    expect(await screen.findByText(UNKNOWN)).toHaveAttribute('role', 'alert')
    server.entries = [TODAY]
    server.balances = [{ currency: 'BRL', amount: 5099.9 }]

    // All of it is asked again; the figures the save changed are not shown as current.
    await waitFor(() => figureReads().forEach((count, index) => expect(count).toBeGreaterThan(before[index])))
    await waitFor(() => expect(sentence()).toHaveTextContent('O seu saldo não carregou.'))
    expect(amount).toHaveValue('12,50')
    expect(save).toHaveFocus()

    server.appliedThenLost = false
    server.down = false
    server.held = []
    act(() => { reportApiReachability(true) })
    await waitFor(() => expect(sentence()).toHaveTextContent('atualizando…'))
    expect(screen.getByText(UNKNOWN)).toBeInTheDocument()
    expect(amount).toHaveValue('12,50')
    expect(save).toHaveFocus()

    const held = server.held
    server.held = null
    await act(async () => held.forEach((done) => done()))
    await waitFor(() => expect(sentence()).toHaveTextContent(money('Você tem R$ 5.099,90.')))
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(screen.getAllByText(`Lançamento ${TODAY}`)).toHaveLength(1)
    expect(screen.getByText(UNKNOWN)).toBeInTheDocument()
    expect(amount).toHaveValue('12,50')
    expect(save).toHaveFocus()
    expect(posts()).toHaveLength(1)

    // An answered save on the route, so nothing lost outlives this test.
    await api.post('/transactions', {})
  })
})

describe('the home says only what it knows', () => {
  const settled = () => waitFor(() => expect(client.isFetching()).toBe(0))
  const account = (currency: string, archived = false) => ({ currency, archived })
  const STALE = 'Não deu para atualizar agora. Os números são da última leitura.'
  const reread = (key: string) => act(() => client.refetchQueries({ queryKey: [key] }))
  const changed = (key: string) => act(() => client.invalidateQueries({ queryKey: [key] }))

  async function writeExpense(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByRole('option', { name: 'Alimentação' })
    await user.type(screen.getByRole('textbox', { name: 'Gastei' }), '10')
    await user.type(screen.getByRole('textbox', { name: 'Com o quê' }), 'Café')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Categoria' }), 'Alimentação')
    await user.click(screen.getByRole('button', { name: 'Anotar' }))
    await screen.findByText('Gasto anotado.')
  }

  it('says zero for the main currency the API leaves out, not what another one holds', async () => {
    server.accounts = [account('BRL'), account('USD')]
    server.balances = [{ currency: 'USD', amount: 50 }]
    renderHome()
    await loaded()
    await settled()
    expect(sentence()).toHaveTextContent(money('Você tem R$ 0,00 em reais.'))
    expect(sentence()).toHaveTextContent('Cobre o previsto')
  })

  it('says zero in the currency of the account when none is in the main one', async () => {
    server.empty = true
    server.accounts = [account('USD')]
    server.balances = []
    renderHome()
    await settled()
    expect(sentence()).toHaveTextContent(/Você tem US\$\s0,00\./)
  })

  it('says a negative balance as such, with nothing about when money runs out', async () => {
    server.balances = [{ currency: 'BRL', amount: -100 }]
    renderHome()
    await loaded()
    await settled()
    expect(sentence()).toHaveTextContent(money('Você está R$ 100,00 no negativo.'))
    expect(sentence()).not.toHaveTextContent(/Falta dinheiro|Cobre|-R\$/)
  })

  it('says there is no active account when there is data and only archived ones', async () => {
    server.accounts = [account('BRL', true)]
    server.balances = []
    renderHome()
    await loaded()
    await settled()
    expect(sentence()).toHaveTextContent('Você não tem nenhuma conta ativa.')
  })

  it('claims nothing about accounts that have not answered', async () => {
    server.balances = []
    server.accountsGate = new Promise<void>(() => {})
    renderHome()
    await loaded()
    await waitFor(() => expect(client.isFetching()).toBe(1))
    expect(sentence()).toHaveTextContent('Carregando o seu saldo…')
    expect(screen.queryByText('Nenhuma conta esperando.')).not.toBeInTheDocument()
  })

  it('does not say no bill waits when the balance did not load', async () => {
    // A forecast with nothing waiting in it.
    server.empty = true
    server.zeroAccount = true
    server.dashboardFails = true
    renderHome()
    await settled()
    expect(sentence()).toHaveTextContent('O seu saldo não carregou.')
    expect(client.getQueryState(['forecast', 30, null])!.status).toBe('success')
    expect(screen.queryByText('Nenhuma conta esperando.')).not.toBeInTheDocument()
  })

  it('goes to zero when a save empties the account', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    server.balances = []
    await writeExpense(user)
    await waitFor(() => expect(sentence()).toHaveTextContent(money('Você tem R$ 0,00.')))
  })

  it('keeps the balance and says the accounts did not load', async () => {
    server.accountsFail = true
    renderHome()
    await loaded()
    await settled()
    expect(sentence()).toHaveTextContent(money('R$ 5.112,40'))
    expect(screen.getByText(/As contas não carregaram\./)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Anotar' })).not.toBeInTheDocument()
  })

  it('marks the balances of a second currency as provisional too', async () => {
    server.provisional = false
    server.usdBill = true
    renderHome()
    await loaded()
    const ahead = await screen.findByRole('region', { name: 'O que vem pela frente' })
    expect(within(ahead).getByText('saldos provisórios')).toBeInTheDocument()
    expect(within(ahead).getByText('Hospedagem').closest('li')).toHaveTextContent(', provisório')
    expect(within(ahead).getByText('Internet').closest('li')).not.toHaveTextContent('provisório')
  })

  it('says the entries are loading, and that they did not load, never that there are none', async () => {
    let release = () => {}
    server.entriesGate = new Promise<void>((resolve) => { release = resolve })
    server.entriesFail = true
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(screen.getByRole('button', { name: 'Lançamentos antigos' }))
    expect(screen.getAllByText('Carregando os lançamentos…').length).toBeGreaterThan(0)
    expect(screen.queryByText(/Nada nos últimos/)).not.toBeInTheDocument()
    await act(async () => release())
    await waitFor(() => expect(screen.getAllByText(/Os lançamentos não carregaram\./).length).toBeGreaterThan(0))
    expect(screen.queryByText(/Nada nos últimos/)).not.toBeInTheDocument()
    server.entriesFail = false
    server.entries = [TODAY]
    const failed = screen.getAllByText(/Os lançamentos não carregaram\./)[0]
    await user.click(within(failed).getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByText(`Lançamento ${TODAY}`)).toBeInTheDocument()
  })

  it('says the list may be old when the reread after a change fails', async () => {
    server.entries = [TODAY]
    renderHome()
    await loaded()
    await screen.findByText(`Lançamento ${TODAY}`)
    server.entriesFail = true
    await changed('transactions')
    expect(await screen.findByText(/A lista pode estar desatualizada\./)).toBeInTheDocument()
    expect(screen.getByText(`Lançamento ${TODAY}`)).toBeInTheDocument()
  })

  describe('the thirty days', () => {
    const on = (day: Date) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(day)
    }
    afterEach(() => { vi.useRealTimers() })

    it('reach a third month', async () => {
      on(new Date(2027, 2, 1, 12))
      server.empty = true
      server.zeroAccount = true
      server.entries = ['2027-01-31']
      renderHome()
      await settled()
      fireEvent.click(screen.getByRole('button', { name: 'Lançamentos antigos' }))
      expect(await screen.findByText('Lançamento 2027-01-31')).toBeInTheDocument()
    })

    it('lose nothing in a month with more than a page of entries', async () => {
      on(new Date(2027, 2, 20, 12))
      server.empty = true
      server.zeroAccount = true
      server.entries = [...Array<string>(100).fill('2027-03-20'), '2027-03-02']
      renderHome()
      await settled()
      fireEvent.click(screen.getByRole('button', { name: 'Lançamentos antigos' }))
      expect(await screen.findByText('Lançamento 2027-03-02')).toBeInTheDocument()
    })
  })

  it('keeps the figures when a background reread fails with nothing changed', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await waitFor(() => expect(screen.getByTestId('lead')).toHaveTextContent(money('ficam R$ 1.424,27')))
    server.forecastFails = true
    server.dashboardFails = true
    await reread('forecast')
    await reread('dashboard')
    expect(await screen.findByText(new RegExp(STALE))).toBeInTheDocument()
    expect(sentence()).toHaveTextContent(money('R$ 5.112,40'))
    expect(screen.getByTestId('lead')).toHaveTextContent(money('ficam R$ 1.424,27'))
    expect(screen.getByRole('region', { name: 'O que vem pela frente' })).toHaveTextContent('menor saldo')
    // Kept to be read, not to record from.
    expect(button('Plano de saúde', /Paguei: lançar/)).toBeDisabled()
    server.forecastFails = false
    server.dashboardFails = false
    await user.click(within(screen.getByText(new RegExp(STALE))).getByRole('button', { name: 'Tentar novamente' }))
    await waitFor(() => expect(screen.queryByText(new RegExp(STALE))).not.toBeInTheDocument())
  })

  it('hides the figures when a change follows that failure and cannot be read', async () => {
    renderHome()
    await loaded()
    await waitFor(() => expect(screen.getByTestId('lead')).toHaveTextContent(money('ficam R$ 1.424,27')))
    server.forecastFails = true
    server.dashboardFails = true
    await reread('forecast')
    await reread('dashboard')
    await changed('forecast')
    await changed('dashboard')
    await waitFor(() => expect(sentence()).toHaveTextContent('O seu saldo não carregou.'))
    expect(screen.getByTestId('lead')).toHaveTextContent(/não atualizou/)
    expect(document.body).not.toHaveTextContent(money('R$ 1.424,27'))
    expect(document.body).not.toHaveTextContent(new RegExp(STALE))
  })

  it.each(['refused', 'lost'] as const)('leaves the focus on the amount after a %s invoice payment', async (how) => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Fatura Nubank', /Registrar pagamento de/))
    await within(row('Fatura Nubank')).findByRole('option', { name: 'Conta Corrente' })
    server.failWrites = how
    await user.click(button('Fatura Nubank', /^Registrar R\$/))
    await within(row('Fatura Nubank')).findByRole('alert')
    await waitFor(() => expect(within(row('Fatura Nubank')).getByLabelText('Valor pago')).toHaveFocus())
  })

  it('offers to read the commitments again when a card purchase waits on them', async () => {
    server.cardPlan = true
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await within(row('Plano de saúde')).findByRole('button', { name: /Lançar a compra/ })
    server.commitmentsFail = true
    await changed('commitments')
    await waitFor(() => expect(row('Plano de saúde')).toHaveTextContent('só depois de atualizar a previsão'))
    server.commitmentsFail = false
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    await waitFor(() => expect(button('Plano de saúde', /Lançar a compra/)).toBeEnabled())
  })

  it('writes future balances in one form', async () => {
    renderHome()
    await loaded()
    const ahead = await screen.findByRole('region', { name: 'O que vem pela frente' })
    for (const word of within(ahead).getAllByText('fica')) expect(word).not.toHaveClass('visually-hidden')
    expect(readFileSync('src/features/home/home.css', 'utf8')).not.toContain('→')
  })

  it('puts the recovery notice above the title on first use', async () => {
    server.empty = true
    server.noRecoveryCode = true
    renderHome()
    await screen.findByRole('link', { name: 'Cadastrar a primeira conta' })
    const link = await screen.findByRole('link', { name: 'Gerar código no perfil' })
    expect(sentence().compareDocumentPosition(link) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
  })
})

describe('no line states what a read has not said', () => {
  /** A zero balance, nothing waiting and one event ahead. */
  const quiet = () => Object.assign(server, {
    plan: 'SKIPPED', rent: 'SKIPPED', invoicePaid: true, balances: [], accounts: [{ currency: 'BRL', archived: false }],
  })
  const FACTS = /Nenhuma conta|Cobre o previsto|Falta dinheiro|cadastre uma conta/

  it('says them once every read has answered', async () => {
    quiet()
    renderHome()
    await screen.findByText('Nenhuma conta esperando.')
    expect(sentence()).toHaveTextContent('Cobre o previsto')
  })

  it.each([
    ['/accounts', 'pending', 'Carregando o seu saldo…'],
    ['/accounts', 'failed', 'O seu saldo não carregou.'],
    ['/dashboard', 'pending', 'Carregando o seu saldo…'],
    ['/dashboard', 'failed', 'O seu saldo não carregou.'],
    ['/forecast', 'pending', 'Você tem'],
    ['/forecast', 'failed', 'Você tem'],
  ] as const)('with %s %s', async (path, how, headline) => {
    quiet()
    if (how === 'pending') server.stuck = path
    else if (path === '/accounts') server.accountsFail = true
    else if (path === '/dashboard') server.dashboardFails = true
    else server.forecastFails = true
    renderHome()
    await waitFor(() => expect(client.isFetching()).toBe(how === 'pending' ? 1 : 0))
    expect(sentence()).toHaveTextContent(headline)
    expect(document.body).not.toHaveTextContent(FACTS)
  })

  it('does not say there is no active account from a list whose reread failed', async () => {
    quiet()
    server.accountsFail = true
    renderHome((cache) => cache.setQueryData(['accounts'], []))
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(sentence()).toHaveTextContent('O seu saldo não carregou.')
    expect(document.body).not.toHaveTextContent(FACTS)
  })

  describe('with a cached empty account list whose reread failed and nothing else', () => {
    async function open(failure: true | 'network' = true) {
      server.empty = true
      server.accountsFail = failure
      renderHome((cache) => cache.setQueryData(['accounts'], [], { updatedAt: Date.now() - 1000 }))
      await waitFor(() => expect(client.isFetching()).toBe(0))
    }
    const again = () => screen.getByRole('button', { name: 'Tentar novamente' })

    it.each([['by the server', true], ['on the network', 'network']] as const)(
      'does not say the person has no account after a failure %s',
      async (_, failure) => {
        await open(failure)
        expect(sentence()).toHaveTextContent('O seu saldo não carregou.')
        expect(screen.queryByRole('link', { name: 'Cadastrar a primeira conta' })).not.toBeInTheDocument()
        expect(screen.queryByRole('list', { name: 'O que vai aparecer aqui' })).not.toBeInTheDocument()
        expect(document.body).not.toHaveTextContent(FACTS)
        expect(again()).toBeInTheDocument()
      },
    )

    it('hands the focus of "Tentar novamente" to the heading once the list is read', async () => {
      await open()
      server.accountsFail = false
      await userEvent.click(again())
      await waitFor(() => expect(sentence()).toHaveFocus())
      expect(sentence()).toHaveTextContent('Seu extrato começa com uma conta.')
    })

    it('keeps the focus on "Tentar novamente" when the list fails again', async () => {
      await open()
      await userEvent.click(again())
      await waitFor(() => expect(client.isFetching()).toBe(0))
      expect(again()).toHaveFocus()
    })
  })

  it.each([
    ['pending', 'Carregando as contas…'],
    ['failed', 'As contas não carregaram'],
  ] as const)('offers no empty payer list while /accounts is %s', async (how, option) => {
    if (how === 'pending') server.stuck = '/accounts'
    else server.accountsFail = true
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Fatura Nubank', /Registrar pagamento de/))
    expect(await within(row('Fatura Nubank')).findByRole('option', { name: option })).toBeInTheDocument()
    expect(row('Fatura Nubank')).not.toHaveTextContent('Nenhuma conta nesta moeda')
  })
})

describe('focus follows the answer of a button that leaves for it', () => {
  const gate = () => {
    let release!: () => void
    const wait = new Promise<void>((resolve) => { release = resolve })
    return { wait, release: () => act(async () => release()) }
  }
  const what = () => screen.getByRole('textbox', { name: 'Com o quê' })
  const settled = () => waitFor(() => expect(client.isFetching()).toBe(0))
  const retryIn = (element: HTMLElement) => within(element).getByRole('button', { name: 'Tentar novamente' })
  const ahead = () => screen.getByRole('region', { name: 'O que vem pela frente' })

  describe('"Conferir de novo" of the entries that may record a bill', () => {
    async function press(change: () => void, meanwhile?: () => void) {
      server.candidatesFail = true
      const user = userEvent.setup()
      renderHome()
      await loaded()
      await within(row('Aluguel')).findByText(/Não deu para conferir/)
      const answer = gate()
      server.candidatesFail = false
      change()
      server.candidatesGate = answer.wait
      await user.click(button('Aluguel', 'Conferir de novo'))
      meanwhile?.()
      await answer.release()
      await settled()
    }

    it('goes to the question on a match', async () => {
      await press(() => {})
      await waitFor(() => expect(within(row('Aluguel')).getByText(/Lançamento igual em/)).toHaveFocus())
    })

    it('goes to the posting button with no match', async () => {
      await press(() => { server.noLikely = true })
      await waitFor(() => expect(button('Aluguel', /Paguei: lançar/)).toHaveFocus())
    })

    it('goes back to the button when the read fails again', async () => {
      await press(() => { server.candidatesFail = true })
      await waitFor(() => expect(button('Aluguel', 'Conferir de novo')).toHaveFocus())
    })

    it('stays where the person went meanwhile', async () => {
      await press(() => {}, () => what().focus())
      await within(row('Aluguel')).findByText(/Lançamento igual em/)
      expect(what()).toHaveFocus()
    })
  })

  describe('"Conferir de novo" of a payment with no answer', () => {
    async function send(lose: () => void) {
      const user = userEvent.setup()
      renderHome()
      await loaded()
      await user.click(button('Fatura Nubank', /Registrar pagamento de/))
      await within(row('Fatura Nubank')).findByRole('option', { name: 'Conta Corrente' })
      lose()
      await user.click(button('Fatura Nubank', /^Registrar R\$/))
      await within(row('Fatura Nubank')).findByRole('button', { name: 'Conferir de novo' })
      server.appliedThenLost = false
      server.lostThenDown = false
      server.down = false
      return user
    }

    it('goes to the amount when the payment never arrived', async () => {
      const user = await send(() => { server.lostThenDown = true })
      await user.click(button('Fatura Nubank', 'Conferir de novo'))
      await waitFor(() => expect(within(row('Fatura Nubank')).getByLabelText('Valor pago')).toHaveFocus())
    })

    it('goes to "Desfazer" when it did arrive', async () => {
      const user = await send(() => { server.appliedThenLost = true })
      await user.click(button('Fatura Nubank', 'Conferir de novo'))
      await waitFor(() => expect(button('Fatura Nubank', 'Desfazer')).toHaveFocus())
    })

    it('stays where the person went meanwhile', async () => {
      const user = await send(() => { server.appliedThenLost = true })
      const answer = gate()
      server.invoiceGate = answer.wait
      await user.click(button('Fatura Nubank', 'Conferir de novo'))
      what().focus()
      await answer.release()
      await waitFor(() => expect(row('Fatura Nubank')).toHaveTextContent(/Pagamento registrado/))
      expect(what()).toHaveFocus()
    })
  })

  it('leaves the focus where the person went while an answer was saved', async () => {
    const answer = gate()
    server.gate = answer.wait
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Plano de saúde', /Paguei: lançar/))
    what().focus()
    await answer.release()
    await within(row('Plano de saúde')).findByRole('button', { name: 'Desfazer' })
    await settled()
    expect(what()).toHaveFocus()
  })

  describe('"Tentar novamente" of the entries', () => {
    const today = () => screen.getByRole('region', { name: /^Hoje/ })
    const older = () => screen.getByRole('button', { name: 'Lançamentos antigos' }).parentElement!

    async function press(where: () => HTMLElement, change: () => void) {
      server.entriesFail = true
      const user = userEvent.setup()
      renderHome()
      await loaded()
      await settled()
      await user.click(screen.getByRole('button', { name: 'Lançamentos antigos' }))
      change()
      const answer = gate()
      server.entriesGate = answer.wait
      await user.click(retryIn(where()))
      // The button leaves while the entries are on their way.
      await waitFor(() => expect(within(where()).queryByRole('button', { name: 'Tentar novamente' })).not.toBeInTheDocument())
      await answer.release()
      await settled()
    }
    const works = () => {
      server.entriesFail = false
      server.entries = [TODAY, RENT_DAY]
    }

    it('goes to the entries of today', async () => {
      await press(today, works)
      await waitFor(() => expect(within(today()).getByRole('list')).toHaveFocus())
    })

    it('goes to the older entries from their own button', async () => {
      await press(older, works)
      await waitFor(() => expect(within(older()).getByRole('list')).toHaveFocus())
    })

    it('goes to "Nada nos últimos 30 dias" when there is none', async () => {
      await press(older, () => { server.entriesFail = false })
      await waitFor(() => expect(within(older()).getByText(/Nada nos últimos/)).toHaveFocus())
    })

    it('goes to the heading of today with nothing written today', async () => {
      await press(today, () => { server.entriesFail = false })
      await waitFor(() => expect(within(today()).getByRole('heading', { level: 2 })).toHaveFocus())
    })

    it.each([['today', today], ['older', older]] as const)('goes back to the %s button on a new failure', async (_, where) => {
      await press(where, () => {})
      await waitFor(() => expect(retryIn(where())).toHaveFocus())
    })
  })

  describe('"Tentar novamente" of the page', () => {
    async function press(fail: 'dashboardFails' | 'forecastFails', works: boolean, meanwhile?: () => void) {
      server[fail] = true
      const user = userEvent.setup()
      renderHome()
      await settled()
      server[fail] = !works
      server.held = []
      await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
      // The button leaves while the read is on its way.
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Tentar novamente' })).not.toBeInTheDocument())
      meanwhile?.()
      const reads = server.held
      server.held = null
      await act(async () => reads.forEach((done) => done()))
      await settled()
    }

    it('goes to the balance once it is read', async () => {
      await press('dashboardFails', true)
      await waitFor(() => expect(sentence()).toHaveFocus())
    })

    it('goes back to the button when the balance fails again', async () => {
      await press('dashboardFails', false)
      await waitFor(() => expect(screen.getByRole('button', { name: 'Tentar novamente' })).toHaveFocus())
    })

    it('goes to what is ahead once it is read', async () => {
      await press('forecastFails', true)
      await waitFor(() => expect(within(ahead()).getByRole('heading', { level: 2 })).toHaveFocus())
    })

    it('goes back to the button when what is ahead fails again', async () => {
      await press('forecastFails', false)
      await waitFor(() => expect(retryIn(ahead())).toHaveFocus())
    })

    it('stays where the person went meanwhile', async () => {
      await press('forecastFails', true, () => what().focus())
      await waitFor(() => expect(ahead()).toHaveTextContent('menor saldo'))
      expect(what()).toHaveFocus()
    })

    it.each([[true], [false]])('after figures kept from the last read, with the reread working: %s', async (works) => {
      const user = userEvent.setup()
      renderHome()
      await loaded()
      await settled()
      server.dashboardFails = true
      await act(() => client.refetchQueries({ queryKey: ['dashboard'] }))
      const notice = await screen.findByText(/Os números são da última leitura/)
      server.dashboardFails = !works
      await user.click(retryIn(notice))
      await settled()
      await waitFor(() => expect(works ? sentence() : retryIn(screen.getByText(/Os números são da última leitura/))).toHaveFocus())
    })
  })

  describe('"Tentar novamente" of the entry line', () => {
    async function press(change: () => void, meanwhile?: () => void) {
      server.accountsFail = true
      const user = userEvent.setup()
      renderHome()
      await loaded()
      await settled()
      const answer = gate()
      change()
      server.accountsGate = answer.wait
      await user.click(retryIn(screen.getByText(/As contas não carregaram\./)))
      meanwhile?.()
      await answer.release()
      await settled()
    }

    it('goes to the amount once the accounts are read', async () => {
      await press(() => { server.accountsFail = false })
      await waitFor(() => expect(screen.getByRole('textbox', { name: 'Gastei' })).toHaveFocus())
    })

    it('goes to the link when there is no account', async () => {
      await press(() => { server.accountsFail = false; server.accounts = [] })
      await waitFor(() => expect(screen.getByRole('link', { name: 'cadastre uma conta' })).toHaveFocus())
    })

    it('goes back to the button on a new failure', async () => {
      await press(() => {})
      await waitFor(() => expect(retryIn(screen.getByText(/As contas não carregaram\./))).toHaveFocus())
    })

    it('stays where the person went meanwhile', async () => {
      await press(() => { server.accountsFail = false }, () => line('Aluguel').focus())
      await screen.findByRole('button', { name: 'Anotar' })
      expect(line('Aluguel')).toHaveFocus()
    })
  })
})

describe('what an invoice still owes', () => {
  const offer = (value: string) => new RegExp(`Registrar pagamento de ${money(value).source}`)

  async function payPart(user: ReturnType<typeof userEvent.setup>) {
    await user.click(button('Fatura Nubank', /Registrar pagamento de/))
    await within(row('Fatura Nubank')).findByRole('option', { name: 'Conta Corrente' })
    const amount = within(row('Fatura Nubank')).getByLabelText('Valor pago')
    await user.clear(amount)
    await user.type(amount, '100')
    await user.click(button('Fatura Nubank', /^Registrar R\$/))
    await waitFor(() => expect(row('Fatura Nubank')).toHaveTextContent(/Pagamento registrado/))
  }

  it('offers only the rest after a part payment and all again after its undo, with no new forecast', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    server.forecastFails = true
    await payPart(user)
    await user.click(button('Fatura Nubank', offer('R$ 875,73')))
    expect(within(row('Fatura Nubank')).getByLabelText('Valor pago')).toHaveValue('875,73')
    expect(button('Fatura Nubank', /^Registrar R\$/)).toBeEnabled()
    await user.click(button('Fatura Nubank', 'Desfazer'))
    await within(row('Fatura Nubank')).findByRole('button', { name: offer('R$ 975,73') })
  })

  it('offers nothing after paying all of it, with no new forecast', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    server.forecastFails = true
    await user.click(button('Fatura Nubank', /Registrar pagamento de/))
    await within(row('Fatura Nubank')).findByRole('option', { name: 'Conta Corrente' })
    await user.click(button('Fatura Nubank', /^Registrar R\$/))
    await waitFor(() => expect(row('Fatura Nubank')).toHaveTextContent(/Pagamento registrado/))
    expect(within(row('Fatura Nubank')).queryByRole('button', { name: /Registrar/ })).not.toBeInTheDocument()
  })

  it('takes the owed amount from the recovery of a lost part payment', async () => {
    const user = userEvent.setup()
    renderHome()
    await loaded()
    await user.click(button('Fatura Nubank', /Registrar pagamento de/))
    await within(row('Fatura Nubank')).findByRole('option', { name: 'Conta Corrente' })
    const amount = within(row('Fatura Nubank')).getByLabelText('Valor pago')
    await user.clear(amount)
    await user.type(amount, '100')
    server.forecastFails = true
    server.appliedThenLost = true
    await user.click(button('Fatura Nubank', /^Registrar R\$/))
    await within(row('Fatura Nubank')).findByRole('alert')
    server.appliedThenLost = false
    server.down = false
    act(() => { reportApiReachability(true) })
    await waitFor(() => expect(button('Fatura Nubank', offer('R$ 875,73'))).toBeInTheDocument())
  })
})

describe('what has no account is said to be left out', () => {
  const settled = () => waitFor(() => expect(client.isFetching()).toBe(0))
  const END = addDays(TODAY, 30)
  const BEYOND = addDays(TODAY, 31)
  const plain = (node: Element) => node.textContent!.replace(/\s+/g, ' ')
  const said = () => plain(sentence())
  const lowest = () => screen.getByTestId('lead').querySelector('.home-lowest')!
  const leftOut = () => {
    const found = screen.queryByText(/fora deste cálculo/)
    return found && plain(found)
  }
  const HAVE = 'Você tem R$ 5.112,40.'
  const AS_BEFORE = `${HAVE} Cobre o previsto até ${dayMonth(END)}.`
  const WITH_ACCOUNT = `${HAVE} Cobre até ${dayMonth(END)} o que tem conta definida.`

  const noAccount = (over: Record<string, unknown>) =>
    bill({ accountId: null, accountName: null, unassigned: true, balanceAfter: null, ...over })
  const water = (over: Record<string, unknown> = {}) => noAccount({
    date: TODAY, description: 'Conta de água', amount: -87.65, commitmentId: 20, scheduledDate: TODAY,
    dueDate: TODAY, dueStatus: 'DUE_TODAY', ...over,
  })
  const invoice = (date = AHEAD_DAY) => noAccount({
    date, description: 'Fatura Teste', amount: -483.23, source: 'CARD_INVOICE', commitmentId: null,
    scheduledDate: null, invoiceId: 30, creditCardId: 2, dueDate: date, dueStatus: 'AHEAD',
  })
  const income = (date = AHEAD_DAY) => noAccount({
    date, description: 'Venda', amount: 100, commitmentId: 21, scheduledDate: date, dueDate: date, dueStatus: 'AHEAD',
  })
  /** Nothing with an account waits. */
  const nothingElseWaits = () => Object.assign(server, {
    plan: 'SKIPPED', rent: 'SKIPPED', invoicePaid: true, provisional: false,
  })

  async function open() {
    renderHome()
    await settled()
  }

  it('says so when only bills with no account wait, in order after the lowest balance', async () => {
    nothingElseWaits()
    server.loose = [water(), invoice()]
    server.summary = { unassignedOutflows: 570.88 }
    await open()
    expect(said()).toBe(WITH_ACCOUNT)
    expect(leftOut()).toBe('Sem conta definida, fora deste cálculo: R$ 570,88 a pagar.')
    const line = screen.getByText(/fora deste cálculo/)
    expect(lowest().nextElementSibling).toBe(line)
    // Read in its place and nothing more: it announces nothing.
    expect(line.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull()
  })

  it('shows the total the API has, with one bill with an account and one without', async () => {
    server.provisional = false
    server.loose = [water()]
    // Not what the rows add up to: the page adds nothing.
    server.summary = { unassignedOutflows: 700 }
    await open()
    expect(said()).toBe(WITH_ACCOUNT)
    expect(leftOut()).toBe('Sem conta definida, fora deste cálculo: R$ 700,00 a pagar.')
    expect(plain(screen.getByTestId('lead'))).toContain('sem contar as que não têm conta')
  })

  it('says so for an invoice ahead with nothing waiting', async () => {
    nothingElseWaits()
    server.loose = [invoice()]
    server.summary = { unassignedOutflows: 483.23 }
    await open()
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
    expect(said()).toBe(WITH_ACCOUNT)
    expect(leftOut()).toBe('Sem conta definida, fora deste cálculo: R$ 483,23 a pagar.')
  })

  it('names what is to pay and what is to receive', async () => {
    nothingElseWaits()
    server.loose = [water(), income()]
    server.summary = { unassignedOutflows: 570.88, unassignedInflows: 100 }
    await open()
    expect(said()).toBe(WITH_ACCOUNT)
    expect(leftOut()).toBe('Sem conta definida, fora deste cálculo: R$ 570,88 a pagar e R$ 100,00 a receber.')
  })

  it('keeps "Cobre o previsto" when only money to receive has no account', async () => {
    nothingElseWaits()
    server.loose = [income()]
    server.summary = { unassignedInflows: 100 }
    await open()
    expect(said()).toBe(AS_BEFORE)
    expect(leftOut()).toBe('Sem conta definida, fora deste cálculo: R$ 100,00 a receber.')
  })

  it('changes nothing with everything in an account', async () => {
    server.provisional = false
    await open()
    expect(said()).toBe(AS_BEFORE)
    expect(leftOut()).toBeNull()
    expect(plain(lowest())).toBe(`Menor saldo: R$ 1.324,27 em ${dayMonth(AHEAD_DAY)}`)
    expect(lowest().nextElementSibling).toBeNull()
  })

  it('keeps "Falta dinheiro" and still says what was left out', async () => {
    server.provisional = false
    server.loose = [water()]
    server.summary = { unassignedOutflows: 87.65, firstNegativeDate: AHEAD_DAY }
    await open()
    expect(said()).toBe(`${HAVE} Falta dinheiro a partir de ${dayMonth(AHEAD_DAY)}.`)
    expect(leftOut()).toBe('Sem conta definida, fora deste cálculo: R$ 87,65 a pagar.')
  })

  it('does not speak for a second currency', async () => {
    server.provisional = false
    server.usdBill = true
    server.loose = [water({ currency: 'USD' })]
    await open()
    expect(said()).toBe(AS_BEFORE)
    expect(leftOut()).toBeNull()
  })

  it('says it beside a provisional lowest balance', async () => {
    server.loose = [water()]
    server.summary = { unassignedOutflows: 87.65 }
    await open()
    expect(said()).toBe(WITH_ACCOUNT)
    expect(plain(lowest())).toBe(`Menor saldo: R$ 1.324,27 em ${dayMonth(AHEAD_DAY)}, provisório`)
    expect(leftOut()).toBe('Sem conta definida, fora deste cálculo: R$ 87,65 a pagar.')
  })

  describe('from the offline copy, which holds a longer forecast', () => {
    beforeEach(() => {
      vaultState = 'UNLOCKED_OFFLINE'
      nothingElseWaits()
      // The totals of the 90 days, which are not this screen's.
      server.summary = { unassignedOutflows: 999, unassignedInflows: 999 }
    })

    it('gives no amounts for what is inside the thirty days, the last one included', async () => {
      server.loose = [invoice(END)]
      await open()
      expect(said()).toBe(WITH_ACCOUNT)
      expect(leftOut()).toBe('Há contas sem conta definida, fora deste cálculo.')
    })

    it('says nothing of what is only past the thirty days', async () => {
      server.loose = [invoice(BEYOND), income(BEYOND)]
      await open()
      expect(said()).toBe(AS_BEFORE)
      expect(leftOut()).toBeNull()
    })

    it('keeps "Cobre o previsto" when what goes out is only past the thirty days', async () => {
      server.loose = [income(), invoice(BEYOND)]
      await open()
      expect(said()).toBe(AS_BEFORE)
      expect(leftOut()).toBe('Há contas sem conta definida, fora deste cálculo.')
    })

    it('does not speak for a second currency', async () => {
      server.usdBill = true
      server.loose = [water({ currency: 'USD' })]
      await open()
      expect(said()).toBe(AS_BEFORE)
      expect(leftOut()).toBeNull()
    })
  })
})

