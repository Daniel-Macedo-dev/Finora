import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorState } from '../../components/states'
import { api, ApiError, NetworkError } from '../../lib/api'
import { keepFreshAfterChange } from '../../lib/freshAfterChange'
import { todayIso } from '../../lib/month'
import { ConnectionProvider, createQueryClient, reportApiReachability } from '../../offline/connection'
import { setOfflineUnlocked } from '../../offline/session'
import CommitmentsPage from '../commitments/CommitmentsPage'
import CreditCardDetailPage from '../credit-cards/CreditCardDetailPage'
import InvoiceDetailPage from '../credit-cards/InvoiceDetailPage'
import CategoryRuleManager from '../statement-imports/CategoryRuleManager'
import TransactionsPage from '../transactions/TransactionsPage'

/**
 * A save reaches Finora and is recorded, and its answer is lost because the API
 * stops right after. The screen says it cannot tell, keeps what was typed, sends
 * nothing again and reads the lists once the API is back. Windows app, synthetic data.
 */

const LOST = 'Não deu para confirmar se foi salvo. Confira antes de tentar de novo.'
const NOT_SENT = 'O Finora não respondeu: nada foi salvo.'
const UNANSWERED = 'O Finora não respondeu. Tente de novo em alguns segundos.'
const FAILURE_CLAIMS = /nada foi salvo|Não foi possível|desfeit[oa]\.|Tente de novo em alguns/

const TODAY = todayIso()
const CATEGORY = { id: 1, name: 'Alimentação', type: 'EXPENSE', active: true, isDefault: false }
const ACCOUNT = { id: 1, name: 'Conta', currency: 'BRL', currentBalance: 1000, archived: false }
const INVOICE = {
  id: 9, cardId: 1, currency: 'BRL', referenceMonth: '2031-03', closingDate: '2031-03-10',
  dueDate: '2031-03-17', status: 'CLOSED', purchaseTotal: 300, adjustmentsNet: 0, invoiceTotal: 300,
  amountPaid: 0, outstandingAmount: 300, installmentCount: 1,
}
const CARD = {
  id: 1, name: 'Cartão Sintético', issuer: null, brand: 'VISA', lastFourDigits: '4242', currency: 'BRL',
  closingDay: 10, dueDay: 17, defaultPaymentAccountId: 1, defaultPaymentAccountName: 'Conta',
  archived: false,
  limit: { currency: 'BRL', creditLimit: 5000, usedLimit: 0, availableLimit: 5000, utilizationPercent: 0 },
  currentCycle: { invoiceId: 9, referenceMonth: '2031-03', closingDate: '2031-03-10', dueDate: '2031-03-17' },
  nextDueInvoice: null,
}
const COMMITMENT = {
  id: 5, description: 'Academia', amount: 100, currency: 'BRL',
  category: { id: 1, name: 'Alimentação', type: 'EXPENSE' }, cadence: 'MONTHLY', dueDay: 5,
  startDate: '2026-01-05', endDate: null, active: true, paymentMethod: null, nextDueDate: null,
  executionMode: 'MANUAL', targetKind: 'ACCOUNT', accountId: 1, accountName: 'Conta',
  creditCardId: null, creditCardName: null, installmentCount: 1, legacyProjectionOnly: false,
  failedOccurrences: 0,
}

function transaction(id: number, description: string) {
  return {
    id, type: 'EXPENSE', amount: 40, currency: 'BRL', description, date: TODAY,
    category: { id: 1, name: 'Alimentação', type: 'EXPENSE' }, account: null, paymentMethod: null,
    legacyCredit: false, financiallyActive: true, legacyConversionStatus: null,
    generatedCardPurchaseId: null, wishlistItemId: null, notes: null, version: 1,
  }
}

/** What a write meets: recorded and then silence, a refusal, or a normal answer. */
type Writes = 'recorded-then-lost' | 'held' | 422 | 500 | 'ok'

