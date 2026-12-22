import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { todayIso } from '../../lib/month'
import TransactionsPage from './TransactionsPage'

const DETAIL = 'Recusa sintética do servidor.'

function transaction(id: number, description: string) {
  return {
    id,
    type: 'EXPENSE',
    amount: 100,
    currency: 'BRL',
    description,
    date: todayIso(),
    category: { id: 1, name: 'Mercado', type: 'EXPENSE' },
    account: null,
    paymentMethod: null,
    legacyCredit: false,
    financiallyActive: true,
    legacyConversionStatus: null,
    generatedCardPurchaseId: null,
    wishlistItemId: null,
    notes: null,
    version: 1,
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

/** Every delete stays pending until the test says how the server answered. */
function installApi() {
  let rows = [transaction(1, 'Padaria'), transaction(2, 'Farmácia')]
  const writes: Array<{ succeed: () => Promise<void>; refuse: () => Promise<void> }> = []
  const server = { writes, listDown: false, paged: false }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0].replace(/^.*\/api/, '')
      if (path === '/auth/csrf') return json({})
      if (init?.method === 'DELETE') {
        return new Promise<Response>((resolve) => {
          const answer = (response: () => Response) => async () => {
            await act(async () => resolve(response()))
          }
          writes.push({
            succeed: answer(() => {
              rows = rows.filter((row) => path !== `/transactions/${row.id}`)
              return new Response(null, { status: 204 })
            }),
            refuse: answer(() => json({ title: 'Conflito', status: 409, detail: DETAIL }, 409)),
          })
        })
      }
      if (path === '/transactions') {
        const page = Number(new URL(String(input), 'http://test').searchParams.get('page') ?? 0)
        return server.listDown
          ? json({ status: 500, detail: DETAIL }, 500)
          : json({
              content: page === 0 ? rows : [transaction(3, 'Posto')],
              page,
              size: 20,
              totalElements: server.paged ? 21 : rows.length,
              totalPages: server.paged ? 2 : 1,
            })
      }
      if (path === '/settings' || path === '/dashboard') return json({})
      return json([])
    }),
  )
  return server
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TransactionsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

afterEach(() => {
  vi.unstubAllGlobals()
})

async function askToDelete(description: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Ações de ${description}` }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Excluir' }))
  return screen.getByRole('dialog', { name: 'Excluir transação' })
}

async function send(description: string) {
  const dialog = await askToDelete(description)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
  await within(dialog).findByRole('button', { name: 'Aguarde…' })
  return dialog
}

const close = (dialog: HTMLElement) =>
  userEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))

describe('excluir uma transação e fechar a confirmação durante o envio', () => {
  it('sucesso: o foco vai para a lista', async () => {
    const server = installApi()
    renderPage()
    await close(await send('Padaria'))

    await server.writes[0].succeed()

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Lista de transações' })).toHaveFocus(),
    )
  })

  it('recusa: o motivo aparece na página com o nome, e fechar outra não o apaga', async () => {
    const server = installApi()
    renderPage()
    await close(await send('Padaria'))
    const other = await askToDelete('Farmácia')
    const confirm = within(other).getByRole('button', { name: 'Excluir' })
    expect(confirm).toBeDisabled()

    await server.writes[0].refuse()

    expect(await screen.findByRole('alert')).toHaveTextContent(`“Padaria”: ${DETAIL}`)
    expect(other).not.toHaveTextContent(DETAIL)
    await waitFor(() => expect(confirm).toBeEnabled())
    await close(other)
    expect(screen.getByRole('alert')).toHaveTextContent(DETAIL)
  })

  it('recusa: fica na linha do registro e, fora da página dele, acima da lista', async () => {
    const server = installApi()
    server.paged = true
    renderPage()
    await close(await send('Padaria'))
    await server.writes[0].refuse()
    const rowOf = () => screen.getByRole('button', { name: 'Ações de Padaria' }).closest('li')

    expect(rowOf()).toContainElement(await screen.findByRole('alert'))

    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }))
    await screen.findByText('Posto')
    const above = screen.getByRole('alert')
    expect(above).toHaveTextContent(`“Padaria”: ${DETAIL}`)
    expect(above.closest('li')).toBeNull()
    expect(
      above.compareDocumentPosition(screen.getByRole('region', { name: 'Transações do mês' })),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)

    await userEvent.click(screen.getByRole('button', { name: 'Anterior' }))
    await screen.findByText('Padaria')
    expect(rowOf()).toContainElement(screen.getByRole('alert'))
  })

  it('a lista falha ao recarregar: uma recarga posterior não move o foco', async () => {
    const server = installApi()
    const client = renderPage()
    await send('Padaria')
    server.listDown = true
    await server.writes[0].succeed()
    await screen.findByRole('button', { name: 'Tentar novamente' })

    server.listDown = false
    await act(() => client.refetchQueries({ queryKey: ['transactions'] }))

    await screen.findByRole('heading', { name: 'Lista de transações' })
    expect(document.body).toHaveFocus()
  })
})
