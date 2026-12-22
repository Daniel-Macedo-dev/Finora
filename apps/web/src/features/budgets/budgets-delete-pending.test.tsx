import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { currentMonth } from '../../lib/month'
import BudgetsPage from './BudgetsPage'

const DETAIL = 'Recusa sintética do servidor.'

function budget(id: number, name: string) {
  return {
    id,
    month: currentMonth(),
    category: { id, name, type: 'EXPENSE' },
    limitAmount: 500,
    currency: 'BRL',
    consumedAmount: 0,
    consumedTotals: { byCurrency: [], converted: null },
    remainingAmount: 500,
    percentUsed: 0,
    status: 'HEALTHY',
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
  let rows = [budget(1, 'Mercado'), budget(2, 'Lazer')]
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
              rows = rows.filter((row) => path !== `/budgets/${row.id}`)
              return new Response(null, { status: 204 })
            }),
            refuse: answer(() => json({ title: 'Conflito', status: 409, detail: DETAIL }, 409)),
          })
        })
      }
      if (path === '/budgets') {
        return json({
          month: currentMonth(),
          baseCurrency: 'BRL',
          budgets: rows,
          totalLimit: 1000,
          totalConsumed: 0,
          totalRemaining: 1000,
          percentUsed: 0,
          exceededCount: 0,
          warningCount: 0,
          incompleteCount: 0,
          staleCount: 0,
        })
      }
      return json([])
    }),
  )
  return writes
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BudgetsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

async function askToDelete(name: string) {
  await userEvent.click(
    await screen.findByRole('button', { name: `Excluir orçamento de ${name}` }),
  )
  return screen.getByRole('dialog', { name: 'Excluir orçamento' })
}

async function send(name: string) {
  const dialog = await askToDelete(name)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
  await within(dialog).findByRole('button', { name: 'Aguarde…' })
  return dialog
}

const close = (dialog: HTMLElement) =>
  userEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))

describe('excluir um orçamento e fechar a confirmação durante o envio', () => {
  it('recusa: o motivo aparece na página com o nome, e fechar outra não o apaga', async () => {
    const writes = installApi()
    renderPage()
    await close(await send('Mercado'))
    const other = await askToDelete('Lazer')
    const confirm = within(other).getByRole('button', { name: 'Excluir' })
    expect(confirm).toBeDisabled()

    await writes[0].refuse()

    expect(await screen.findByRole('alert')).toHaveTextContent(`“Mercado”: ${DETAIL}`)
    expect(other).not.toHaveTextContent(DETAIL)
    await waitFor(() => expect(confirm).toBeEnabled())
    await close(other)
    expect(screen.getByRole('alert')).toHaveTextContent(DETAIL)
  })

  it('recusa: fica na linha do orçamento e, em outro mês, acima da lista', async () => {
    const writes = installApi()
    renderPage()
    await close(await send('Mercado'))
    await writes[0].refuse()
    const rowOf = () => screen.getByRole('heading', { name: 'Mercado' }).closest('li')

    expect(rowOf()).toContainElement(await screen.findByRole('alert'))

    // The stub answers with this month's budgets, so the next month lists none.
    await userEvent.click(screen.getByRole('button', { name: 'Próximo mês' }))
    const empty = await screen.findByText('Nenhum orçamento para este mês')
    const above = screen.getByRole('alert')
    expect(above).toHaveTextContent(`“Mercado”: ${DETAIL}`)
    expect(above.compareDocumentPosition(empty)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)

    await userEvent.click(screen.getByRole('button', { name: 'Mês anterior' }))
    await screen.findByRole('heading', { name: 'Mercado' })
    expect(rowOf()).toContainElement(screen.getByRole('alert'))
  })

  it('o sucesso de um não fecha a confirmação de outro', async () => {
    const writes = installApi()
    renderPage()
    await close(await send('Mercado'))
    const other = await askToDelete('Lazer')

    await writes[0].succeed()

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Mercado' })).not.toBeInTheDocument(),
    )
    expect(other).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Excluir orçamento' })).toHaveTextContent('Lazer')
  })
})
