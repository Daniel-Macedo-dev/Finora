import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CreditCardDetailPage from './CreditCardDetailPage'
import CreditCardsPage from './CreditCardsPage'
import InvoiceDetailPage from './InvoiceDetailPage'
import type { CardPurchase, CreditCard, InvoiceDetail } from './types'

/**
 * A confirmation may be closed while its request is still on its way. Whatever
 * the server then answers must still reach the page: done means the page shows
 * it (and leaves, for a deleted card), refused means the reason is on screen.
 */

const DETAIL = 'Recusa sintética do servidor.'

function card(id: number, name: string): CreditCard {
  return {
    id,
    name,
    issuer: null,
    brand: 'VISA',
    lastFourDigits: '4242',
    currency: 'BRL',
    closingDay: 10,
    dueDay: 17,
    defaultPaymentAccountId: null,
    defaultPaymentAccountName: null,
    archived: false,
    limit: {
      currency: 'BRL',
      creditLimit: 5000,
      usedLimit: 0,
      availableLimit: 5000,
      utilizationPercent: 0,
    },
    currentCycle: {
      invoiceId: null,
      referenceMonth: '2031-03',
      closingDate: '2031-03-10',
      dueDate: '2031-03-17',
    },
    nextDueInvoice: null,
  }
}

function purchase(id: number, description: string): CardPurchase {
  return {
    id,
    cardId: 1,
    description,
    merchant: null,
    category: { id: 1, name: 'Viagem' },
    purchaseDate: '2031-02-01',
    totalAmount: 300,
    installmentCount: 1,
    status: 'ACTIVE',
    wishlistItemId: null,
    notes: null,
    installments: [],
  }
}

const INVOICE: InvoiceDetail = {
  invoice: {
    id: 9,
    cardId: 1,
    currency: 'BRL',
    referenceMonth: '2031-03',
    closingDate: '2031-03-10',
    dueDate: '2031-03-17',
    status: 'CLOSED',
    purchaseTotal: 300,
    adjustmentsNet: 70,
    invoiceTotal: 370,
    amountPaid: 100,
    outstandingAmount: 270,
    installmentCount: 0,
  },
  installments: [],
  adjustments: [
    { id: 2, kind: 'FEE', description: 'Anuidade', categoryName: null, amount: 40, status: 'ACTIVE', reversedAt: null },
    { id: 3, kind: 'FEE', description: 'Seguro', categoryName: null, amount: 30, status: 'ACTIVE', reversedAt: null },
  ],
  payments: [
    { id: 4, accountId: 1, accountName: 'Conta A', amount: 60, paidOn: '2031-03-11', status: 'COMPLETED', notes: null, reversedAt: null },
    { id: 5, accountId: 1, accountName: 'Conta B', amount: 40, paidOn: '2031-03-12', status: 'COMPLETED', notes: null, reversedAt: null },
  ],
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

/** Every write stays pending until the test says how the server answered. */
function installApi() {
  let cards = [card(1, 'Cartão Viagem')]
  let purchases = [purchase(1, 'Passagem'), purchase(2, 'Hotel')]
  let invoice = INVOICE
  const writes: Array<{ succeed: () => Promise<void>; refuse: () => Promise<void> }> = []
  const server = { writes, listDown: false, paged: false }

  function apply(method: string, path: string): Response {
    if (method === 'DELETE') {
      cards = []
      return new Response(null, { status: 204 })
    }
    if (path.endsWith('/archive')) {
      cards = cards.map((item) => ({ ...item, archived: true }))
    }
    const purchaseId = path.match(/purchases\/(\d+)\/cancel$/)?.[1]
    purchases = purchases.map((item) =>
      String(item.id) === purchaseId ? { ...item, status: 'CANCELLED' } : item,
    )
    const adjustmentId = path.match(/adjustments\/(\d+)\/reverse$/)?.[1]
    const paymentId = path.match(/payments\/(\d+)\/reverse$/)?.[1]
    invoice = {
      ...invoice,
      adjustments: invoice.adjustments.map((item) =>
        String(item.id) === adjustmentId ? { ...item, status: 'REVERSED' } : item,
      ),
      payments: invoice.payments.map((item) =>
        String(item.id) === paymentId ? { ...item, status: 'REVERSED' } : item,
      ),
    }
    return json({})
  }

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0].replace(/^.*\/api/, '')
      const method = init?.method ?? 'GET'
      if (path === '/auth/csrf') return json({})
      if (method !== 'GET') {
        return new Promise<Response>((resolve) => {
          const answer = (response: () => Response) => async () => {
            await act(async () => resolve(response()))
          }
          writes.push({
            succeed: answer(() => apply(method, path)),
            refuse: answer(() => json({ title: 'Conflito', status: 409, detail: DETAIL }, 409)),
          })
        })
      }
      if (path === '/credit-cards') {
        return server.listDown ? json({ status: 500, detail: DETAIL }, 500) : json(cards)
      }
      if (path === '/credit-cards/1') return json(cards[0])
      if (path === '/credit-cards/1/invoices/9') return json(invoice)
      if (path === '/credit-cards/1/purchases') {
        const page = Number(new URL(String(input), 'http://test').searchParams.get('page') ?? 0)
        return json({
          content: page === 0 ? purchases : [purchase(3, 'Seguro viagem')],
          page,
          size: 10,
          totalElements: server.paged ? 11 : 2,
          totalPages: server.paged ? 2 : 1,
        })
      }
      return json([])
    }),
  )
  return server
}

function newClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
}

function renderAt(path: string) {
  const client = newClient()
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/credit-cards" element={<p>Lista de cartões</p>} />
          <Route path="/credit-cards/:cardId" element={<CreditCardDetailPage />} />
          <Route path="/credit-cards/:cardId/invoices/:invoiceId" element={<InvoiceDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

afterEach(() => {
  vi.unstubAllGlobals()
})

type Close = (dialog: HTMLElement) => unknown

const closeWithX: Close = (dialog) =>
  userEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))
/** Escape raises a cancelable `cancel` on a native dialog; jsdom has no such key handling. */
const closeWithEscape: Close = (dialog) =>
  fireEvent(dialog, new Event('cancel', { cancelable: true }))

const CLOSERS: Array<[string, Close]> = [
  ['X', closeWithX],
  ['Escape', closeWithEscape],
]

/** Presses the confirm button and waits until the request is on its way. */
async function send(title: string, confirm: string) {
  const dialog = screen.getByRole('dialog', { name: title })
  await userEvent.click(within(dialog).getByRole('button', { name: confirm }))
  await within(dialog).findByRole('button', { name: 'Aguarde…' })
  return dialog
}

async function close(dialog: HTMLElement, how: Close) {
  await how(dialog)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
}

async function askToDeleteCard() {
  await userEvent.click(await screen.findByRole('button', { name: 'Mais ações' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Excluir cartão' }))
}

describe('excluir o cartão e fechar a confirmação durante o envio', () => {
  it.each(CLOSERS)('%s e depois sucesso: sai da página', async (_name, how) => {
    const server = installApi()
    renderAt('/credit-cards/1')
    await askToDeleteCard()
    await close(await send('Excluir cartão', 'Excluir'), how)

    await server.writes[0].succeed()

    expect(await screen.findByText('Lista de cartões')).toBeInTheDocument()
  })

  it.each(CLOSERS)('%s e depois recusa: o cartão fica, com o motivo', async (_name, how) => {
    const server = installApi()
    renderAt('/credit-cards/1')
    await askToDeleteCard()
    await close(await send('Excluir cartão', 'Excluir'), how)

    await server.writes[0].refuse()

    expect(await screen.findByRole('alert')).toHaveTextContent(DETAIL)
    expect(screen.getByRole('heading', { name: 'Cartão Viagem' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('reabrir durante o envio não perde a resposta', async () => {
    const server = installApi()
    renderAt('/credit-cards/1')
    await askToDeleteCard()
    await close(await send('Excluir cartão', 'Excluir'), closeWithX)
    await askToDeleteCard()

    await server.writes[0].succeed()

    expect(await screen.findByText('Lista de cartões')).toBeInTheDocument()
  })
})

describe('cancelar uma compra e fechar a confirmação durante o envio', () => {
  async function sendCancel(description: string) {
    await userEvent.click(await screen.findByRole('button', { name: `Cancelar ${description}` }))
    return send('Cancelar compra', 'Cancelar compra')
  }

  it('sucesso: o foco vai para o título das compras', async () => {
    const server = installApi()
    renderAt('/credit-cards/1')
    await close(await sendCancel('Passagem'), closeWithX)

    await server.writes[0].succeed()

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Compras' })).toHaveFocus())
  })

  it('recusa: o motivo aparece na página e some ao abrir de novo', async () => {
    const server = installApi()
    renderAt('/credit-cards/1')
    await close(await sendCancel('Passagem'), closeWithEscape)

    await server.writes[0].refuse()

    expect(await screen.findByRole('alert')).toHaveTextContent(DETAIL)
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar Passagem' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog')).not.toHaveTextContent(DETAIL)
  })

  it('recusa: fica na linha da compra e, em outra página, acima da lista', async () => {
    const server = installApi()
    server.paged = true
    renderAt('/credit-cards/1')
    await close(await sendCancel('Passagem'), closeWithX)
    await server.writes[0].refuse()
    const rowOf = () => screen.getByRole('button', { name: 'Cancelar Passagem' }).closest('tr')

    expect(rowOf()).toContainElement(await screen.findByRole('alert'))

    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }))
    await screen.findByText('Seguro viagem')
    const above = screen.getByRole('alert')
    expect(above).toHaveTextContent(`“Passagem”: ${DETAIL}`)
    expect(above.closest('tr')).toBeNull()
    expect(
      above.compareDocumentPosition(screen.getByRole('table', { name: 'Compras do cartão' })),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)

    await userEvent.click(screen.getByRole('button', { name: 'Anterior' }))
    await screen.findByText('Passagem')
    expect(rowOf()).toContainElement(screen.getByRole('alert'))
  })

  it('a recusa de uma não aparece na confirmação de outra', async () => {
    const server = installApi()
    renderAt('/credit-cards/1')
    await close(await sendCancel('Passagem'), closeWithX)
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar Hotel' }))

    await server.writes[0].refuse()

    expect(await screen.findByRole('alert')).toHaveTextContent(DETAIL)
    expect(screen.getByRole('dialog')).not.toHaveTextContent(DETAIL)
    expect(screen.getByRole('dialog')).toHaveTextContent('Cancelar "Hotel"?')
    // Closing the other confirmation keeps the first one's refusal, by name.
    await closeWithX(screen.getByRole('dialog'))
    expect(screen.getByRole('alert')).toHaveTextContent('“Passagem”')
  })

  it('o sucesso de uma não fecha a confirmação de outra', async () => {
    const server = installApi()
    renderAt('/credit-cards/1')
    await close(await sendCancel('Passagem'), closeWithX)
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar Hotel' }))

    await server.writes[0].succeed()

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Cancelar Passagem' })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('dialog')).toHaveTextContent('Cancelar "Hotel"?')
  })
})

describe('arquivar o cartão e fechar a confirmação durante o envio', () => {
  async function askToArchive() {
    await userEvent.click(await screen.findByRole('button', { name: 'Mais ações' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Arquivar' }))
  }

  it('recusa: o motivo aparece na página e some ao abrir de novo', async () => {
    const server = installApi()
    renderAt('/credit-cards/1')
    await askToArchive()
    await close(await send('Arquivar cartão', 'Arquivar'), closeWithEscape)

    await server.writes[0].refuse()

    expect(await screen.findByRole('alert')).toHaveTextContent(DETAIL)
    await askToArchive()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog')).not.toHaveTextContent(DETAIL)
  })
})

/** The two reversals of the invoice page follow the same contract. */
describe.each([
  {
    what: 'um ajuste',
    title: 'Estornar ajuste',
    first: 'Estornar ajuste Anuidade',
    second: 'Estornar ajuste Seguro',
    secondText: 'Seguro',
    refusedName: '“Anuidade”',
  },
  {
    what: 'um pagamento',
    title: 'Estornar pagamento',
    first: 'Estornar pagamento de 11/03/2031',
    second: 'Estornar pagamento de 12/03/2031',
    secondText: 'Conta B',
    refusedName: '11/03/2031',
  },
])('estornar $what e fechar a confirmação durante o envio', ({ title, first, second, secondText, refusedName }) => {
  async function sendFirst(how: Close) {
    await userEvent.click(await screen.findByRole('button', { name: first }))
    await close(await send(title, 'Estornar'), how)
  }

  it('recusa: o motivo aparece na página e some ao abrir de novo', async () => {
    const server = installApi()
    renderAt('/credit-cards/1/invoices/9')
    await sendFirst(closeWithX)

    await server.writes[0].refuse()

    expect(await screen.findByRole('alert')).toHaveTextContent(DETAIL)
    await userEvent.click(screen.getByRole('button', { name: first }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('dialog')).not.toHaveTextContent(DETAIL)
  })

  it('recusa: o motivo aparece na linha do registro', async () => {
    const server = installApi()
    renderAt('/credit-cards/1/invoices/9')
    await sendFirst(closeWithX)

    await server.writes[0].refuse()

    expect(screen.getByRole('button', { name: first }).closest('tr')).toContainElement(
      await screen.findByRole('alert'),
    )
  })

  it('a recusa de um não aparece na confirmação de outro', async () => {
    const server = installApi()
    renderAt('/credit-cards/1/invoices/9')
    await sendFirst(closeWithEscape)
    await userEvent.click(screen.getByRole('button', { name: second }))

    await server.writes[0].refuse()

    expect(await screen.findByRole('alert')).toHaveTextContent(DETAIL)
    expect(screen.getByRole('dialog')).not.toHaveTextContent(DETAIL)
    expect(screen.getByRole('dialog')).toHaveTextContent(secondText)
    // Closing the other confirmation keeps the first one's refusal, by name.
    await closeWithX(screen.getByRole('dialog'))
    expect(screen.getByRole('alert')).toHaveTextContent(refusedName)
  })

  it('o sucesso de um não fecha a confirmação de outro', async () => {
    const server = installApi()
    renderAt('/credit-cards/1/invoices/9')
    await sendFirst(closeWithX)
    await userEvent.click(screen.getByRole('button', { name: second }))

    await server.writes[0].succeed()

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: first })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('dialog', { name: title })).toHaveTextContent(secondText)
  })
})

describe('a chegada à lista depois de excluir um cartão', () => {
  function Probe() {
    const location = useLocation()
    const navigate = useNavigate()
    return (
      <>
        <output aria-label="estado">{JSON.stringify(location.state)}</output>
        <Link to="/outra">Outra página</Link>
        <button type="button" onClick={() => navigate(-1)}>
          Voltar
        </button>
      </>
    )
  }

  it('não repete o foco ao voltar para a lista', async () => {
    installApi()
    render(
      <QueryClientProvider client={newClient()}>
        <MemoryRouter
          initialEntries={[{ pathname: '/credit-cards', state: { focusAfterDelete: true } }]}
        >
          <Routes>
            <Route path="/credit-cards" element={<CreditCardsPage />} />
            <Route path="/outra" element={<p>Outra</p>} />
          </Routes>
          <Probe />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const list = () => screen.getByRole('region', { name: 'Cartões cadastrados' })
    await waitFor(() => expect(list()).toHaveFocus())
    expect(screen.getByRole('status', { name: 'estado' })).toHaveTextContent('null')

    await userEvent.click(screen.getByRole('link', { name: 'Outra página' }))
    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))

    await screen.findByRole('region', { name: 'Cartões cadastrados' })
    expect(list()).not.toHaveFocus()
  })

  it('não move o foco mais tarde quando a lista falhou ao chegar', async () => {
    const server = installApi()
    const client = newClient()
    server.listDown = true
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter
          initialEntries={[{ pathname: '/credit-cards', state: { focusAfterDelete: true } }]}
        >
          <CreditCardsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findByRole('button', { name: 'Tentar novamente' })

    server.listDown = false
    await act(() => client.refetchQueries({ queryKey: ['credit-cards'] }))

    await screen.findByRole('region', { name: 'Cartões cadastrados' })
    expect(document.body).toHaveFocus()
  })
})
