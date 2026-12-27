import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider, createQueryClient, reportApiReachability } from '../../offline/connection'
import CreditCardDetailPage from './CreditCardDetailPage'

/**
 * Editing a card again shows nothing of an earlier attempt, over or still out.
 * Synthetic data.
 */

const LOST = 'Não deu para confirmar se foi salvo. Confira antes de tentar de novo.'
const REFUSED = 'Já existe um cartão com este nome.'
const TITLE = 'Editar cartão'

const card = (name: string) => ({
  id: 1, name, issuer: null, brand: 'VISA', lastFourDigits: '4242', currency: 'BRL',
  closingDay: 10, dueDay: 17, defaultPaymentAccountId: null, defaultPaymentAccountName: null,
  archived: false,
  limit: { currency: 'BRL', creditLimit: 5000, usedLimit: 0, availableLimit: 5000, utilizationPercent: 0 },
  currentCycle: { invoiceId: 9, referenceMonth: '2031-03', closingDate: '2031-03-10', dueDate: '2031-03-17' },
  nextDueInvoice: null,
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

interface Write {
  accept: () => Promise<void>
  refuse: () => Promise<void>
  drop: () => Promise<void>
}

const server = { down: false, name: 'Cartão Sintético', writes: [] as Write[] }

async function settle(run: () => void) {
  await act(async () => {
    run()
    await new Promise((done) => setTimeout(done, 0))
  })
}

beforeEach(() => {
  Object.assign(server, { down: false, name: 'Cartão Sintético', writes: [] })
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^\/api/, '').split('?')[0]
      if (server.down) throw new TypeError('Failed to fetch')
      if ((init?.method ?? 'GET') !== 'GET') {
        const body = JSON.parse(String(init?.body)) as { name: string }
        return new Promise<Response>((resolve, reject) => {
          server.writes.push({
            accept: () =>
              settle(() => {
                server.name = body.name
                resolve(json(card(body.name)))
              }),
            refuse: () => settle(() => resolve(json({ detail: REFUSED }, 409))),
            drop: () => settle(() => reject(new TypeError('Failed to fetch'))),
          })
        })
      }
      if (path === '/credit-cards/1') return json(card(server.name))
      if (path === '/credit-cards/1/purchases') {
        return json({ content: [], page: 0, size: 10, totalElements: 0, totalPages: 0 })
      }
      if (path === '/settings') return json({ baseCurrency: 'BRL' })
      return json([])
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

type User = ReturnType<typeof userEvent.setup>

const dialog = () => within(screen.getByRole('dialog', { name: TITLE }))

async function openEdit(user: User) {
  await user.click(await screen.findByRole('button', { name: 'Mais ações' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Editar' }))
}

async function send() {
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={createQueryClient({ queries: { retry: false } })}>
      <ConnectionProvider>
        <MemoryRouter initialEntries={['/credit-cards/1']}>
          <Routes>
            <Route path="/credit-cards/:cardId" element={<CreditCardDetailPage />} />
          </Routes>
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  await openEdit(user)
  await user.clear(dialog().getByLabelText('Nome do cartão'))
  await user.type(dialog().getByLabelText('Nome do cartão'), 'Cartão Novo')
  await user.click(dialog().getByRole('button', { name: 'Salvar alterações' }))
  await waitFor(() => expect(server.writes).toHaveLength(1))
  return user
}

/** Left while Finora does not answer, which answers again afterwards. */
async function leaveUnanswered(user: User) {
  server.down = true
  act(() => reportApiReachability(false))
  await user.click(dialog().getByRole('button', { name: 'Cancelar' }))
  server.down = false
  act(() => reportApiReachability(true))
}

function expectClean(name = 'Cartão Sintético') {
  expect(dialog().queryByRole('alert')).not.toBeInTheDocument()
  expect(dialog().getByLabelText('Nome do cartão')).toHaveValue(name)
  expect(dialog().getByRole('button', { name: 'Salvar alterações' })).toBeEnabled()
  expect(dialog().getByRole('button', { name: 'Fechar' })).toBeEnabled()
  // Nothing goes out again by itself.
  expect(server.writes).toHaveLength(1)
}

describe('editing a card again after leaving its save unanswered', () => {
  it.each([
    ['refused', (write: Write) => write.refuse()],
    ['lost with the connection', (write: Write) => write.drop()],
  ])('opens clean when that save was since %s', async (_how, answer) => {
    const user = await send()
    await leaveUnanswered(user)
    await answer(server.writes[0])

    await openEdit(user)

    expectClean()
  })

  it('opens from the new values when that save was since accepted', async () => {
    const user = await send()
    await leaveUnanswered(user)
    await server.writes[0].accept()
    await screen.findByRole('heading', { level: 1, name: 'Cartão Novo' })

    await openEdit(user)

    expectClean('Cartão Novo')
  })

  // Finora answers again and that request is still out: nothing holds the new form.
  it('opens free while that save is still out, and can be left', async () => {
    const user = await send()
    await leaveUnanswered(user)

    await openEdit(user)

    expectClean()
    await user.click(dialog().getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it.each([
    ['accepted', (write: Write) => write.accept()],
    ['refused', (write: Write) => write.refuse()],
    ['lost', (write: Write) => write.drop()],
  ])('keeps the reopened form as it was when that save is %s afterwards', async (_how, answer) => {
    const user = await send()
    await leaveUnanswered(user)
    await openEdit(user)
    await user.clear(dialog().getByLabelText('Nome do cartão'))
    await user.type(dialog().getByLabelText('Nome do cartão'), 'Outro nome')

    await answer(server.writes[0])

    expectClean('Outro nome')
  })
})

describe('editing a card again after a save that was answered in the form', () => {
  it.each([
    ['refusal', (write: Write) => write.refuse(), REFUSED],
    ['lost answer', (write: Write) => write.drop(), LOST],
  ])('does not keep the %s', async (_how, answer, message) => {
    const user = await send()
    await answer(server.writes[0])
    expect(await dialog().findByRole('alert')).toHaveTextContent(message)
    await user.click(dialog().getByRole('button', { name: 'Cancelar' }))
    await user.click(screen.getByRole('button', { name: 'Descartar' }))

    await openEdit(user)

    expectClean()
  })
})
