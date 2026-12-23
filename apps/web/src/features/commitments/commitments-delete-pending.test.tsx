import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CommitmentsPage from './CommitmentsPage'
import type { Commitment } from './types'
import { ConnectionProvider } from '../../offline/connection'

/**
 * The delete confirmation may be closed while the request is still on its way.
 * The page must still say what happened.
 */

const DETAIL = 'Recusa sintética do servidor.'

function commitment(id: number, description: string): Commitment {
  return {
    id,
    description,
    amount: 100,
    currency: 'BRL',
    category: { id: 1, name: 'Assinaturas', type: 'EXPENSE' },
    cadence: 'MONTHLY',
    dueDay: 5,
    startDate: '2026-01-05',
    endDate: null,
    active: true,
    paymentMethod: null,
    nextDueDate: null,
    executionMode: 'MANUAL',
    targetKind: 'PROJECTION_ONLY',
    accountId: null,
    accountName: null,
    creditCardId: null,
    creditCardName: null,
    installmentCount: 1,
    legacyProjectionOnly: false,
    failedOccurrences: 0,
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
  let rows = [commitment(1, 'Academia'), commitment(2, 'Internet')]
  const writes: Array<{ succeed: () => Promise<void>; refuse: () => Promise<void> }> = []
  const server = { writes, listDown: false }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0].replace(/^.*\/api/, '')
      const method = init?.method ?? 'GET'
      if (path === '/auth/csrf') return json({})
      if (method === 'DELETE') {
        return new Promise<Response>((resolve) => {
          const answer = (response: () => Response) => async () => {
            await act(async () => resolve(response()))
          }
          writes.push({
            succeed: answer(() => {
              rows = rows.filter((row) => path !== `/commitments/${row.id}`)
              return new Response(null, { status: 204 })
            }),
            refuse: answer(() => json({ title: 'Conflito', status: 409, detail: DETAIL }, 409)),
          })
        })
      }
      if (path === '/commitments/upcoming') {
        return json({ from: '2026-03-01', to: '2026-06-01', totals: { byCurrency: {} }, items: [] })
      }
      if (path === '/commitments') {
        return server.listDown ? json({ status: 500, detail: DETAIL }, 500) : json(rows)
      }
      if (path.endsWith('/occurrences')) return json({ from: '', to: '', occurrences: [] })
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
      <ConnectionProvider>
        <MemoryRouter>
          <CommitmentsPage />
        </MemoryRouter>
      </ConnectionProvider>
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

async function askToDelete(description: string) {
  await userEvent.click(
    await screen.findByRole('button', { name: `Ocorrências de ${description}` }),
  )
  await userEvent.click(screen.getByRole('button', { name: `Mais ações de ${description}` }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Excluir' }))
  return screen.getByRole('dialog', { name: 'Excluir recorrente' })
}

async function send(description: string) {
  const dialog = await askToDelete(description)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
  await within(dialog).findByRole('button', { name: 'Aguarde…' })
  return dialog
}

async function sendAndClose(description: string, how: Close) {
  await how(await send(description))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
}

const list = () => screen.getByRole('region', { name: 'Recorrentes cadastrados' })

describe('excluir um recorrente e fechar a confirmação durante o envio', () => {
  it('sucesso: o foco vai para a lista', async () => {
    const server = installApi()
    renderPage()
    await sendAndClose('Academia', closeWithX)

    await server.writes[0].succeed()

    await waitFor(() => expect(screen.queryByText('Academia')).not.toBeInTheDocument())
    await waitFor(() => expect(list()).toHaveFocus())
  })

  it('recusa: o motivo aparece no recorrente e some ao abrir de novo', async () => {
    const server = installApi()
    renderPage()
    await sendAndClose('Academia', closeWithEscape)

    await server.writes[0].refuse()

    const panel = screen.getByRole('region', { name: 'Ocorrências de Academia' })
    expect(await within(panel).findByRole('alert')).toHaveTextContent(DETAIL)
    const dialog = await askToDelete('Academia')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(dialog).not.toHaveTextContent(DETAIL)
  })

  it('a recusa de um não aparece na confirmação de outro', async () => {
    const server = installApi()
    renderPage()
    await sendAndClose('Academia', closeWithX)
    const dialog = await askToDelete('Internet')

    await server.writes[0].refuse()

    expect(await screen.findByRole('alert')).toHaveTextContent(DETAIL)
    expect(dialog).not.toHaveTextContent(DETAIL)
    // Closing the other confirmation keeps the first one's refusal, by name.
    await closeWithX(dialog)
    expect(screen.getByRole('alert')).toHaveTextContent('“Academia”')
  })

  it('o sucesso de um não fecha a confirmação de outro', async () => {
    const server = installApi()
    renderPage()
    await sendAndClose('Academia', closeWithX)
    await askToDelete('Internet')

    await server.writes[0].succeed()

    await waitFor(() => expect(screen.queryByText('Academia')).not.toBeInTheDocument())
    expect(screen.getByRole('dialog', { name: 'Excluir recorrente' })).toHaveTextContent('Internet')
  })
})

describe('a lista falha ao recarregar depois de excluir', () => {
  it('uma recarga posterior não move o foco', async () => {
    const server = installApi()
    const client = renderPage()
    await send('Academia')
    server.listDown = true
    await server.writes[0].succeed()
    await screen.findByRole('button', { name: 'Tentar novamente' })

    server.listDown = false
    await act(() => client.refetchQueries({ queryKey: ['commitments'] }))

    await screen.findByRole('region', { name: 'Recorrentes cadastrados' })
    expect(document.body).toHaveFocus()
  })
})
