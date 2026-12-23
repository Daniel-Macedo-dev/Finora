import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import CommitmentsPage from './CommitmentsPage'
import type { Commitment } from './types'
import { ConnectionProvider } from '../../offline/connection'

/**
 * A deleted commitment takes its panel and menu button with it. The keyboard
 * must land on a control that still exists, never on <body>.
 */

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

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderPage(initial: Commitment[]) {
  let rows = initial
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'DELETE') {
        rows = rows.filter((row) => !url.endsWith(`/commitments/${row.id}`))
        return new Response(null, { status: 204 })
      }
      if (url.includes('/commitments/upcoming')) {
        return json({ from: '2026-03-01', to: '2026-06-01', totals: { byCurrency: {} }, items: [] })
      }
      if (url.includes('/occurrences')) return json({ from: '', to: '', occurrences: [] })
      if (url.includes('/commitments')) return json(rows)
      return json([])
    }),
  )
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
}

async function askToDelete(description: string) {
  await userEvent.click(
    await screen.findByRole('button', { name: `Ocorrências de ${description}` }),
  )
  const trigger = screen.getByRole('button', { name: `Mais ações de ${description}` })
  trigger.focus()
  await userEvent.keyboard('{Enter}')
  await userEvent.click(screen.getByRole('menuitem', { name: 'Excluir' }))
  return { trigger, dialog: await screen.findByRole('dialog', { name: 'Excluir recorrente' }) }
}

async function confirmDelete(description: string) {
  const { dialog } = await askToDelete(description)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
  await waitFor(() => expect(screen.queryByText(description)).not.toBeInTheDocument())
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('o foco depois de excluir um recorrente', () => {
  it('vai para a lista quando ainda há recorrentes', async () => {
    renderPage([commitment(1, 'Academia'), commitment(2, 'Internet')])
    await confirmDelete('Academia')

    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Recorrentes cadastrados' })).toHaveFocus(),
    )
  })

  it('vai para a ação do estado vazio quando era o último', async () => {
    renderPage([commitment(1, 'Academia')])
    await confirmDelete('Academia')

    // The header has a button of the same name: the empty state's is the target.
    const empty = await screen.findByText('Nenhum recorrente cadastrado')
    await waitFor(() => {
      expect(document.activeElement).toHaveTextContent('Novo recorrente')
      expect(empty.parentElement).toContainElement(document.activeElement as HTMLElement)
    })
  })

  it('volta ao botão do menu quando a exclusão é cancelada', async () => {
    renderPage([commitment(1, 'Academia')])
    const { trigger, dialog } = await askToDelete('Academia')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))

    expect(trigger).toHaveFocus()
  })
})
