import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import TransactionsPage from './TransactionsPage'
import type { Transaction } from './types'

/**
 * A refused delete must be said out loud. The API answers 409/422 with an RFC
 * 9457 problem detail in pt-BR; the dialog has to keep that sentence next to the
 * button that caused it, stay open, and leave the row on screen.
 */

const DETAIL = 'Esta transação está vinculada a uma compra de cartão e não pode ser excluída.'

const TRANSACTION: Transaction = {
  id: 1,
  type: 'EXPENSE',
  amount: 80,
  currency: 'BRL',
  description: 'Mercado sintético',
  date: '2026-08-10',
  category: { id: 1, name: 'Alimentação', type: 'EXPENSE' },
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

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

function mockApi(refusalStatus: number) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'DELETE') {
      return json(
        { type: 'about:blank', title: 'Conflito', status: refusalStatus, detail: DETAIL },
        refusalStatus,
      )
    }
    if (url.includes('/transactions')) {
      return json({ content: [TRANSACTION], page: 0, size: 20, totalElements: 1, totalPages: 1 })
    }
    return json([])
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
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

async function askToDelete() {
  await userEvent.click(await screen.findByRole('button', { name: 'Ações de Mercado sintético' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Excluir' }))
  return screen.findByRole('dialog', { name: 'Excluir transação' })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('excluir transação vinculada a uma conta recorrente', () => {
  it('invalida a previsão já em cache, porque a conta volta a ficar pendente', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'DELETE') return new Response(null, { status: 204 })
        if (String(input).includes('/transactions')) {
          return json({ content: [TRANSACTION], page: 0, size: 20, totalElements: 1, totalPages: 1 })
        }
        return json([])
      }),
    )
    const client = renderPage()
    client.setQueryData(['forecast', 30, null], {})
    const dialog = await askToDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))

    await waitFor(() =>
      expect(client.getQueryState(['forecast', 30, null])?.isInvalidated).toBe(true),
    )
  })
})

describe.each([409, 422])('excluir transação recusada pela API (%i)', (status) => {
  it('mostra o motivo no diálogo, mantém o diálogo aberto e a linha na tela', async () => {
    const fetchMock = mockApi(status)
    renderPage()
    const dialog = await askToDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(DETAIL)
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE'),
    ).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: 'Excluir transação' })).toBeInTheDocument()
    expect(screen.getByText('Mercado sintético').closest('li')).toBeInTheDocument()
  })
})

describe('excluir transação recusada pela API', () => {
  it('não repete o aviso antigo quando o diálogo é reaberto', async () => {
    mockApi(409)
    renderPage()
    const dialog = await askToDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
    await within(dialog).findByRole('alert')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))

    const reopened = await askToDelete()
    expect(within(reopened).queryByRole('alert')).not.toBeInTheDocument()
  })
})