const server = {
  down: false,
  writes: 'recorded-then-lost' as Writes,
  /** Every write that reached the API, as "METHOD /path". */
  sent: [] as string[],
  transactions: [] as ReturnType<typeof transaction>[],
  release: null as null | (() => void),
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function read(path: string): unknown {
  if (path === '/auth/csrf') return {}
  if (path === '/categories') return [CATEGORY]
  if (path === '/settings') return { baseCurrency: 'BRL' }
  if (path === '/accounts') return [ACCOUNT]
  if (path === '/transactions') {
    return {
      content: server.transactions, page: 0, size: 20,
      totalElements: server.transactions.length, totalPages: 1,
    }
  }
  if (path === '/credit-cards/1') return CARD
  if (path === '/credit-cards/1/invoices/9') {
    return { invoice: INVOICE, installments: [], adjustments: [], payments: [] }
  }
  if (path === '/credit-cards/1/purchases') {
    return { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 }
  }
  if (path === '/commitments') return [COMMITMENT]
  if (path === '/commitments/upcoming') {
    return { from: TODAY, to: TODAY, totals: { byCurrency: {} }, items: [] }
  }
  if (path === '/commitments/5/occurrences') {
    return {
      from: TODAY, to: TODAY,
      occurrences: [{
        scheduledDate: TODAY, effectiveDate: TODAY, status: 'SCHEDULED', transactionId: null,
        cardPurchaseId: null, purchaseCardId: null, linked: false, confirmationDue: false,
        afterEnd: false, failureMessage: null,
      }],
    }
  }
  return []
}

const browserAgent = navigator.userAgent

beforeEach(() => {
  Object.defineProperty(navigator, 'userAgent', {
    value: 'Mozilla/5.0 Chrome/140.0 Electron/38.0.0 Safari/537.36',
    configurable: true,
  })
  Object.assign(server, {
    down: false, writes: 'recorded-then-lost', sent: [], release: null,
    transactions: [transaction(1, 'Aluguel')],
  })
  setOfflineUnlocked(false)
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^\/api/, '').split('?')[0]
      const method = init?.method ?? 'GET'
      if (server.down) throw new TypeError('Failed to fetch')
      if (method === 'GET') return json(read(path))
      server.sent.push(`${method} ${path}`)
      if (server.writes === 'held') await new Promise<void>((done) => (server.release = done))
      if (typeof server.writes === 'number') return json({ detail: 'Valor recusado.' }, server.writes)
      if (path === '/transactions') {
        const body = JSON.parse(String(init?.body)) as { description: string }
        server.transactions = [...server.transactions, transaction(2, body.description)]
      }
      if (server.writes === 'ok') return json({ id: 2 })
      server.down = true
      throw new TypeError('Failed to fetch')
    }),
  )
})

/**
 * A lost save is remembered until a save of its method and route is answered,
 * so answer each one: no test may start with what another one lost.
 */
async function forgetLostSaves() {
  server.down = false
  server.writes = 'ok'
  setOfflineUnlocked(false)
  for (const write of [...server.sent]) {
    const [method, path] = write.split(' ')
    if (method === 'DELETE') await api.delete(path)
    else if (method === 'PUT') await api.put(path, {})
    else await api.post(path, {})
  }
}

