import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ExchangeRatesPage from './ExchangeRatesPage'

const DETAIL = 'Recusa sintética do servidor.'

function rate(id: number, from: string) {
  return { id, from, to: 'BRL', rateDate: '2026-03-10', rate: '5.40000000', source: 'MANUAL', version: 1 }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

/** Every delete stays pending until the test says how the server answered. */
function installApi() {
  let rows = [rate(1, 'USD'), rate(2, 'EUR')]
  const writes: Array<{ succeed: () => Promise<void>; refuse: () => Promise<void> }> = []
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
              rows = rows.filter((row) => path !== `/exchange-rates/${row.id}`)
              return new Response(null, { status: 204 })
            }),
            refuse: answer(() => json({ title: 'Conflito', status: 409, detail: DETAIL }, 409)),
          })
        })
      }
      const page = Number(new URL(String(input), 'http://test').searchParams.get('page') ?? 0)
      return json({
        content: page === 0 ? rows : [rate(3, 'GBP')],
        page,
        size: 20,
        totalElements: paging.on ? 21 : rows.length,
        totalPages: paging.on ? 2 : 1,
      })
    }),
  )
  return writes
}

const paging = { on: false }

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ExchangeRatesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  paging.on = false
  vi.unstubAllGlobals()
})

async function askToDelete(from: string) {
  await userEvent.click(
    await screen.findByRole('button', { name: new RegExp(`^Ações da cotação ${from}`) }),
  )
  await userEvent.click(screen.getByRole('menuitem', { name: 'Excluir' }))
  return screen.getByRole('dialog', { name: 'Excluir cotação' })
}

async function send(from: string) {
  const dialog = await askToDelete(from)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
  await within(dialog).findByRole('button', { name: 'Aguarde…' })
  return dialog
}

const close = (dialog: HTMLElement) =>
  userEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))

describe('excluir uma cotação e fechar a confirmação durante o envio', () => {
  it('sucesso: avisa que a cotação foi excluída', async () => {
    const writes = installApi()
    renderPage()
    await close(await send('USD'))

    await writes[0].succeed()

    expect(await screen.findByText(/^Cotação USD.*excluída\.$/)).toBeInTheDocument()
  })

  it('recusa: o motivo aparece na página com o nome, e fechar outra não o apaga', async () => {
    const writes = installApi()
    renderPage()
    await close(await send('USD'))
    const other = await askToDelete('EUR')
    const confirm = within(other).getByRole('button', { name: 'Excluir' })
    expect(confirm).toBeDisabled()

    await writes[0].refuse()

    expect(await screen.findByRole('alert')).toHaveTextContent(/USD.*BRL de 10\/03\/2026/)
    expect(other).not.toHaveTextContent('USD')
    await waitFor(() => expect(confirm).toBeEnabled())
    await close(other)
    expect(screen.getByRole('alert')).toHaveTextContent('USD')
  })

  it('recusa: fica na linha da cotação e, em outra página, acima da lista', async () => {
    const writes = installApi()
    paging.on = true
    renderPage()
    await close(await send('USD'))
    await writes[0].refuse()
    const rowOf = () =>
      screen.getByRole('button', { name: /^Ações da cotação USD/ }).closest('tr')

    expect(rowOf()).toContainElement(await screen.findByRole('alert'))

    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }))
    await screen.findByRole('button', { name: /^Ações da cotação GBP/ })
    const above = screen.getByRole('alert')
    expect(above).toHaveTextContent(/USD.*BRL de 10\/03\/2026/)
    expect(above.closest('tr')).toBeNull()
    expect(above.compareDocumentPosition(screen.getByRole('table'))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )

    await userEvent.click(screen.getByRole('button', { name: 'Anterior' }))
    await screen.findByRole('button', { name: /^Ações da cotação USD/ })
    expect(rowOf()).toContainElement(screen.getByRole('alert'))
  })
})
