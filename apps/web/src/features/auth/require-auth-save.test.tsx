import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider, createQueryClient, reportApiReachability } from '../../offline/connection'
import InvoiceDetailPage from '../credit-cards/InvoiceDetailPage'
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

const server = { me: 'signed-in' as Me, refuse: null as null | (() => void) }

beforeEach(() => {
  Object.assign(server, { me: 'signed-in', refuse: null })
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^\/api/, '').split('?')[0]
      if ((init?.method ?? 'GET') !== 'GET') {
        return new Promise<Response>((resolve) => {
          server.refuse = () => resolve(json({ detail: 'Saldo insuficiente.' }, 422))
        })
      }
      if (path === '/auth/me') {
        if (server.me === 'network') throw new TypeError('Failed to fetch')
        if (server.me === 'server-error') return json({ detail: 'Falhou.' }, 500)
        return server.me === 'signed-out' ? json({}, 401) : json(signedIn)
      }
      if (path === '/accounts') return json([account])
      if (path === '/categories') return json([])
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

      await act(async () => server.refuse!())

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