afterEach(async () => {
  await forgetLostSaves()
  Object.defineProperty(navigator, 'userAgent', { value: browserAgent, configurable: true })
  document.cookie = 'XSRF-TOKEN=; expires=Thu, 01 Jan 1970 00:00:00 GMT'
  setOfflineUnlocked(false)
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

/** As the application builds it: answers stay fresh for half a minute. */
function open(page: ReactNode, at = '/', pattern = '*') {
  const client = createQueryClient({ queries: { retry: false, staleTime: 30_000 } })
  keepFreshAfterChange(client)
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <MemoryRouter initialEntries={[at]}>
          <Routes>
            <Route path={pattern} element={page} />
          </Routes>
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  return userEvent.setup()
}

const openTransactions = () => open(<TransactionsPage />)
const dialogNamed = (name: string | RegExp) => within(screen.getByRole('dialog', { name }))
type User = ReturnType<typeof userEvent.setup>

async function fillTransaction(user: User) {
  await screen.findByText('Aluguel')
  await user.click(screen.getByRole('button', { name: 'Nova transação' }))
  const form = dialogNamed('Nova transação')
  await user.type(form.getByLabelText('Valor (BRL)'), '12,50')
  await user.type(form.getByLabelText('Descrição'), 'Café')
  await form.findByRole('option', { name: 'Alimentação' })
  await user.selectOptions(form.getByLabelText('Categoria'), 'Alimentação')
  return form
}

const submitTransaction = (user: User) =>
  user.click(dialogNamed('Nova transação').getByRole('button', { name: 'Adicionar transação' }))

async function expectAlert(form: ReturnType<typeof within>, text: string) {
  await waitFor(() => expect(form.getByRole('alert').textContent).toBe(text))
}

describe('S1: a sent save whose answer is lost', () => {
  it('on a transaction: cannot tell, keeps the fields and sends once', async () => {
    const user = openTransactions()
    const form = await fillTransaction(user)
    await submitTransaction(user)

    await expectAlert(form, LOST)
    expect(form.getByLabelText('Valor (BRL)')).toHaveValue('12,50')
    expect(form.getByLabelText('Descrição')).toHaveValue('Café')
    expect(form.getByRole('button', { name: 'Adicionar transação' })).toBeEnabled()
    expect(server.sent).toEqual(['POST /transactions'])
  })

  it('on a card purchase', async () => {
    const user = open(<CreditCardDetailPage />, '/credit-cards/1', '/credit-cards/:cardId')
    await user.click((await screen.findAllByRole('button', { name: 'Nova compra' }))[0])
    const form = dialogNamed('Nova compra no cartão')
    await user.type(form.getByLabelText('Descrição'), 'Notebook')
    await user.type(form.getByLabelText('Valor total (BRL)'), '120')
    await form.findByRole('option', { name: 'Alimentação' })
    await user.selectOptions(form.getByLabelText('Categoria'), 'Alimentação')
    await user.click(form.getByRole('button', { name: 'Registrar compra' }))

    await expectAlert(form, LOST)
    expect(form.getByLabelText('Descrição')).toHaveValue('Notebook')
    expect(form.getByLabelText('Valor total (BRL)')).toHaveValue('120')
    expect(server.sent).toEqual(['POST /credit-cards/1/purchases'])
  })

  const openInvoice = () =>
    open(<InvoiceDetailPage />, '/credit-cards/1/invoices/9', '/credit-cards/:cardId/invoices/:invoiceId')

  it('on an invoice payment', async () => {
    const user = openInvoice()
    await user.click(await screen.findByRole('button', { name: 'Pagar fatura' }))
    const form = dialogNamed(/^Pagar fatura de/)
    await form.findByRole('option', { name: /^Conta/ })
    await user.type(form.getByLabelText('Observações (opcional)'), 'parcela de março')
    await user.click(form.getByRole('button', { name: 'Confirmar pagamento' }))

    await expectAlert(form, LOST)
    expect(form.getByLabelText('Observações (opcional)')).toHaveValue('parcela de março')
    expect(server.sent).toEqual(['POST /credit-cards/1/invoices/9/payments'])
  })

  it('on an invoice adjustment', async () => {
    const user = openInvoice()
    await user.click(await screen.findByRole('button', { name: 'Novo ajuste' }))
    const form = dialogNamed('Novo ajuste')
    await user.type(form.getByLabelText('Descrição'), 'Anuidade')
    await user.type(form.getByLabelText('Valor (BRL)'), '40')
    await form.findByRole('option', { name: 'Alimentação' })
    await user.selectOptions(form.getByLabelText('Categoria'), 'Alimentação')
    await user.click(form.getByRole('button', { name: 'Registrar ajuste' }))

    await expectAlert(form, LOST)
    expect(form.getByLabelText('Descrição')).toHaveValue('Anuidade')
    expect(form.getByLabelText('Valor (BRL)')).toHaveValue('40')
    expect(server.sent).toEqual(['POST /credit-cards/1/invoices/9/adjustments'])
  })

  it('on a bill posted from Recorrentes', async () => {
    const user = open(<CommitmentsPage />)
    await user.click(await screen.findByRole('button', { name: 'Ocorrências de Academia' }))
    await user.click(await screen.findByRole('button', { name: 'Executar' }))
    await user.click(dialogNamed(/Executar ocorrência/).getByRole('button', { name: 'Executar' }))

    await expectAlert(within(screen.getByRole('region', { name: 'Ocorrências de Academia' })), LOST)
    expect(server.sent).toEqual([`POST /commitments/5/occurrences/${TODAY}/materialize`])
  })
})

describe('S2: a save that never left', () => {
  it.each([
    ['the connection is already known to be out', () => act(() => reportApiReachability(false))],
    ['the CSRF request fails', () => {
      document.cookie = 'XSRF-TOKEN=; expires=Thu, 01 Jan 1970 00:00:00 GMT'
    }],
  ])('says nothing was saved and sends none when %s', async (_case, before) => {
    const user = openTransactions()
    const form = await fillTransaction(user)
    server.down = true
    if (_case.startsWith('the connection')) {
      // The app learns it is out from a request that got no answer.
      const { api } = await import('../../lib/api')
      await act(() => api.get('/notifications').then(() => undefined, () => undefined))
    }
    before()
    await submitTransaction(user)

    await expectAlert(form, NOT_SENT)
    expect(form.getByLabelText('Descrição')).toHaveValue('Café')
    expect(server.sent).toEqual([])
  })
})

describe('S3: the API answers with an error', () => {
  it.each([422, 500] as const)('shows its own message (%i)', async (status) => {
    server.writes = status
    const user = openTransactions()
    const form = await fillTransaction(user)
    await submitTransaction(user)

    await expectAlert(form, 'Valor recusado.')
  })
})

describe('S5: a read that fails', () => {
  it('says it once, with one button and no repeated hint', () => {
    render(<ErrorState error={new NetworkError()} onRetry={() => undefined} />)

    const alert = screen.getByRole('alert')
    expect(within(alert).getByText(UNANSWERED)).toBeInTheDocument()
    expect(alert).not.toHaveTextContent('Tente novamente.')
    expect(within(alert).getAllByRole('button', { name: 'Tentar novamente' })).toHaveLength(1)
  })

  it('keeps the hint a screen gives, and the default one for other failures', () => {
    render(
      <>
        <ErrorState error={new NetworkError()} hint="Seus dados continuam guardados." />
        <ErrorState error={new ApiError(500, 'Erro', 'Erro interno.')} />
      </>,
    )

    expect(screen.getByText('Seus dados continuam guardados.')).toBeInTheDocument()
    expect(screen.getByText('Tente novamente.')).toBeInTheDocument()
  })
})

describe('S6: the API comes back', () => {
  it('reads the list again and shows what was recorded', async () => {
    const user = openTransactions()
    const form = await fillTransaction(user)
    await submitTransaction(user)
    await expectAlert(form, LOST)
    expect(screen.queryByTitle('Café')).not.toBeInTheDocument()

    server.down = false
    act(() => void window.dispatchEvent(new Event('online')))

    expect(await screen.findByTitle('Café')).toBeInTheDocument()
    expect(form.getByLabelText('Descrição')).toHaveValue('Café')
    expect(server.sent).toEqual(['POST /transactions'])
  })
})

async function openAction(user: User, action: string) {
  await user.click(await screen.findByRole('button', { name: 'Ações de Aluguel' }))
  await user.click(await screen.findByRole('menuitem', { name: action }))
}

describe('S8: saving again while the API is still out', () => {
  async function pressAgain(user: User, button: HTMLElement) {
    const before = vi.mocked(fetch).mock.calls.length
    await user.click(button)
    await act(() => new Promise<void>((done) => setTimeout(done, 50)))
    // The press reached the client, which asked for the API before giving up.
    expect(vi.mocked(fetch).mock.calls.slice(before).map(([input]) => String(input))).toContain('/api/auth/csrf')
  }

  /** The API answers again, and the screen shows it has read from it. */
  async function comeBack() {
    server.down = false
    server.transactions = [...server.transactions, transaction(3, 'Chegou depois')]
    act(() => void window.dispatchEvent(new Event('online')))
    expect(await screen.findByTitle('Chegou depois')).toBeInTheDocument()
  }

  /** The API stops again, and a read tells the app. */
  async function goOut() {
    server.down = true
    await act(() => api.get('/notifications').then(() => undefined, () => undefined))
  }

  /**
   * Press while still out, then again after the API came back and left: the
   * first save may be recorded both times, and it was sent only once.
   */
  async function expectStillLost(
    user: User,
    form: ReturnType<typeof within>,
    button: string,
    sent: string,
  ) {
    await expectAlert(form, LOST)

    await pressAgain(user, form.getByRole('button', { name: button }))
    await expectAlert(form, LOST)
    expect(server.sent).toEqual([sent])

    await comeBack()
    await expectAlert(form, LOST)

    await goOut()
    await pressAgain(user, form.getByRole('button', { name: button }))
    await expectAlert(form, LOST)
    expect(server.sent).toEqual([sent])
  }

  it('keeps saying it cannot tell about a new transaction', async () => {
    const user = openTransactions()
    const form = await fillTransaction(user)
    await submitTransaction(user)

    await expectStillLost(user, form, 'Adicionar transação', 'POST /transactions')
  })

  it('does the same for a delete', async () => {
    const user = openTransactions()
    await openAction(user, 'Excluir')
    const dialog = dialogNamed('Excluir transação')
    await user.click(dialog.getByRole('button', { name: 'Excluir' }))

    await expectStillLost(user, dialog, 'Excluir', 'DELETE /transactions/1')
  })

  it('does the same for an edit', async () => {
    const user = openTransactions()
    await openAction(user, 'Editar')
    const form = dialogNamed('Editar transação')
    await form.findByRole('option', { name: 'Alimentação' })
    await user.click(form.getByRole('button', { name: 'Salvar alterações' }))

    await expectStillLost(user, form, 'Salvar alterações', 'PUT /transactions/1')
  })
})

describe('S7: a lost answer to an edit or a delete', () => {
  it('says it cannot tell after an edit', async () => {
    const user = openTransactions()
    await openAction(user, 'Editar')
    const form = dialogNamed('Editar transação')
    await form.findByRole('option', { name: 'Alimentação' })
    await user.click(form.getByRole('button', { name: 'Salvar alterações' }))

    await expectAlert(form, LOST)
    expect(document.body).not.toHaveTextContent(FAILURE_CLAIMS)
    expect(server.sent).toEqual(['PUT /transactions/1'])
  })

  it('says it cannot tell after a delete', async () => {
    const user = openTransactions()
    await openAction(user, 'Excluir')
    const dialog = dialogNamed('Excluir transação')
    await user.click(dialog.getByRole('button', { name: 'Excluir' }))

    await expectAlert(dialog, LOST)
    expect(server.sent).toEqual(['DELETE /transactions/1'])
  })

  /** Sends the delete, closes the dialog and only then lets the answer get lost. */
  async function loseAfterClosing(user: User, confirm: () => Promise<void>) {
    server.writes = 'held'
    await confirm()
    await user.click(screen.getByRole('button', { name: 'Fechar' }))
    await waitFor(() => expect(server.release).not.toBeNull())
    server.writes = 'recorded-then-lost'
    act(() => server.release!())
  }

  it('names the record and claims no failure once the dialog was closed', async () => {
    const user = openTransactions()
    await openAction(user, 'Excluir')
    await loseAfterClosing(user, () =>
      user.click(dialogNamed('Excluir transação').getByRole('button', { name: 'Excluir' })))

    expect(await screen.findByRole('alert')).toHaveTextContent(`“Aluguel”: ${LOST}`)
    expect(document.body).not.toHaveTextContent(FAILURE_CLAIMS)
  })

  it('does the same for a recurring bill', async () => {
    const user = open(<CommitmentsPage />)
    await user.click(await screen.findByRole('button', { name: 'Ocorrências de Academia' }))
    await user.click(screen.getByRole('button', { name: 'Mais ações de Academia' }))
    await user.click(screen.getByRole('menuitem', { name: 'Excluir' }))
    await loseAfterClosing(user, () =>
      user.click(dialogNamed('Excluir recorrente').getByRole('button', { name: 'Excluir' })))

    expect(await screen.findByRole('alert')).toHaveTextContent(`“Academia”: ${LOST}`)
    expect(document.body).not.toHaveTextContent(FAILURE_CLAIMS)
  })

  it('does the same when archiving a card', async () => {
    const user = open(<CreditCardDetailPage />, '/credit-cards/1', '/credit-cards/:cardId')
    await user.click(await screen.findByRole('button', { name: /Mais ações/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Arquivar' }))
    await loseAfterClosing(user, () =>
      user.click(dialogNamed('Arquivar cartão').getByRole('button', { name: 'Arquivar' })))

    expect(await screen.findByRole('alert')).toHaveTextContent(`“Cartão Sintético”: ${LOST}`)
    expect(document.body).not.toHaveTextContent(FAILURE_CLAIMS)
  })

  it('does the same for a category rule', async () => {
    const rule = {
      id: 3, transactionType: 'EXPENSE', accountId: null, matchField: 'DESCRIPTION', operation: 'CONTAINS',
      pattern: 'padaria', categoryId: 1, categoryName: 'Alimentação', accountName: null, priority: 100,
      active: true, usageCount: 0, matchCount: 0,
    }
    const original = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).endsWith('/category-mapping-rules') && !init?.method) return json([rule])
      return original(input, init)
    })
    const user = open(<CategoryRuleManager onClose={() => undefined} />)
    await user.click(await screen.findByRole('checkbox', { name: 'Regra “padaria” ativa' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(`Regra “padaria”: ${LOST}`)
    expect(document.body).not.toHaveTextContent(/não foi desativada/)
  })
})
