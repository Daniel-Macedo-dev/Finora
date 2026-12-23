import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CurrencyCode } from '../../lib/money'
import InvoiceDetailPage from './InvoiceDetailPage'
import type { InvoiceDetail } from './types'

/** The payment dialog under repeated presses, and the question before an undo. */

function detail(currency: CurrencyCode, paid: number): InvoiceDetail {
  return {
    invoice: {
      id: 9,
      cardId: 1,
      currency,
      referenceMonth: '2031-03',
      closingDate: '2031-03-10',
      dueDate: '2031-03-17',
      status: 'CLOSED',
      purchaseTotal: paid + 300,
      adjustmentsNet: 0,
      invoiceTotal: paid + 300,
      amountPaid: paid,
      outstandingAmount: 300,
      installmentCount: 0,
    },
    installments: [],
    adjustments: [],
    payments: [
      { id: 4, accountId: 1, accountName: 'Conta A', amount: paid, paidOn: '2031-03-11', status: 'COMPLETED', notes: null, reversedAt: null },
    ],
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status })
}

/** Reads answer at once; every write waits for the test. */
function installApi(currency: CurrencyCode = 'BRL', paid = 60) {
  const writes: Array<{ path: string; succeed: () => void; refuse: () => void; lose: () => void }> = []
  const account = { id: 1, name: 'Conta A', currency, currentBalance: 1000, archived: false }
  vi.stubGlobal('fetch', (input: unknown, init?: RequestInit) => {
    const path = String(input).replace(/^.*\/api/, '')
    if (init?.method) {
      return new Promise<Response>((resolve, reject) => {
        writes.push({
          path,
          succeed: () => resolve(json({ id: 8, invoiceOutstandingAmount: 0 })),
          refuse: () => resolve(json({ detail: 'Recusa sintética do servidor.' }, 422)),
          lose: () => reject(new TypeError('sem resposta')),
        })
      })
    }
    if (path === '/accounts') return Promise.resolve(json([account]))
    if (path === '/categories') return Promise.resolve(json([]))
    if (path === '/credit-cards/1/invoices/9') return Promise.resolve(json(detail(currency, paid)))
    if (path === '/credit-cards/1') {
      return Promise.resolve(json({ id: 1, name: 'Cartão Viagem', currency, defaultPaymentAccountId: 1 }))
    }
    return Promise.resolve(json({}))
  })
  return writes
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/credit-cards/1/invoices/9']}>
        <Routes>
          <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function arrive() {
  for (let turn = 0; turn < 3; turn += 1) {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
  }
}

async function openPayment() {
  await userEvent.click(await screen.findByRole('button', { name: 'Pagar fatura' }))
  const dialog = screen.getByRole('dialog', { name: /Pagar fatura/ })
  await waitFor(() => expect(within(dialog).getByLabelText('Conta')).toHaveValue('1'))
  const form = dialog.querySelector('form')!
  return { dialog, form }
}

/** Two submits in one tick: no render comes between them. */
function submitTwice(form: HTMLFormElement) {
  act(() => {
    fireEvent.submit(form)
    fireEvent.submit(form)
  })
}

afterEach(() => vi.unstubAllGlobals())

describe('the invoice payment dialog', () => {
  it('records one payment and stays pending through a repeated press', async () => {
    const writes = installApi()
    renderPage()
    const { dialog, form } = await openPayment()

    submitTwice(form)
    await arrive()
    // And once more, after the screen has caught up.
    fireEvent.submit(form)
    await arrive()

    expect(writes.map((write) => write.path)).toEqual(['/credit-cards/1/invoices/9/payments'])
    expect(within(dialog).getByRole('button', { name: 'Salvando…' })).toBeDisabled()
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()

    writes[0].succeed()
    await arrive()

    expect(screen.queryByRole('dialog', { name: /Pagar fatura/ })).not.toBeInTheDocument()
  })

  it('sends again after a refusal and after a lost connection', async () => {
    const writes = installApi()
    renderPage()
    const { dialog, form } = await openPayment()

    submitTwice(form)
    await arrive()
    writes[0].refuse()
    await arrive()
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Recusa sintética do servidor.')

    await userEvent.click(within(dialog).getByRole('button', { name: 'Valor parcial' }))
    await userEvent.type(within(dialog).getByLabelText(/^Valor parcial \(/), '100')
    submitTwice(form)
    await arrive()
    expect(writes).toHaveLength(2)

    writes[1].lose()
    await arrive()
    expect(within(dialog).getByRole('alert')).toBeInTheDocument()

    submitTwice(form)
    await arrive()
    expect(writes).toHaveLength(3)
  })
})

describe('the question before undoing a payment', () => {
  async function ask(currency: CurrencyCode, paid: number) {
    const writes = installApi(currency, paid)
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: 'Estornar pagamento de 11/03/2031' }))
    return { writes, dialog: screen.getByRole('dialog', { name: 'Estornar pagamento' }) }
  }

  it.each([
    ['BRL', 60, 'R$ 60,00'],
    ['USD', 1234.5, 'US$ 1.234,50'],
    ['JPY', 6000, 'JP¥ 6.000'],
  ] as const)('says the amount in %s, the date and the account', async (currency, paid, shown) => {
    const { dialog } = await ask(currency, paid)

    expect(dialog).toHaveTextContent(
      `Estornar o pagamento de ${shown}, feito em 11/03/2031? O valor volta para a conta Conta A, a fatura volta a ficar em aberto e o registro permanece no histórico.`,
    )
  })

  it('undoes once for two presses in the same tick', async () => {
    const { writes, dialog } = await ask('BRL', 60)
    const confirm = within(dialog).getByRole('button', { name: 'Estornar' })

    act(() => {
      fireEvent.click(confirm)
      fireEvent.click(confirm)
    })
    await arrive()

    expect(writes.map((write) => write.path)).toEqual(['/credit-cards/1/invoices/9/payments/4/reverse'])
  })
})
