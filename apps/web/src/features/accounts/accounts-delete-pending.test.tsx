import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Account } from '../shared/types'
import AccountsPage from './AccountsPage'

/**
 * The delete confirmation may be closed while the request is still on its way.
 * The page must still say what happened.
 */

const DETAIL = 'Recusa sintética do servidor.'

function account(id: number, name: string): Account {
  return {
    id,
    name,
    type: 'CHECKING',
    openingBalance: 0,
    currentBalance: 0,
    currency: 'BRL',
    archived: false,
    displayOrder: 0,
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

const TOTALS = {
  baseCurrency: 'BRL',
  byCurrency: [{ currency: 'BRL', amount: 0 }],
  homogeneous: true,
  homogeneousCurrency: 'BRL',
  nativeTotal: 0,
  baseComplete: true,
  baseTotal: 0,
  unconvertedCurrencies: [],
}

/** Every delete stays pending until the test says how the server answered. */
function installApi() {
  let accounts = [account(1, 'Carteira'), account(2, 'Poupança')]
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
              accounts = accounts.filter((item) => path !== `/accounts/${item.id}`)
              return new Response(null, { status: 204 })
            }),
            refuse: answer(() => json({ title: 'Conflito', status: 409, detail: DETAIL }, 409)),
          })
        })
      }
      return json({ accounts, totals: TOTALS, archivedTotals: TOTALS })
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
      <AccountsPage />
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
  await userEvent.click(await screen.findByRole('button', { name: `Mais ações de ${name}` }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Excluir' }))
  return screen.getByRole('dialog', { name: 'Excluir conta' })
}

async function sendAndClose(name: string, how: Close) {
  const dialog = await askToDelete(name)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
  await within(dialog).findByRole('button', { name: 'Aguarde…' })
  await how(dialog)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
}

describe('excluir uma conta e fechar a confirmação durante o envio', () => {
  it('sucesso: avisa e leva o foco para a lista', async () => {
    const server = installApi()
    renderPage()
    await sendAndClose('Carteira', closeWithX)

    await server.writes[0].succeed()

    expect(await screen.findByText('Conta "Carteira" excluída.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Carteira' })).not.toBeInTheDocument()
    await waitFor(() => expect(document.activeElement?.tagName).toBe('H2'))
  })

  it('recusa: o motivo aparece na linha da conta e some ao abrir de novo', async () => {
    const server = installApi()
    renderPage()
    await sendAndClose('Carteira', closeWithEscape)

    await server.writes[0].refuse()

    const row = screen.getByRole('heading', { name: 'Carteira' }).closest('li')!
    expect(await within(row).findByRole('alert')).toHaveTextContent(DETAIL)
    const dialog = await askToDelete('Carteira')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(dialog).not.toHaveTextContent(DETAIL)
  })

  it('a recusa de uma não aparece na confirmação de outra', async () => {
    const server = installApi()
    renderPage()
    await sendAndClose('Carteira', closeWithX)
    const dialog = await askToDelete('Poupança')

    await server.writes[0].refuse()

    expect(await screen.findByRole('alert')).toHaveTextContent(DETAIL)
    expect(dialog).not.toHaveTextContent(DETAIL)
    // Closing the other confirmation keeps the first one's refusal, by name.
    await closeWithX(dialog)
    expect(screen.getByRole('alert')).toHaveTextContent('“Carteira”')
  })

  it('o sucesso de uma não fecha a confirmação de outra', async () => {
    const server = installApi()
    renderPage()
    await sendAndClose('Carteira', closeWithX)
    await askToDelete('Poupança')

    await server.writes[0].succeed()

    expect(await screen.findByText('Conta "Carteira" excluída.')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Excluir conta' })).toHaveTextContent('Poupança')
  })
})
