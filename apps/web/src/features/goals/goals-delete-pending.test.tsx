import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import GoalsPage from './GoalsPage'
import type { Goal } from './types'

/**
 * The delete confirmation may be closed while the request is still on its way.
 * The page must still say what happened.
 */

const DETAIL = 'Recusa sintética do servidor.'

function goal(id: number, name: string): Goal {
  return {
    id,
    name,
    currency: 'BRL',
    targetAmount: 5000,
    currentAmount: 1250,
    remainingAmount: 3750,
    percentAchieved: 25,
    targetDate: null,
    status: 'IN_PROGRESS',
    suggestedMonthlyContribution: null,
    version: 0,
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
  let goals = [goal(1, 'Viagem'), goal(2, 'Reserva')]
  const writes: Array<{ succeed: () => Promise<void>; refuse: () => Promise<void> }> = []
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
              goals = goals.filter((item) => path !== `/goals/${item.id}`)
              return new Response(null, { status: 204 })
            }),
            refuse: answer(() => json({ title: 'Conflito', status: 409, detail: DETAIL }, 409)),
          })
        })
      }
      return json(path === '/goals' ? goals : {})
    }),
  )
  return { writes }
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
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

async function askToDelete(name: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Excluir ${name}` }))
  return screen.getByRole('dialog', { name: 'Excluir meta' })
}

async function sendAndClose(name: string, how: Close) {
  const dialog = await askToDelete(name)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
  await within(dialog).findByRole('button', { name: 'Aguarde…' })
  await how(dialog)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
}

describe('excluir uma meta e fechar a confirmação durante o envio', () => {
  it('recusa: o motivo aparece na meta e some ao abrir de novo', async () => {
    const server = installApi()
    renderPage()
    await sendAndClose('Viagem', closeWithEscape)

    await server.writes[0].refuse()

    const row = screen.getByRole('heading', { name: 'Viagem' }).closest('li')!
    expect(await within(row).findByRole('alert')).toHaveTextContent(DETAIL)
    const dialog = await askToDelete('Viagem')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(dialog).not.toHaveTextContent(DETAIL)
  })

  it('a recusa de uma não aparece na confirmação de outra', async () => {
    const server = installApi()
    renderPage()
    await sendAndClose('Viagem', closeWithX)
    const dialog = await askToDelete('Reserva')

    await server.writes[0].refuse()

    expect(await screen.findByRole('alert')).toHaveTextContent(DETAIL)
    expect(dialog).not.toHaveTextContent(DETAIL)
    // Closing the other confirmation keeps the first one's refusal, by name.
    await closeWithX(dialog)
    expect(screen.getByRole('alert')).toHaveTextContent('“Viagem”')
  })

  it('o sucesso de uma não fecha a confirmação de outra', async () => {
    const server = installApi()
    renderPage()
    await sendAndClose('Viagem', closeWithX)
    await askToDelete('Reserva')

    await server.writes[0].succeed()

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Viagem' })).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('dialog', { name: 'Excluir meta' })).toHaveTextContent('Reserva')
  })
})
