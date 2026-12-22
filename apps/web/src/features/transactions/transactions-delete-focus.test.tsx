import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import TransactionsPage from './TransactionsPage'
import type { Transaction } from './types'

/**
 * A deleted row takes its menu button with it. The keyboard must land on a
 * control that still exists, never on <body>.
 */

function transaction(id: number, description: string): Transaction {
  return {
    id,
    type: 'EXPENSE',
    amount: 80,
    currency: 'BRL',
    description,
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
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderPage(initial: Transaction[]) {
  let rows = initial
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'DELETE') {
        rows = rows.filter((row) => !url.endsWith(`/transactions/${row.id}`))
        return new Response(null, { status: 204 })
      }
      if (url.includes('/transactions')) {
        return json({
          content: rows,
          page: 0,
          size: 20,
          totalElements: rows.length,
          totalPages: 1,
        })
      }
      return json([])
    }),
  )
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
}

async function askToDelete(description: string) {
  const trigger = await screen.findByRole('button', { name: `Ações de ${description}` })
  trigger.focus()
  await userEvent.keyboard('{Enter}')
  await userEvent.click(screen.getByRole('menuitem', { name: 'Excluir' }))
  return { trigger, dialog: await screen.findByRole('dialog', { name: 'Excluir transação' }) }
}

async function confirmDelete(description: string) {
  const { dialog } = await askToDelete(description)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
  await waitFor(() => expect(screen.queryByText(description)).not.toBeInTheDocument())
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('o foco depois de excluir uma transação', () => {
  it('vai para o título da lista quando ainda há linhas', async () => {
    renderPage([transaction(1, 'Mercado sintético'), transaction(2, 'Feira sintética')])
    await confirmDelete('Mercado sintético')

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Lista de transações' })).toHaveFocus(),
    )
  })

  it('vai para a ação do estado vazio quando era a última linha', async () => {
    renderPage([transaction(1, 'Mercado sintético')])
    await confirmDelete('Mercado sintético')

    await waitFor(() => expect(screen.getByRole('button', { name: /^Começar / })).toHaveFocus())
  })

  it('volta ao botão do menu quando a exclusão é cancelada', async () => {
    renderPage([transaction(1, 'Mercado sintético')])
    const { trigger, dialog } = await askToDelete('Mercado sintético')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))

    expect(trigger).toHaveFocus()
  })
})
